// `explainer doctor`: compare this machine's toolchain with toolchain.json. Any mismatch is reported,
// because a different Chrome, model file or encoder can change pixels or audio.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, hashFile } from './util.mjs';
import { MODELS } from './tts.mjs';

const run = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim(); } catch { return null; } };

export function doctor() {
  const lock = JSON.parse(readFileSync(join(ROOT, 'toolchain.json'), 'utf8'));
  const rows = [];
  const check = (what, want, got, ok = got != null && String(got).startsWith(String(want))) => rows.push({ what, want, got: got ?? 'missing', ok });

  check('node', lock.node, process.versions.node);
  check('python', lock.python, run('python3', ['-c', 'import platform;print(platform.python_version())']));
  check('ffmpeg', lock.ffmpeg, run('ffmpeg', ['-version'])?.match(/ffmpeg version (\S+)/)?.[1]);
  const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
  check('chrome', lock.chrome, run(chrome, ['--version'])?.match(/([\d.]+)\s*$/)?.[1]);
  for (const [pkg, ver] of Object.entries(lock.npm)) {
    const p = join(ROOT, 'node_modules', pkg, 'package.json');
    check(`npm ${pkg}`, ver, existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')).version : null, existsSync(p) && JSON.parse(readFileSync(p, 'utf8')).version === ver);
  }
  for (const [pkg, ver] of Object.entries(lock.python_packages)) {
    const got = run('python3', ['-c', `import importlib.metadata as m;print(m.version("${pkg}"))`]);
    check(`py ${pkg}`, ver, got, got === ver);
  }
  for (const [name, path] of [['kokoro-v1.0.onnx', MODELS.model], ['voices-v1.0.bin', MODELS.voices]]) {
    const want = lock.models[name].sha256;
    const got = existsSync(path) ? hashFile(path) : null;
    check(`model ${name}`, want.slice(0, 12) + '…', got ? got.slice(0, 12) + '…' : null, got === want);
  }
  const w = Math.max(...rows.map(r => r.what.length));
  for (const r of rows) console.log(`  ${r.ok ? 'ok  ' : 'DIFF'}  ${r.what.padEnd(w)}  want ${String(r.want).padEnd(16)} got ${r.got}`);
  const bad = rows.filter(r => !r.ok).length;
  console.log(bad ? `\n${bad} difference(s): builds may not match approved videos on this machine` : '\ntoolchain matches toolchain.json');
  return bad;
}
