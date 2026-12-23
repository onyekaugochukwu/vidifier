#!/usr/bin/env node
// explainer — deterministic spec-to-video pipeline.
//   explainer doctor                                  compare this machine's toolchain with toolchain.json
//   explainer validate <video.yaml>
//   explainer build    <video.yaml> [--no-render]     validate → compute → tts → timeline → compile → qa → render → verify
//   explainer verify   <video.yaml>                   re-run every check on the existing MP4 without re-rendering
//   explainer approve  <video.yaml>                   record the last verified frames as the golden baseline
//   explainer screen-text <image> [--keep-regions]    read a screenshot's text into <image>.regions.json (needs tesseract)
import { join, dirname, resolve, basename } from 'node:path';
import { rmSync, cpSync } from 'node:fs';
import { validateSpec } from '../pipeline/validate.mjs';
import { runBuild } from '../pipeline/build.mjs';
import { doctor } from '../pipeline/doctor.mjs';
import { ROOT, PipelineError, readJson, writeJson, log } from '../pipeline/util.mjs';

const [cmd, specArg, ...flags] = process.argv.slice(2);
if (cmd === 'doctor') process.exit(doctor() ? 1 : 0);
if (cmd === 'screen-text' && specArg) {
  // Saves the words so specs can say text: "PivotTable". Named regions already in the file are kept.
  const { readScreenText } = await import('../pipeline/ocr.mjs');
  const { imageSize } = await import('../pipeline/screens.mjs');
  const { readFileSync, existsSync } = await import('node:fs');
  const size = imageSize(readFileSync(specArg));
  if (!size) { console.error(`${specArg} is not a PNG, JPEG or WebP image`); process.exit(1); }
  const out = `${specArg}.regions.json`;
  const old = existsSync(out) ? readJson(out) : {};
  const words = await readScreenText(resolve(specArg));
  writeJson(out, { width: size.width, height: size.height, regions: old.regions || {}, words });
  console.log(`${words.length} words read from ${basename(specArg)} → ${out}`);
  process.exit(0);
}
if (!cmd || !specArg) {
  console.log('usage: explainer doctor\n       explainer <validate|build|verify|approve> <video.yaml> [--no-render] [--build-dir DIR]\n       explainer screen-text <image>');
  process.exit(2);
}
const specPath = resolve(specArg.endsWith('.yaml') || specArg.endsWith('.yml') ? specArg : join(specArg, 'video.yaml'));
const specDir = dirname(specPath);
const bdIdx = flags.indexOf('--build-dir');
const buildDir = bdIdx >= 0 ? resolve(flags[bdIdx + 1]) : join(specDir, 'build');
const cacheRoot = process.env.EXPLAINER_CACHE || join(ROOT, '.cache');

async function main() {
  if (cmd === 'approve') {
    const vr = readJson(join(buildDir, 'verify', 'verify-report.json'));
    if (vr.problems.length) throw new PipelineError('approve', 'the last build did not pass verify');
    const g = join(specDir, 'golden');
    rmSync(g, { recursive: true, force: true });
    cpSync(join(buildDir, 'verify', 'render-frames'), g, { recursive: true });
    const tl = readJson(join(buildDir, 'timeline.json'));
    writeJson(join(g, 'frames.json'), tl.checkpointFrames.map((k, i) => ({ k, file: `f-${String(i + 1).padStart(4, '0')}.png` })));
    writeJson(join(g, 'audio.json'), { audio: vr.hashes.audio });
    log('approve', `${tl.checkpointFrames.length} frames and the audio fingerprint saved to ${g}`);
    return;
  }

  console.log(`explainer ${cmd} ${basename(specDir)}/${basename(specPath)}`);
  if (cmd === 'validate') { validateSpec(specPath); log('validate', 'schema and semantic checks passed'); return; }
  if (cmd !== 'build' && cmd !== 'verify') throw new PipelineError('cli', `unknown command "${cmd}"`);
  const mode = cmd === 'verify' ? 'verify' : flags.includes('--no-render') ? 'preflight' : 'render';
  await runBuild({ specPath, buildDir, cacheRoot, mode, goldenDir: join(specDir, 'golden') });
}

main().catch((e) => {
  if (e instanceof PipelineError) { console.error(`\nBUILD FAILED ${e.message}`); process.exit(1); }
  console.error(e); process.exit(3);
});
