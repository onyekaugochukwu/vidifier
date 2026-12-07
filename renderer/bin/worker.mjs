#!/usr/bin/env node
// Renderer worker: takes build tickets from a folder queue on the shared volume, runs them one at a
// time, and writes a result file next to the job. It has no network and no knowledge of AI models.
//
//   $DATA/queue/<ts>-<job>-<seq>.json        ticket written by the app
//   $DATA/queue/working/…                   claimed ticket (moved back to queue/ if the worker restarts)
//   $DATA/jobs/<job>/results/<seq>-<mode>.json   result written by the worker
//   $DATA/jobs/<job>/renderer.log           stage log, appended live
//   $DATA/renderer-heartbeat.json           liveness + what it's doing
import { readdirSync, renameSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { runBuild } from '../pipeline/build.mjs';
import { PipelineError, setLogSink } from '../pipeline/util.mjs';
import { speakSample } from '../pipeline/tts.mjs';
import { VOICES } from '../pipeline/look.mjs';

const DATA = resolve(process.env.VIDIFIER_DATA || '/data');
const Q = join(DATA, 'queue'), W = join(Q, 'working'), JOBS = join(DATA, 'jobs'), SAMPLES = join(DATA, 'samples');
const CACHE = process.env.EXPLAINER_CACHE || join(DATA, 'cache');
for (const d of [Q, W, JOBS, CACHE, SAMPLES]) mkdirSync(d, { recursive: true });

const writeAtomic = (p, obj) => { writeFileSync(p + '.tmp', JSON.stringify(obj, null, 2)); renameSync(p + '.tmp', p); };
const inside = (p) => { const r = resolve(DATA, p); if (!r.startsWith(JOBS + '/')) throw new Error(`path outside jobs/: ${p}`); return r; };
let busy = null;
const heartbeat = () => writeAtomic(join(DATA, 'renderer-heartbeat.json'), { ts: Date.now(), pid: process.pid, busy });

// tickets claimed by a worker that died go back to the queue
for (const f of readdirSync(W)) renameSync(join(W, f), join(Q, f));

// voice samples for the settings page: {mode:'sample', id, text, voice, speed, pronounce}
function handleSample(ticket) {
  const id = String(ticket.id || '');
  if (!/^[a-f0-9]{16}$/.test(id)) throw new Error('bad sample id');
  const result = join(SAMPLES, `${id}.json`);
  try {
    if (!VOICES[ticket.voice]) throw new Error(`unknown voice ${ticket.voice}`);
    const dir = join(SAMPLES, id); mkdirSync(dir, { recursive: true });
    const text = String(ticket.text || '').slice(0, 300);
    const speed = Math.min(1.3, Math.max(0.75, Number(ticket.speed) || 1));
    const pron = (Array.isArray(ticket.pronounce) ? ticket.pronounce : []).slice(0, 50).map(([a, b]) => [String(a), String(b)]);
    const wav = speakSample({ text, voice: ticket.voice, speed, pronounce: pron }, dir);
    renameSync(wav, join(SAMPLES, `${id}.wav`));
    rmSync(dir, { recursive: true, force: true });
    writeAtomic(result, { ok: true });
  } catch (e) {
    writeAtomic(result, { ok: false, error: String(e.stderr?.toString().slice(-400) || e.message) });
  }
}

async function handle(file) {
  const ticket = JSON.parse(readFileSync(join(W, file), 'utf8'));
  if (ticket.mode === 'sample') { busy = { job: null, mode: 'sample', since: Date.now(), stage: 'tts' }; heartbeat(); handleSample(ticket); rmSync(join(W, file), { force: true }); busy = null; heartbeat(); return; }
  const jobDir = inside(`jobs/${ticket.job}`);
  const resultsDir = join(jobDir, 'results'); mkdirSync(resultsDir, { recursive: true });
  const logFile = join(jobDir, 'renderer.log');
  const stamp = () => new Date().toISOString().slice(11, 19);
  appendFileSync(logFile, `\n[${stamp()}] ${ticket.mode} #${ticket.seq} started\n`);
  busy = { job: ticket.job, mode: ticket.mode, since: Date.now(), stage: 'validate' }; heartbeat();
  setLogSink((stage, msg) => { appendFileSync(logFile, `[${stamp()}] ${stage.padEnd(9)} ${msg}\n`); busy.stage = stage; heartbeat(); });

  const specPath = inside(ticket.spec), buildDir = inside(ticket.build);
  let result;
  try {
    if (ticket.mode !== 'preflight' && ticket.mode !== 'render') throw new Error(`unknown mode ${ticket.mode}`);
    if (ticket.mode === 'preflight') rmSync(buildDir, { recursive: true, force: true });
    const r = await runBuild({ specPath, buildDir, cacheRoot: CACHE, mode: ticket.mode });
    const rel = (p) => relative(DATA, p);
    result = { ok: true, mode: ticket.mode, seconds: Math.round(r.seconds), duration: r.timeline.total,
      outputs: r.mp4
        ? { mp4: rel(r.mp4), contactSheet: rel(join(buildDir, 'verify', 'contact-sheet.jpg')), verifyReport: rel(join(buildDir, 'verify', 'verify-report.json')),
            storyboard: rel(r.storyboard), ...Object.fromEntries(Object.entries(r.exports).map(([k, v]) => [k, rel(v)])) }
        : { qaReport: rel(join(buildDir, 'qa', 'qa-report.json')), storyboard: rel(r.storyboard) } };
  } catch (e) {
    result = e instanceof PipelineError
      ? { ok: false, mode: ticket.mode, stage: e.stage, problems: e.problems }
      : { ok: false, mode: ticket.mode, stage: 'internal', problems: [String(e.stack || e).slice(0, 2000)] };
  }
  setLogSink(null);
  appendFileSync(logFile, `[${stamp()}] ${ticket.mode} #${ticket.seq} ${result.ok ? 'passed' : `failed in ${result.stage}`}\n`);
  writeAtomic(join(resultsDir, `${ticket.seq}-${ticket.mode}.json`), result);
  rmSync(join(W, file), { force: true });
  busy = null; heartbeat();
}

console.log(`renderer worker: data=${DATA} cache=${CACHE}`);
heartbeat();
setInterval(heartbeat, 5000).unref();
for (;;) {
  const next = readdirSync(Q).filter(f => f.endsWith('.json')).sort()[0];
  if (!next) { await new Promise(r => setTimeout(r, 1000)); continue; }
  try { renameSync(join(Q, next), join(W, next)); } catch { continue; }   // someone else claimed it
  try { await handle(next); }
  catch (e) { console.error('ticket failed outside the build:', e); rmSync(join(W, next), { force: true }); busy = null; }
}
