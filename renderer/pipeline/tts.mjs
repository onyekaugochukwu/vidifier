// Stage 3: narration. One cached synthesis per beat, keyed by text + voice settings + model checksums.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cached, hashJson, PipelineError, log, readJson, ROOT } from './util.mjs';

export const MODELS = {
  model: process.env.EXPLAINER_KOKORO_MODEL || '/root/.cache/hyperframes/tts/models/kokoro-v1.0.onnx',
  voices: process.env.EXPLAINER_KOKORO_VOICES || '/root/.cache/hyperframes/tts/voices/voices-v1.0.bin',
  modelSha: '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5',
  voicesSha: 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d',
};

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** [term, spoken] pairs that occur in the text as whole words (case-insensitive), longest term first. */
export function pronunciationsFor(text, map = {}) {
  return Object.entries(map || {})
    .filter(([term]) => new RegExp(`(^|[^A-Za-z0-9])${reEsc(term)}(?=$|[^A-Za-z0-9])`, 'i').test(text))
    .sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
}

export async function synthesize(spec, theme, cacheRoot) {
  const sp = theme.speech;
  const out = [];
  let hits = 0;
  for (const scene of spec.scenes) {
    for (const [bi, beat] of scene.beats.entries()) {
      const req = { text: beat.say, voice: sp.voice, speed: sp.speed, lang: sp.lang,
        clausePause: sp.clausePause, sentencePause: sp.sentencePause, model: MODELS.model, voices: MODELS.voices };
      const pron = pronunciationsFor(beat.say, spec.pronounce);
      if (pron.length) req.pronounce = pron;          // only when used, so other beats keep their cache keys
      const key = hashJson({ ...req, model: MODELS.modelSha, voices: MODELS.voicesSha, engine: 'tts.py@2-single-thread' });
      const { dir, hit } = await cached(cacheRoot, 'tts', key, (d) => {
        writeFileSync(join(d, 'request.json'), JSON.stringify(req));
        try {
          execFileSync('python3', ['-I', join(ROOT, 'pipeline', 'tts.py'), join(d, 'request.json'), d], { stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
          throw new PipelineError('tts', `scene ${scene.id} beat ${bi + 1}: ${e.stderr?.toString().slice(-600) || e.message}`);
        }
      });
      if (hit) hits++;
      const w = readJson(join(dir, 'words.json'));
      out.push({ scene: scene.id, beat: bi, audio: join(dir, 'audio.wav'), duration: w.duration, words: w.words });
    }
  }
  log('tts', `${out.length} beats (${hits} cached), ${out.reduce((a, b) => a + b.duration, 0).toFixed(1)}s of speech`);
  return out;
}

/** A short voice sample for the settings page (not cached; the app keeps the file). */
export function speakSample({ text, voice, speed, pronounce = [] }, outDir) {
  const lang = voice.startsWith('b') ? 'en-gb' : 'en-us';
  const req = { text, voice, speed, lang, clausePause: 0.18, sentencePause: 0.35, model: MODELS.model, voices: MODELS.voices, pronounce };
  writeFileSync(join(outDir, 'request.json'), JSON.stringify(req));
  execFileSync('python3', ['-I', join(ROOT, 'pipeline', 'tts.py'), join(outDir, 'request.json'), outDir], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  return join(outDir, 'audio.wav');
}
