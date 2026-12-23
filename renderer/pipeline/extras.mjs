// Things made from a build for people rather than for checks:
//   storyboard (after preflight)  one card per beat: narration, what appears, a frame from the layout check
//   exports    (after render)     captions .srt/.vtt, chapters, a thumbnail
// All derived from the timeline and the measured speech, so they match the video exactly.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ensureDir, writeJson, log } from './util.mjs';

const plain = (s) => String(s).replace(/\*\*(.+?)\*\*/g, '$1').replace(/\$([^$]+)\$/g, '$1').replace(/\s+/g, ' ').trim();
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function sceneTitle(scene) {
  const t = scene.components.find(c => c.type === 'title');
  if (t) return plain(t.text);
  const words = plain(scene.beats[0].say).split(' ');
  return words.slice(0, 7).join(' ') + (words.length > 7 ? '…' : '');
}

// the frame that shows a beat once everything it adds has faded in
function beatFrame(beat, frames) {
  const want = beat.settled + 0.05;
  const ok = frames.filter(f => f.t >= beat.start && f.t <= want);
  return ok.length ? ok.at(-1) : frames.reduce((a, f) => (Math.abs(f.t - want) < Math.abs(a.t - want) ? f : a));
}

export function writeStoryboard(spec, theme, timeline, qaFrames, buildDir) {
  const dir = join(buildDir, 'storyboard');
  ensureDir(dir);
  const W = theme.canvas.outWidth, H = theme.canvas.outHeight;
  const thumbW = W >= H ? 640 : 360, thumbH = Math.round(thumbW * H / W);
  const cards = timeline.beats.map((b, i) => {
    const scene = spec.scenes.find(s => s.id === b.scene);
    const beat = scene.beats[b.index];
    const f = beatFrame(b, qaFrames);
    const out = join(dir, `beat-${String(i + 1).padStart(2, '0')}.jpg`);
    ff(['-i', f.file, '-vf', `scale=${thumbW}:${thumbH}`, '-q:v', '4', out]);
    return {
      n: i + 1, scene: b.scene, sceneTitle: sceneTitle(scene), beatInScene: b.index + 1,
      start: b.start, end: b.end, say: beat.say,
      shows: (beat.do || []).map(describeAction),
      frame: relative(buildDir, out), frameTime: f.t,
    };
  });
  const sb = { video: spec.video, format: theme.vertical ? 'vertical' : 'landscape', width: W, height: H, total: timeline.total, beats: cards };
  writeJson(join(dir, 'storyboard.json'), sb);
  log('storyboard', `${cards.length} beat cards`);
  return join(dir, 'storyboard.json');
}

// ---------- captions ----------
const stamp = (t, sep) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};
function twoLines(text, max = 42) {
  if (text.length <= max) return text;
  const mid = text.length / 2;
  let best = -1;
  for (let i = 0; i < text.length; i++) if (text[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? text : text.slice(0, best) + '\n' + text.slice(best + 1);
}

export function captionCues(timeline, speech) {
  const cues = [];
  timeline.beats.forEach((b, i) => {
    // show the written words with their punctuation when they line up one-to-one with the timed words
    const written = String(b.say).trim().split(/\s+/);
    const words = speech[i].words.length === written.length
      ? speech[i].words.map((w, k) => ({ ...w, word: written[k] })) : speech[i].words;
    let cur = [];
    const flush = () => {
      if (!cur.length) return;
      cues.push({ start: +(b.start + cur[0].start).toFixed(3), end: +(b.start + cur.at(-1).end + 0.25).toFixed(3), text: plain(cur.map(w => w.word).join(' ')) });
      cur = [];
    };
    words.forEach((w, k) => {
      const len = cur.reduce((a, x) => a + x.word.length + 1, 0);
      if (cur.length && len + w.word.length > 80) flush();
      cur.push(w);
      const next = words[k + 1];
      const chunkEnds = !next || next.chunk !== w.chunk;
      if (chunkEnds && (len + w.word.length > 30 || !next)) flush();
    });
    flush();
  });
  // no overlaps: a cue ends where the next one starts
  for (let i = 0; i + 1 < cues.length; i++) if (cues[i].end > cues[i + 1].start) cues[i].end = cues[i + 1].start;
  return cues;
}

export function writeExports(spec, theme, timeline, speech, mp4, buildDir) {
  const dir = join(buildDir, 'exports');
  ensureDir(dir);
  const cues = captionCues(timeline, speech);
  writeFileSync(join(dir, 'captions.srt'), cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${twoLines(c.text)}\n`).join('\n'));
  writeFileSync(join(dir, 'captions.vtt'), 'WEBVTT\n\n' + cues.map(c => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${twoLines(c.text)}\n`).join('\n'));

  const chapters = spec.scenes.map((s, i) => {
    const first = timeline.beats.find(b => b.scene === s.id);
    return { start: i === 0 ? 0 : Math.max(0, Math.floor(first.start - 0.3)), title: sceneTitle(s) };
  });
  writeJson(join(dir, 'chapters.json'), chapters);

  // thumbnail: the end of the scene with the most components, before any outro card
  const best = [...spec.scenes].sort((a, b) => b.components.length - a.components.length)[0];
  const lastBeat = timeline.beats.filter(b => b.scene === best.id).at(-1);
  const t = Math.min(lastBeat.end + timeline.fade + 0.1, timeline.total - 0.1);
  const W = theme.canvas.outWidth, H = theme.canvas.outHeight;
  const tw = W >= H ? 1280 : 720, th = Math.round(tw * H / W);
  ff(['-ss', t.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', `scale=${tw}:${th}`, '-q:v', '2', join(dir, 'thumbnail.jpg')]);
  log('exports', `${cues.length} caption cues, ${chapters.length} chapter(s), thumbnail at ${t.toFixed(1)}s`);
  return { captionsSrt: join(dir, 'captions.srt'), captionsVtt: join(dir, 'captions.vtt'), chapters: join(dir, 'chapters.json'), thumbnail: join(dir, 'thumbnail.jpg') };
}

// What an action does, for the storyboard: what appears or fades out, and (walkthroughs) zooms and pointer moves.
const refText = (r) => r.region !== undefined ? `region ${r.region}` : r.text !== undefined ? `"${r.text}"` : r.box ? `[${r.box.join(', ')}]` : 'the middle';
function describeAction(a) {
  const out = { at: a.at };
  if (a.show) out.show = a.show;
  if (a.hide) out.hide = a.hide;
  if (a.zoom) out.zoom = a.zoom.all ? `zoom out on ${a.zoom.screen}` : `zoom in on ${refText(a.zoom)}`;
  if (a.move) out.move = `pointer to ${refText(a.move)}${a.move.click ? ', click' : ''}`;
  return out;
}
