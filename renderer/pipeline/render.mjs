// Stage 7: render with the pinned HyperFrames version. Fails on any lint error (--strict).
// A stalled render (usually a stray browser from an earlier crashed run) is killed after a time limit,
// stray headless Chrome processes are cleaned up, and the render is retried once.
import { spawnSync, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { ROOT, log, PipelineError, ensureDir } from './util.mjs';

function killStrayBrowsers() {
  // only headless Chrome; never matches this process
  try { execFileSync('pkill', ['-f', '--', '--headless']); } catch { /* none running */ }
}

export function render(siteDir, outFile, durationSec) {
  ensureDir(join(outFile, '..'));
  const bin = join(ROOT, 'node_modules', '.bin', 'hyperframes');
  const env = { ...process.env, HYPERFRAMES_BROWSER_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome', HF_SEGMENTED_CAPTURE: 'true', HYPERFRAMES_NO_TELEMETRY: '1' };
  const limitMs = Math.max(180, Math.ceil(durationSec * 2.2)) * 1000;   // healthy renders take ~1.3× the video length
  let last = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    rmSync(outFile, { force: true });
    const t0 = Date.now();
    const r = spawnSync(bin, ['render', '--strict', '-o', outFile], { cwd: siteDir, env, timeout: limitMs, killSignal: 'SIGKILL', maxBuffer: 64 << 20 });
    const out = (r.stdout?.toString() || '') + (r.stderr?.toString() || '');
    if (r.status === 0 && existsSync(outFile)) {
      log('render', `${outFile.split('/').slice(-2).join('/')} in ${((Date.now() - t0) / 1000).toFixed(0)}s${attempt > 1 ? ' (after retry)' : ''}`);
      return;
    }
    last = r.error?.code === 'ETIMEDOUT' ? `timed out after ${limitMs / 1000}s` : out.split('\n').filter(l => /error|✗|fail|stall/i.test(l)).slice(-8).join('\n') || out.slice(-1200);
    log('render', `attempt ${attempt} failed: ${last.split('\n')[0].slice(0, 140)}`);
    killStrayBrowsers();
  }
  throw new PipelineError('render', last);
}
