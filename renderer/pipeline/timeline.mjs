// Stage 4: turn beats + measured speech into absolute times. Pure function of its inputs.
import { normWord, PipelineError } from './util.mjs';

export function buildTimeline(spec, theme, speech) {
  const sp = theme.speech, fade = theme.motion.fade;
  let t = sp.lead;
  const beats = [], events = [], problems = [];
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
        a.show.forEach((target, i) => events.push({ target, t: +(start + at + (a.offset || 0) + i * stagger).toFixed(3), kind: 'show', scene: scene.id }));
      }
      if (spec.captions) {
        events.push({ target: `cap-${scene.id}-${bi}`, t: start, kind: 'show', scene: scene.id, caption: true });
        events.push({ target: `cap-${scene.id}-${bi}`, t: +(start + s.duration + 0.15).toFixed(3), kind: 'hide', scene: scene.id, caption: true });
      }
      t = start + s.duration + sp.beatGap;
    }
  }
  if (problems.length) throw new PipelineError('timeline', problems);
  const total = Math.ceil(t - sp.beatGap + sp.tail);
  events.sort((a, b) => a.t - b.t || a.target.localeCompare(b.target));

  // QA checkpoints: middle and end of every beat, plus the final frame
  const checkpoints = [];
  for (const b of beats) {
    checkpoints.push(+(b.start + b.duration / 2).toFixed(3));
    checkpoints.push(+(Math.min(b.end + fade + 0.1, total - 0.1)).toFixed(3));
  }
  checkpoints.push(+(total - 0.2).toFixed(3));
  // snap to exact frame times so preview screenshots and video frames show the same instant
  const fps = theme.canvas.fps;
  const snapped = [...new Set(checkpoints.map(c => Math.round(c * fps)))].sort((a, b) => a - b);
  return { beats, events, total, fade, fps, checkpointFrames: snapped, checkpoints: snapped.map(k => +(k / fps).toFixed(4)) };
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
