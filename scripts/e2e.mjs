#!/usr/bin/env node
// Drive a running vidifier through its web API: submit a brief, wait, download the results.
// Used by CI (with the mock AI and with real OpenAI) and handy for smoke-testing a deployment.
//
//   node scripts/e2e.mjs --url http://localhost:8080 --password PW --title "..." --brief "..." \
//        [--minutes 1] [--provider openai] [--format landscape|vertical] [--timeout 45] [--out e2e-out] [--expect-ai-calls 3]
// The job stops at the storyboard for review; this script checks the storyboard and approves it.
// Node 18+ only, no dependencies.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const url = (args.url || 'http://localhost:8080').replace(/\/+$/, '');
const auth = 'Basic ' + Buffer.from(`${args.user || 'admin'}:${args.password || ''}`).toString('base64');
const out = args.out || 'e2e-out';
const timeoutMin = Number(args.timeout || 45);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const api = async (path, opts = {}) => {
  const res = await fetch(url + path, { ...opts, headers: { Authorization: auth, 'Content-Type': 'application/json' } });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${json?.error || text.slice(0, 200)}`);
  return json;
};

mkdirSync(out, { recursive: true });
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

const t0 = Date.now();
let job, last = '';
for (;;) {
  job = (await api(`/api/jobs/${job0.id}`)).job;
  const line = `${job.status}${job.status === 'repairing' ? '' : ''}`;
  if (line !== last) { console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(5)}s  ${line}  (AI calls ${job.attempts.llmCalls}, preflight rounds ${job.attempts.preflightRounds})`); last = line; }
  if (job.status === 'review') {
    const sb = await api(`/api/jobs/${job.id}/storyboard`);
    writeFileSync(join(out, 'storyboard.json'), JSON.stringify(sb, null, 2));
    console.log(`        storyboard: ${sb.beats.length} beats, ${Math.round(sb.total)}s; approving`);
    for (const b of sb.beats) console.log(`          ${String(b.n).padStart(2)}. ${b.say.slice(0, 110)}`);
    await api(`/api/jobs/${job.id}/approve`, { method: 'POST' });
    continue;
  }
  if (job.status === 'done' || job.status === 'failed') break;
  if (Date.now() - t0 > timeoutMin * 60000) { console.error(`timed out after ${timeoutMin} min`); break; }
  await sleep(3000);
}

writeFileSync(join(out, 'job.json'), JSON.stringify(job, null, 2));
const save = async (path, name) => {
  const res = await fetch(url + path, { headers: { Authorization: auth } });
  if (res.ok) { writeFileSync(join(out, name), Buffer.from(await res.arrayBuffer())); return true; }
  return false;
};
await save(`/api/jobs/${job.id}/file?p=spec/video.yaml`, 'video.yaml');
await save(`/api/jobs/${job.id}/file?p=spec/compute.py`, 'compute.py');
await save(`/api/jobs/${job.id}/file?p=renderer.log`, 'renderer.log');

let ok = job.status === 'done';
if (ok) {
  ok = await save(`/api/jobs/${job.id}/output?w=mp4`, `${job.id}.mp4`)
    && await save(`/api/jobs/${job.id}/output?w=contactSheet`, 'contact-sheet.jpg')
    && await save(`/api/jobs/${job.id}/output?w=verifyReport`, 'verify-report.json')
    && await save(`/api/jobs/${job.id}/export`, 'export-pack.zip');
  console.log(`done: ${Math.round(job.outputs.duration)}s video in ${Math.round((Date.now() - t0) / 1000)}s; tokens ${job.usage.total_tokens}; files in ${out}/`);
} else {
  console.error(`FAILED in ${job.failedStage}: ${job.error}`);
  for (const p of job.problems || []) console.error(`  - ${p}`);
}
if (ok && args['expect-ai-calls'] && job.attempts.llmCalls !== Number(args['expect-ai-calls'])) {
  console.error(`expected ${args['expect-ai-calls']} AI calls, got ${job.attempts.llmCalls}`); ok = false;
}
process.exit(ok ? 0 : 1);
