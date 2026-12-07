// End-to-end test without Docker or an API key: mock AI server + renderer worker + app, all as local processes.
//   node test/run.mjs
// Needs the renderer toolchain on this machine (Chrome, ffmpeg, Python with kokoro-onnx; see renderer/toolchain.json).
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-llm.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..'), RENDERER = resolve(APP, '..', 'renderer');
const DATA = mkdtempSync(join(tmpdir(), 'vidifier-e2e-'));
const PORT = 8099, MOCK = 4011, AUTH = 'Basic ' + Buffer.from('admin:test-password').toString('base64');
const procs = [];
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function run(name, args, env) {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', d => process.env.VERBOSE && process.stdout.write(`[${name}] ${d}`));
  p.stderr.on('data', d => process.stdout.write(`[${name}!] ${d}`));
  procs.push(p); return p;
}
const api = async (path, opts = {}) => {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { ...opts, headers: { Authorization: AUTH, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  return { status: res.status, headers: res.headers, json: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
};

try {
  const { calls, srv } = await startMock(MOCK);
  run('renderer', [join(RENDERER, 'bin', 'worker.mjs')], { VIDIFIER_DATA: DATA, EXPLAINER_CACHE: process.env.EXPLAINER_CACHE || join(DATA, 'cache') });
  run('app', [join(APP, 'src', 'server.mjs')], {
    VIDIFIER_DATA: DATA, PORT: String(PORT), APP_PASSWORD: 'test-password', LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: `http://127.0.0.1:${MOCK}/v1`, OPENAI_MODEL: 'gpt-test', DEEPSEEK_API_KEY: '',
  });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* starting */ } await sleep(200); }

  // auth
  check((await fetch(`http://127.0.0.1:${PORT}/api/jobs`)).status === 401, 'API refuses requests without the password');
  const cfg = await api('/api/config');
  check(cfg.json.providers.length === 1 && cfg.json.providers[0].id === 'openai', 'only providers with a key are offered');

  // input validation
  check((await api('/api/jobs', { method: 'POST', body: JSON.stringify({ title: '', brief: 'x' }) })).status === 400, 'a job without a title is rejected');

  // the full procedure
  const t0 = Date.now();
  const created = await api('/api/jobs', { method: 'POST', body: JSON.stringify({
    title: 'How a request reaches your Pod', brief: 'Follow one request into a Kubernetes cluster and back.', audience: 'beginners', minutes: 0.5, provider: 'openai' }) });
  check(created.status === 201, 'job created');
  const id = created.json.id;
  let job, seen = new Set();
  for (;;) {
    job = (await api(`/api/jobs/${id}`)).json.job;
    if (!seen.has(job.status)) { seen.add(job.status); console.log(`      ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${job.status}`); }
    if (job.status === 'done' || job.status === 'failed') break;
    if (Date.now() - t0 > 15 * 60000) break;
    await sleep(1000);
  }
  if (job.status !== 'done') console.log(JSON.stringify({ error: job.error, stage: job.failedStage, problems: job.problems }, null, 2));
  check(job.status === 'done', 'job finished');
  check(calls.length === 3, `AI called exactly 3 times (got ${calls.length})`);
  check(calls[1]?.repair && calls[1]?.stageInPrompt === 'validate', 'call 2 was a repair of a validation failure');
  check(calls[2]?.repair && calls[2]?.stageInPrompt === 'qa', 'call 3 was a repair of a layout (QA) failure');
  check(job.attempts.specRepairs === 1 && job.attempts.preflightRounds === 2 && job.attempts.renders === 1,
    `attempt counts: ${JSON.stringify(job.attempts)}`);
  check(job.usage.prompt_tokens > 0, 'token usage recorded');
  check(job.events.some(e => /Check failed \(validate\)/.test(e.msg)) && job.events.some(e => /Preflight failed in qa/.test(e.msg)), 'both failures are visible in the job log');
  check(existsSync(join(DATA, 'jobs', id, 'llm', '01-draft.json')) && existsSync(join(DATA, 'jobs', id, 'llm', '03-repair-qa.json')), 'every AI request and response is saved');

  // outputs
  const range = await fetch(`http://127.0.0.1:${PORT}/api/jobs/${id}/output?w=mp4`, { headers: { Authorization: AUTH, Range: 'bytes=0-1023' } });
  check(range.status === 206 && range.headers.get('content-type') === 'video/mp4', 'video streams with range requests (seeking works)');
  const spec = await fetch(`http://127.0.0.1:${PORT}/api/jobs/${id}/file?p=spec/video.yaml`, { headers: { Authorization: AUTH } });
  check(spec.ok && /video: how-a-request-reaches-your-pod/.test(await spec.text()), 'generated spec is downloadable');
  const escape = await fetch(`http://127.0.0.1:${PORT}/api/jobs/${id}/file?p=../../queue`, { headers: { Authorization: AUTH } });
  check(escape.status === 400, 'file downloads cannot leave the job folder');

  // a hand-written spec with an error fails without any AI call
  const before = calls.length;
  const manual = await api('/api/jobs/manual', { method: 'POST', body: JSON.stringify({ title: 'Broken', yaml: 'video: x\ntheme: dark-serif@1\nscenes: []\n' }) });
  let mj;
  for (let i = 0; i < 30; i++) { mj = (await api(`/api/jobs/${manual.json.id}`)).json.job; if (mj.status === 'failed' || mj.status === 'done') break; await sleep(500); }
  check(mj.status === 'failed' && mj.problems.some(p => /scenes/.test(p)) && calls.length === before, 'a broken hand-written spec is rejected with its problems and no AI call');

  srv.close();
} catch (e) {
  console.error(e); failures++;
} finally {
  for (const p of procs) p.kill('SIGTERM');
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
