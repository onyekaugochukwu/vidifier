// Stage 8: verify the MP4 itself.
//   streams     h264 video at theme size + AAC audio; duration matches the timeline
//   loudness    narration present and not clipping
//   parity      each checkpoint frame in the MP4 matches the QA screenshot (catches renderer-only bugs, e.g. font substitution)
//   golden      if the video was approved before, frames must match the approved baseline
// Also writes frame/audio hashes (for determinism checks) and a contact sheet.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { ensureDir, writeJson, log, PipelineError, sha256 } from './util.mjs';

// parity: 12px blocks, luma tol 24 (calibrated: good render 0.000%, substituted font 2.5%)
// golden: 4px blocks, luma tol 12 (render vs render should be identical)
export const LIMITS = { parity: 0.001, golden: 0.0005, meanDbMin: -35, meanDbMax: -12, maxDb: -0.3, durationTol: 0.15 };

const sh = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20 });

// Structural difference: luma only, averaged over 4×4 blocks, so chroma subsampling and encoder noise
// on text edges don't count, but a different font, a missing element or a moved one does.
export function diffRatio(a, b, block = 4, tol = 20) {
  const A = PNG.sync.read(readFileSync(a)), B = PNG.sync.read(readFileSync(b));
  if (A.width !== B.width || A.height !== B.height) return 1;
  const bw = Math.floor(A.width / block), bh = Math.floor(A.height / block);
  let bad = 0;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let sa = 0, sb = 0;
    for (let y = by * block; y < (by + 1) * block; y++) for (let x = bx * block; x < (bx + 1) * block; x++) {
      const i = (y * A.width + x) * 4;
      sa += 0.299 * A.data[i] + 0.587 * A.data[i + 1] + 0.114 * A.data[i + 2];
      sb += 0.299 * B.data[i] + 0.587 * B.data[i + 1] + 0.114 * B.data[i + 2];
    }
    if (Math.abs(sa - sb) / (block * block) > tol) bad++;
  }
  return bad / (bw * bh);
}

export function extractFrames(mp4, frameIdx, fps, dir) {
  ensureDir(dir);
  const sel = frameIdx.map(k => `eq(n\\,${k})`).join('+');
  sh('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-vf', `select='${sel}'`, '-fps_mode', 'passthrough', join(dir, 'f-%04d.png')]);
  const files = readdirSync(dir).filter(f => f.startsWith('f-')).sort();
  if (files.length !== frameIdx.length) throw new PipelineError('verify', `expected ${frameIdx.length} frames from the video, got ${files.length}`);
  return frameIdx.map((k, i) => ({ k, t: +(k / fps).toFixed(4), file: join(dir, files[i]) }));
}

export function verify(mp4, theme, timeline, qaFrames, outDir, goldenDir) {
  const problems = [];
  const probe = JSON.parse(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', mp4]).toString());
  const v = probe.streams.find(s => s.codec_type === 'video'), a = probe.streams.find(s => s.codec_type === 'audio');
  if (!v) problems.push('no video stream');
  else if (v.width !== (theme.canvas.outWidth || theme.canvas.width) || v.height !== (theme.canvas.outHeight || theme.canvas.height)) problems.push(`video is ${v.width}×${v.height}, expected ${theme.canvas.outWidth}×${theme.canvas.outHeight}`);
  if (!a) problems.push('no audio stream');
  const dur = parseFloat(probe.format.duration);
  if (Math.abs(dur - timeline.total) > LIMITS.durationTol) problems.push(`duration ${dur}s, expected ${timeline.total}s`);

  // volumedetect reports on stderr
  const volErr = execFileSync('sh', ['-c', 'ffmpeg -hide_banner -i "$0" -vn -af volumedetect -f null - 2>&1', mp4]).toString();
  const mean = parseFloat(/mean_volume: (-?[\d.]+)/.exec(volErr)?.[1]), max = parseFloat(/max_volume: (-?[\d.]+)/.exec(volErr)?.[1]);
  if (!(mean >= LIMITS.meanDbMin && mean <= LIMITS.meanDbMax)) problems.push(`mean loudness ${mean} dB outside ${LIMITS.meanDbMin}..${LIMITS.meanDbMax}`);
  if (max > LIMITS.maxDb) problems.push(`audio clips: max ${max} dB`);

  // parity: video frame vs QA screenshot at the same frame index
  const frames = extractFrames(mp4, timeline.checkpointFrames, timeline.fps, join(outDir, 'render-frames'));
  const parity = frames.map((f, i) => ({ t: f.t, ratio: +diffRatio(f.file, qaFrames[i].file, 12, 24).toFixed(5) }));
  for (const p of parity) if (p.ratio > LIMITS.parity) problems.push(`render differs from preview at ${p.t}s: ${(p.ratio * 100).toFixed(2)}% of pixels (limit ${(LIMITS.parity * 100).toFixed(2)}%)`);

  // golden baseline
  let golden = null;
  if (goldenDir && existsSync(join(goldenDir, 'frames.json'))) {
    const g = JSON.parse(readFileSync(join(goldenDir, 'frames.json'), 'utf8'));
    golden = [];
    for (const f of frames) {
      const ref = g.find(x => x.k === f.k);
      if (!ref) { problems.push(`golden: no approved frame for frame ${f.k}; timing changed, re-approve after review`); continue; }
      const r = diffRatio(f.file, join(goldenDir, ref.file), 4, 12);
      golden.push({ t: f.t, ratio: +r.toFixed(5) });
      if (r > LIMITS.golden) problems.push(`differs from approved version at ${f.t}s: ${(r * 100).toFixed(2)}% of pixels`);
    }
  }

  // hashes for determinism, contact sheet for human review
  const vmd5 = sh('ffmpeg', ['-v', 'error', '-i', mp4, '-map', '0:v', '-f', 'framemd5', '-']).toString().split('\n').filter(l => l && !l.startsWith('#'));
  const amd5 = sh('ffmpeg', ['-v', 'error', '-i', mp4, '-map', '0:a', '-f', 'md5', '-']).toString().trim();
  const hashes = { videoFrames: vmd5.length, videoHash: sha256(vmd5.map(l => l.split(',').pop().trim()).join('\n')), audio: amd5 };
  if (goldenDir && existsSync(join(goldenDir, 'audio.json'))) {
    const ga = JSON.parse(readFileSync(join(goldenDir, 'audio.json'), 'utf8'));
    if (ga.audio !== amd5) problems.push(`audio differs from the approved version (${amd5} vs ${ga.audio})`);
  }
  const cols = 5, rows = Math.ceil(frames.length / cols);
  sh('ffmpeg', ['-v', 'error', '-y', '-pattern_type', 'glob', '-i', join(outDir, 'render-frames', 'f-*.png'),
    '-vf', `scale=${Math.round((theme.canvas.outWidth || theme.canvas.width) / 5)}:${Math.round((theme.canvas.outHeight || theme.canvas.height) / 5)},tile=${cols}x${rows}:padding=6:color=0x111111`, '-frames:v', '1', join(outDir, 'contact-sheet.jpg')]);

  const report = { mp4, duration: dur, video: v, audio: a, loudness: { mean, max }, parity, golden, hashes, problems };
  writeJson(join(outDir, 'verify-report.json'), report);
  log('verify', `${frames.length} frames checked, worst parity ${(Math.max(...parity.map(p => p.ratio)) * 100).toFixed(3)}%, loudness ${mean} dB, ${problems.length} problem(s)`);
  if (problems.length) throw new PipelineError('verify', problems);
  return report;
}
