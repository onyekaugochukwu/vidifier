// Stage 4: turn beats + measured speech into absolute times. Pure function of its inputs.
import { normWord, PipelineError } from './util.mjs';

const SCENE_HOLD = 0.25;   // how long a finished scene stays up before the cut
const SCENE_LEAD = 0.3;    // from the cut to the first word of the next scene
const ZOOM_SECONDS = 0.9;  // a zoom on a screenshot
const MOVE_SECONDS = 0.7;  // the cursor travelling to its next place
const CLICK_SECONDS = 0.45;

export function buildTimeline(spec, theme, speech) {
  const sp = theme.speech, fade = theme.motion.fade;
  let t = sp.lead;
  const beats = [], events = [], motions = [], problems = [], sceneWindows = {};
  const fps = theme.canvas.fps;
  let sceneStart = 0;
  let k = 0;
  for (const scene of spec.scenes) {
    for (const [bi, beat] of scene.beats.entries()) {
      const s = speech[k++];
      const start = +t.toFixed(3);
      beats.push({ scene: scene.id, index: bi, start, end: +(start + s.duration).toFixed(3), duration: s.duration, audio: s.audio, say: beat.say });
      for (const a of beat.do || []) {
        let at;
        if (a.at === 'start') at = 0;
        else if (a.at === 'end') at = s.duration;
        else {
          const target = normWord(a.at), occ = a.occurrence || 1;
          const hits = s.words.filter(w => normWord(w.word) === target);
          if (hits.length < occ) { problems.push(`beat ${bi + 1}: anchor "${a.at}" missing from speech words`); continue; }
          at = hits[occ - 1].start;
        }
        const stagger = a.stagger ?? 0.12;
        const t0 = start + at + (a.offset || 0);
        (a.show || []).forEach((target, i) => events.push({ target, t: +(t0 + i * stagger).toFixed(3), kind: 'show', scene: scene.id }));
        (a.hide || []).forEach((target, i) => events.push({ target, t: +(t0 + i * stagger).toFixed(3), kind: 'hide', scene: scene.id }));
        // motion on screenshots: zoom the screen, move (and click) the cursor
        if (a.zoom) motions.push({ kind: 'zoom', target: a.zoom.screen, t: +t0.toFixed(3), duration: a.zoom.duration ?? ZOOM_SECONDS, spec: a.zoom, scene: scene.id });
        if (a.move) motions.push({ kind: 'move', target: a.move.cursor, t: +t0.toFixed(3), duration: a.move.duration ?? MOVE_SECONDS, spec: a.move, scene: scene.id });
      }
      if (spec.captions) {
        events.push({ target: `cap-${scene.id}-${bi}`, t: start, kind: 'show', scene: scene.id, caption: true });
        events.push({ target: `cap-${scene.id}-${bi}`, t: +(start + s.duration + 0.15).toFixed(3), kind: 'hide', scene: scene.id, caption: true });
      }
      t = start + s.duration + sp.beatGap;
    }
    // Cut to the next scene only after everything in this one has faded in and been seen. The two scenes
    // share one cut time, on a whole frame, so there is never a blank or doubled frame between them.
    if (scene !== spec.scenes.at(-1)) {
      const last = beats.at(-1);
      // (unchanged for videos without motion, so approved videos still match)
      const shown = Math.max(Math.max(last.end, ...events.filter(e => e.scene === scene.id && e.kind === 'show').map(e => e.t)) + fade,
        ...motions.filter(m => m.scene === scene.id).map(m => m.t + m.duration + (m.spec.click ? CLICK_SECONDS : 0)));
      last.settled = +(shown + 0.1).toFixed(3);
      const cut = +(Math.ceil((shown + SCENE_HOLD) * fps) / fps).toFixed(4);
      sceneWindows[scene.id] = { start: sceneStart, end: cut };
      sceneStart = cut;
      t = cut + SCENE_LEAD;
    }
  }
  if (problems.length) throw new PipelineError('timeline', problems);
  const total = Math.ceil(t - sp.beatGap + sp.tail);
  sceneWindows[spec.scenes.at(-1).id] = { start: sceneStart, end: total };
  for (const b of beats) b.settled ??= +Math.min(b.end + fade + 0.1, total - 0.1).toFixed(3);
  events.sort((a, b) => a.t - b.t || a.target.localeCompare(b.target));
  motions.sort((a, b) => a.t - b.t || a.target.localeCompare(b.target));

  // QA checkpoints: middle and end of every beat, plus the final frame
  const checkpoints = [];
  for (const b of beats) {
    checkpoints.push(+(b.start + b.duration / 2).toFixed(3));
    checkpoints.push(b.settled);
  }
  checkpoints.push(+(total - 0.2).toFixed(3));
  // snap to exact frame times so preview screenshots and video frames show the same instant
  const snapped = [...new Set(checkpoints.map(c => Math.round(c * fps)))].sort((a, b) => a - b);
  return { beats, events, motions, clickSeconds: CLICK_SECONDS, sceneWindows, total, fade, fps, checkpointFrames: snapped, checkpoints: snapped.map(k => +(k / fps).toFixed(4)) };
}

// What should be visible at time t (used by QA)
export function visibleAt(timeline, t) {
  const state = new Map();
  for (const e of timeline.events) {
    if (e.t + timeline.fade <= t) state.set(e.target, e.kind === 'show');
    else if (e.t <= t) state.set(e.target, null);                       // mid-fade: don't judge
    else if (!state.has(e.target)) state.set(e.target, false);          // not started yet
  }
  for (const [k, v] of state) if (v === null) state.delete(k);
  return state;   // target -> true (fully shown) / false (fully hidden); targets mid-fade are omitted
}
