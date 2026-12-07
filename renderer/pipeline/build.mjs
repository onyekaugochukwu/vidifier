// The whole build as one function, shared by the CLI and the queue worker.
import { join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { validateSpec } from './validate.mjs';
import { computeData, bind } from './data.mjs';
import { synthesize } from './tts.mjs';
import { buildTimeline } from './timeline.mjs';
import { compile } from './compile.mjs';
import { runQA } from './qa.mjs';
import { render } from './render.mjs';
import { verify } from './verify.mjs';
import { writeStoryboard, writeExports } from './extras.mjs';
import { PipelineError, ensureDir, writeJson, log } from './util.mjs';

/**
 * @param {object} o
 * @param {string} o.specPath        video.yaml
 * @param {string} o.buildDir        where outputs go
 * @param {string} o.cacheRoot       content-addressed cache for compute and tts
 * @param {'preflight'|'render'|'verify'} o.mode  preflight stops after QA; verify re-checks an existing MP4
 * @param {string} [o.goldenDir]     approved baseline, if any
 * @returns {Promise<{spec, timeline, storyboard, mp4?, verifyReport?, exports?, seconds}>}
 */
export async function runBuild({ specPath, buildDir, cacheRoot, mode = 'render', goldenDir }) {
  const t0 = Date.now();
  const specDir = dirname(specPath);
  const { spec: rawSpec, theme } = validateSpec(specPath);
  log('validate', 'schema and semantic checks passed');

  ensureDir(buildDir);
  const data = await computeData(rawSpec, specDir, cacheRoot);
  const spec = bind(rawSpec, data);
  writeJson(join(buildDir, 'data.json'), data);
  log('bind', 'all data placeholders resolved');

  const speech = await synthesize(spec, theme, cacheRoot);
  const timeline = buildTimeline(spec, theme, speech);
  writeJson(join(buildDir, 'timeline.json'), timeline);
  log('timeline', `${timeline.beats.length} beats, ${timeline.events.length} events, ${timeline.checkpoints.length} checkpoints, ${timeline.total}s`);

  const siteDir = join(buildDir, 'site');
  const { sceneWindows } = compile(spec, theme, timeline, siteDir, specDir);
  const qaFrames = await runQA(spec, theme, timeline, siteDir, join(buildDir, 'qa'), sceneWindows);
  const storyboard = writeStoryboard(spec, theme, timeline, qaFrames, buildDir);
  if (mode === 'preflight') {
    log('done', `preflight passed (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    return { spec, timeline, storyboard, seconds: (Date.now() - t0) / 1000 };
  }

  const mp4 = join(buildDir, 'out', `${spec.video}.mp4`);
  if (mode === 'verify') { if (!existsSync(mp4)) throw new PipelineError('verify', `no video at ${mp4}; run build first`); }
  else render(siteDir, mp4, timeline.total);
  const verifyReport = verify(mp4, theme, timeline, qaFrames, join(buildDir, 'verify'), goldenDir);
  const exports = writeExports(spec, theme, timeline, speech, mp4, buildDir);
  log('done', `${mp4} (${((Date.now() - t0) / 1000).toFixed(0)}s total)`);
  return { spec, timeline, mp4, verifyReport, storyboard, exports, seconds: (Date.now() - t0) / 1000 };
}
