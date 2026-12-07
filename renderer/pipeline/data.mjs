// Stage 2: run the spec's compute script, then bind {{key|filter}} placeholders. Missing keys stop the build.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { cached, sha256, PipelineError, log, readJson } from './util.mjs';

export async function computeData(spec, specDir, cacheRoot) {
  if (!spec.data) return {};
  const script = join(specDir, spec.data.script);
  // Compute scripts run in the data environment (EXPLAINER_DATA_PYTHON, e.g. your own PyTorch venv),
  // separate from the pipeline's own Python. Its version is part of the cache key.
  const py = process.env.EXPLAINER_DATA_PYTHON || 'python3';
  let pyVersion;
  try { pyVersion = execFileSync(py, ['-c', 'import sys;print(sys.version)']).toString().trim(); }
  catch { throw new PipelineError('compute', `data Python "${py}" does not run (set EXPLAINER_DATA_PYTHON or re-run setup.sh)`); }
  const key = sha256(readFileSync(script) + pyVersion + py);
  const { dir, hit } = await cached(cacheRoot, 'compute', key, (out) => {
    try {
      execFileSync(py, ['-I', script, join(out, 'data.json')], { cwd: dirname(script), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, killSignal: 'SIGKILL',
        env: { ...process.env, OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' } });   // same results on any core count
    } catch (e) {
      const why = e.signal === 'SIGKILL' ? 'took longer than 120 s and was stopped' : (e.stderr?.toString().trim().split('\n').slice(-15).join('\n') || e.message);
      throw new PipelineError('compute', `${spec.data.script} failed: ${why}`);
    }
  });
  log('compute', `${spec.data.script} ${hit ? '(cached)' : 'ran'}`);
  return readJson(join(dir, 'data.json'));
}

function lookup(data, expr) {
  // supports a.b, a[3], a.b[2].c
  const parts = expr.match(/[^.[\]]+/g) || [];
  let v = data;
  for (const p of parts) {
    if (v == null || !(p in Object(v))) return undefined;
    v = v[p];
  }
  return v;
}

const FILTERS = {
  fixed2: (v) => Number(v).toFixed(2),
  num: (v) => (Number(v) < 0 ? '−' : '') + Math.abs(Number(v)).toFixed(2),
  tex: (v) => (Number(v) < 0 ? '-' : '') + Math.abs(Number(v)).toFixed(2),
};

export function bind(spec, data) {
  const problems = [];
  const sub = (s, path) => s.replace(/\{\{\s*([^}|]+?)\s*(?:\|\s*(\w+))?\s*\}\}/g, (_, expr, filter) => {
    const v = lookup(data, expr);
    if (v === undefined) { problems.push(`${path}: data key "${expr}" not found in compute output`); return '??'; }
    if (filter && !FILTERS[filter]) { problems.push(`${path}: unknown filter "${filter}"`); return '??'; }
    if (filter && typeof v !== 'number') { problems.push(`${path}: filter "${filter}" needs a number, "${expr}" is ${typeof v}`); return '??'; }
    return filter ? FILTERS[filter](v) : String(v);
  });
  const walk = (node, path) => {
    if (typeof node === 'string') return sub(node, path);
    if (Array.isArray(node)) return node.map((x, i) => walk(x, `${path}[${i}]`));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = k === 'say' ? v : walk(v, `${path}.${k}`);
      return out;
    }
    return node;
  };
  const bound = walk(spec, 'spec');
  if (problems.length) throw new PipelineError('bind', problems);
  return bound;
}
