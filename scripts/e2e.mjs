#!/usr/bin/env node
// Drive a running vidifier through its web API: submit a brief, check and approve the storyboard,
// wait, download the results. Optionally also ask for a change and make a vertical version.
// Used by CI (with the mock AI and with real OpenAI) and handy for smoke-testing a deployment.
//
//   node scripts/e2e.mjs --url http://localhost:8080 --password PW --title "..." --brief "..." \
//        [--minutes 1] [--provider openai] [--format landscape|vertical] [--timeout 45] [--out e2e-out]
//        [--expect-ai-calls 3] [--change "make beat 2 slower"] [--vertical true]
// Node 18+ only, no dependencies.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const url = (args.url || 'http://localhost:8080').replace(/\/+$/, '');
const auth = 'Basic ' + Buffer.from(`${args.user || 'admin'}:${args.password || ''}`).toString('base64');
const OUT = args.out || 'e2e-out';
const timeoutMin = Number(args.timeout || 45);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const T0 = Date.now();
const api = async (path, opts = {}) => {
  const res = await fetch(url + path, { ...opts, headers: { Authorization: auth, 'Content-Type': 'application/json' } });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${json?.error || text.slice(0, 200)}`);
  return json;
};
async function save(path, dir, name) {
  const res = await fetch(url + path, { headers: { Authorization: auth } });
  if (res.ok) { writeFileSync(join(dir, name), Buffer.from(await res.arrayBuffer())); return true; }
  return false;
}

/** Wait for a job to finish, approving its storyboard when it stops for review. Saves everything into dir. */
async function finish(id, label, dir) {
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  let job, last = '', approved = 0;
  for (;;) {
    job = (await api(`/api/jobs/${id}`)).job;
    if (job.status !== last) { console.log(`${String(Math.round((Date.now() - T0) / 1000)).padStart(5)}s  ${label}: ${job.status}  (AI calls ${job.attempts.llmCalls}, preflight rounds ${job.attempts.preflightRounds})`); last = job.status; }
    if (job.status === 'review') {
      const sb = await api(`/api/jobs/${id}/storyboard`);
      writeFileSync(join(dir, `storyboard-${++approved}.json`), JSON.stringify(sb, null, 2));
      console.log(`        storyboard: ${sb.beats.length} beats, ${Math.round(sb.total)}s, ${sb.format}; approving`);
      for (const b of sb.beats) console.log(`          ${String(b.n).padStart(2)}. ${b.say.slice(0, 110)}`);
      for (const b of sb.beats) await save(b.frameUrl, dir, `storyboard-${approved}-beat-${String(b.n).padStart(2, '0')}.jpg`);
      await api(`/api/jobs/${id}/approve`, { method: 'POST' });
      continue;
    }
    if (job.status === 'done' || job.status === 'failed') break;
    if (Date.now() - t0 > timeoutMin * 60000) { console.error(`${label}: timed out after ${timeoutMin} min`); break; }
    await sleep(3000);
  }
  writeFileSync(join(dir, 'job.json'), JSON.stringify(job, null, 2));
  await save(`/api/jobs/${id}/file?p=spec/video.yaml`, dir, 'video.yaml');
  await save(`/api/jobs/${id}/file?p=spec/compute.py`, dir, 'compute.py');
  await save(`/api/jobs/${id}/file?p=renderer.log`, dir, 'renderer.log');
  for (const v of job.versions || []) await save(`/api/jobs/${id}/file?p=${encodeURIComponent(v.yaml)}`, dir, `version-${v.n}.yaml`);
  if (job.status !== 'done') {
    console.error(`${label} FAILED in ${job.failedStage}: ${job.error}`);
    for (const p of job.problems || []) console.error(`  - ${p}`);
    return null;
  }
  const ok = await save(`/api/jobs/${id}/output?w=mp4`, dir, `${id}.mp4`)
    && await save(`/api/jobs/${id}/output?w=contactSheet`, dir, 'contact-sheet.jpg')
    && await save(`/api/jobs/${id}/output?w=verifyReport`, dir, 'verify-report.json')
    && await save(`/api/jobs/${id}/export`, dir, 'export-pack.zip');
  console.log(`        ${label} done: ${Math.round(job.outputs.duration)}s ${job.look?.format || 'landscape'} video; tokens ${job.usage.total_tokens}; files in ${dir}/`);
  return ok ? job : null;
}

mkdirSync(OUT, { recursive: true });
for (let i = 0; ; i++) {                       // wait for the app to come up
  try { if ((await fetch(url + '/healthz')).ok) break; } catch { /* starting */ }
  if (i > 90) throw new Error(`app not reachable at ${url}`);
  await sleep(2000);
}
const cfg = await api('/api/config');
console.log(`app up; providers: ${cfg.providers.map(p => `${p.id}(${p.model})`).join(', ')}; renderer: ${cfg.renderer.state}`);

const job0 = await api('/api/jobs', { method: 'POST', body: JSON.stringify({
  title: args.title || 'What a Kubernetes Service does', brief: args.brief || 'Explain how a Service gives changing Pods one stable address.',
  audience: args.audience || 'beginners', minutes: Number(args.minutes || 1), provider: args.provider || cfg.defaultProvider, captions: args.captions === 'true',
  format: args.format || 'landscape', review: true,
}) });
console.log(`job ${job0.id} created`);

let ok = true;
let job = await finish(job0.id, 'video', join(OUT, '1-original'));
if (!job) ok = false;
if (ok && args['expect-ai-calls'] && job.attempts.llmCalls !== Number(args['expect-ai-calls'])) {
  console.error(`expected ${args['expect-ai-calls']} AI calls, got ${job.attempts.llmCalls}`); ok = false;
}

if (ok && args.change) {
  console.log(`\nchange request: ${args.change}`);
  await api(`/api/jobs/${job.id}/revise`, { method: 'POST', body: JSON.stringify({ instruction: args.change }) });
  job = await finish(job.id, 'change', join(OUT, '2-changed'));
  if (!job) ok = false;
  else {
    const changed = job.events.filter(e => /^The AI changed:/.test(e.msg)).at(-1);
    console.log(`        ${changed ? changed.msg : 'the AI did not list its changes'}; ${job.versions.length} versions`);
  }
}

if (ok && args.vertical === 'true') {
  console.log(`\nvertical version`);
  const v = await api(`/api/jobs/${job.id}/vertical`, { method: 'POST' });
  if (!await finish(v.id, 'vertical', join(OUT, '3-vertical'))) ok = false;
}

console.log(ok ? `\nall done in ${Math.round((Date.now() - T0) / 1000)}s` : '\nFAILED');
process.exit(ok ? 0 : 1);
