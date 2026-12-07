// End-to-end test without Docker or an API key: mock AI server + renderer worker + app, all as local processes.
//   node test/run.mjs
// Needs the renderer toolchain on this machine (Chrome, ffmpeg, Python with kokoro-onnx; see renderer/toolchain.json).
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';
import YAML from 'yaml';
import { startMock } from './mock-llm.mjs';
import { ZipWriter } from '../src/zip.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..'), RENDERER = resolve(APP, '..', 'renderer');
const DATA = mkdtempSync(join(tmpdir(), 'vidifier-e2e-'));
const PORT = 8099, MOCK = 4011, AUTH = 'Basic ' + Buffer.from('admin:test-password').toString('base64');
const BASE = `http://127.0.0.1:${PORT}`;
const procs = [];
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const section = (s) => console.log(`\n== ${s}  (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

function run(name, args, env) {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', d => process.env.VERBOSE && process.stdout.write(`[${name}] ${d}`));
  p.stderr.on('data', d => process.stdout.write(`[${name}!] ${d}`));
  procs.push(p); return p;
}
const api = async (path, opts = {}) => {
  const res = await fetch(BASE + path, { ...opts, headers: { Authorization: AUTH, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  return { status: res.status, headers: res.headers, json: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
};
const get = (path, headers = {}) => fetch(BASE + path, { headers: { Authorization: AUTH, ...headers } });
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
async function waitFor(id, statuses, label) {
  const start = Date.now(); let job, last = '';
  for (;;) {
    job = (await api(`/api/jobs/${id}`)).json.job;
    if (job.status !== last) { console.log(`      ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${label}: ${job.status}`); last = job.status; }
    if (statuses.includes(job.status) || job.status === 'failed') break;
    if (Date.now() - start > 15 * 60000) break;
    await sleep(800);
  }
  if (!statuses.includes(job.status)) console.log(JSON.stringify({ error: job.error, stage: job.failedStage, problems: job.problems }, null, 2));
  return job;
}
const zipNames = (buf) => {
  const f = join(DATA, `check-${Date.now()}.zip`); writeFileSync(f, buf);
  return execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))', f]).toString().trim().split('\n');
};
async function memZip(entries) {          // a small .docx-style zip, built with the app's own writer
  const chunks = [];
  const out = new Writable({ write(c, e, cb) { chunks.push(c); cb(); } });
  const done = new Promise(r => out.on('finish', r));
  const z = new ZipWriter(out);
  for (const [n, d] of entries) await z.addBuffer(n, d);
  await z.finish(); await done;
  return Buffer.concat(chunks);
}

try {
  const { calls, srv } = await startMock(MOCK);
  run('renderer', [join(RENDERER, 'bin', 'worker.mjs')], { VIDIFIER_DATA: DATA, EXPLAINER_CACHE: process.env.EXPLAINER_CACHE || join(DATA, 'cache') });
  run('app', [join(APP, 'src', 'server.mjs')], {
    VIDIFIER_DATA: DATA, PORT: String(PORT), APP_PASSWORD: 'test-password', LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: `http://127.0.0.1:${MOCK}/v1`, OPENAI_MODEL: 'gpt-test', DEEPSEEK_API_KEY: '',
  });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ } await sleep(200); }

  section('basics');
  check((await fetch(`${BASE}/api/jobs`)).status === 401, 'API refuses requests without the password');
  const cfg = await api('/api/config');
  check(cfg.json.providers.length === 1 && cfg.json.providers[0].id === 'openai', 'only providers with a key are offered');
  check((await post('/api/jobs', { title: '', brief: 'x' })).status === 400, 'a job without a title is rejected');

  section('settings: voice, pronunciations, brand kit, presets');
  check((await api('/api/settings', { method: 'PUT', body: JSON.stringify({ brand: { background: '#f0f0f0' } }) })).status === 400, 'a light brand background is refused');
  check((await api('/api/settings', { method: 'PUT', body: JSON.stringify({ pronunciations: [{ term: 'node.js', say: 'node jay ess' }] }) })).status === 400, 'a pronunciation term with a full stop is refused');
  const put = await api('/api/settings', { method: 'PUT', body: JSON.stringify({
    voice: { name: 'bm_george', speed: 1.05 },
    pronunciations: [{ term: 'Ingress', say: 'in-gress' }, { term: 'etcd', say: 'et see dee' }],
    brand: { accent: '#3cc9f2', background: '#10141a', intro: { title: 'Kubernetes basics', subtitle: 'Part 1' }, outro: { title: 'Thanks for watching' } },
  }) });
  check(put.status === 200 && put.json.voice.name === 'bm_george' && put.json.pronunciations.length === 2, 'voice, pronunciations and brand colours saved');
  const svg = readFileSync(join(RENDERER, 'examples', 'k8s-short', 'logo.svg'));
  check((await fetch(`${BASE}/api/settings/logo`, { method: 'POST', headers: { Authorization: AUTH }, body: '<svg onload="alert(1)"></svg>' })).status === 400, 'an SVG with a script is refused');
  const logo = await fetch(`${BASE}/api/settings/logo`, { method: 'POST', headers: { Authorization: AUTH }, body: svg });
  check(logo.ok && (await logo.json()).brand.logo === 'logo.svg', 'logo uploaded');
  check((await get('/api/settings/logo')).headers.get('content-security-policy')?.includes('sandbox'), 'uploaded files are served sandboxed');
  const sample = await post('/api/voice-sample', { voice: 'bm_george', speed: 1.05, term: 'kube-proxy', say: 'cube proxy' });
  const wav = sample.json?.url && await get(sample.json.url);
  check(wav?.ok && (await wav.arrayBuffer()).byteLength > 20000, `voice sample made by the renderer (${sample.status})`);
  const pr = await post('/api/presets', { name: 'K8s for beginners', values: { audience: 'beginners', minutes: 2, captions: true, format: 'landscape', useBrand: true } });
  check(pr.json?.presets?.length === 1, 'preset saved');
  check((await api(`/api/presets/${pr.json.presets[0].id}`, { method: 'DELETE' })).json.presets.length === 0, 'preset deleted');

  section('material');
  const docx = await memZip([['[Content_Types].xml', '<Types/>'], ['word/document.xml',
    '<w:document><w:body><w:p><w:r><w:t>DNS turns names into addresses.</w:t></w:r></w:p><w:p><w:r><w:t>The TTL is 300 seconds &amp; caches respect it.</w:t></w:r></w:p></w:body></w:document>']]);
  const md = await (await fetch(`${BASE}/api/material`, { method: 'POST', headers: { Authorization: AUTH, 'X-Filename': 'notes.docx' }, body: docx })).json();
  check(/DNS turns names into addresses\.\nThe TTL is 300 seconds & caches/.test(md.text || ''), 'text read from a .docx');
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nHello <i>there</i>\n\n2\n00:00:03,500 --> 00:00:05,000\nDNS is a phone book\n';
  const ms = await (await fetch(`${BASE}/api/material`, { method: 'POST', headers: { Authorization: AUTH, 'X-Filename': 'talk.srt' }, body: srt })).json();
  check(ms.text === 'Hello there DNS is a phone book', 'text read from subtitles');
  const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 10 50 Td (Hello kube-proxy) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
  const mp = await (await fetch(`${BASE}/api/material`, { method: 'POST', headers: { Authorization: AUTH, 'X-Filename': 'paper.pdf' }, body: pdf })).json();
  check(mp.text === 'Hello kube-proxy', 'text read from a PDF');
  check((await fetch(`${BASE}/api/material`, { method: 'POST', headers: { Authorization: AUTH, 'X-Filename': 'x.exe' }, body: 'MZ' })).status === 400, 'unsupported file types are refused');
  const fields = await post('/api/brief-from-material', { material: md.text.repeat(4), provider: 'openai' });
  check(fields.status === 200 && fields.json.fields.title && fields.json.fields.minutes === 1.5, 'form fields suggested from material (1 AI call)');

  section('new video: brand kit, storyboard review');
  const callsBefore = calls.length;
  const created = await post('/api/jobs', { title: 'How a request reaches your Pod', brief: 'Follow one request into a Kubernetes cluster and back.',
    audience: 'beginners', minutes: 0.5, provider: 'openai', useBrand: true, review: true, material: md.text });
  check(created.status === 201, 'job created');
  const id = created.json.id;
  let job = await waitFor(id, ['review'], 'A');
  check(job.status === 'review', 'stops at the storyboard for approval');
  const jc = calls.slice(callsBefore);
  check(jc.length === 3 && jc[1].stageInPrompt === 'validate' && jc[2].stageInPrompt === 'qa', `draft, then repairs of validation and layout (${jc.length} calls)`);
  check(job.events.some(e => /Check failed \(validate\)/.test(e.msg)) && job.events.some(e => /Preflight failed in qa/.test(e.msg)), 'both failures are visible in the job log');
  check(existsSync(join(DATA, 'jobs', id, 'llm', '01-draft.json')) && existsSync(join(DATA, 'jobs', id, 'llm', '03-repair-qa.json')), 'every AI request and response is saved');
  const draftReq = JSON.parse(readFileSync(join(DATA, 'jobs', id, 'llm', '01-draft.json'), 'utf8'));
  check(/<<<MATERIAL[\s\S]*TTL is 300 seconds/.test(draftReq.messages[1].content) && /logo is shown/.test(draftReq.messages[1].content), 'the draft request carries the material and the logo rule');
  const spec1 = YAML.parse(await (await get(`/api/jobs/${id}/file?p=spec/video.yaml`)).text());
  check(spec1.brand?.logo === 'logo.svg' && spec1.brand.accent === '#3cc9f2' && spec1.brand.intro.title === 'Kubernetes basics' && spec1.voice.name === 'bm_george', 'spec carries the brand kit and voice');
  check(spec1.pronounce?.Ingress === 'in-gress' && !spec1.pronounce.etcd, 'only pronunciations used in the narration are added');
  const sb = (await api(`/api/jobs/${id}/storyboard`)).json;
  check(sb?.beats?.length === 4 && sb.beats.every(b => b.say && b.frameUrl), 'storyboard has a card per beat');
  const frame = await get(sb.beats[0].frameUrl);
  check(frame.ok && frame.headers.get('content-type') === 'image/jpeg', 'storyboard frames are served');
  check(job.versions.length === 1 && job.versions[0].label === 'First draft', 'version 1 saved');

  section('narration edit (no AI unless anchors break)');
  const cBefore = calls.length;
  check((await post(`/api/jobs/${id}/narration`, { beats: [{ n: 1, say: '' }] })).status === 400, 'empty narration is refused');
  const ne = await post(`/api/jobs/${id}/narration`, { beats: [{ n: 1, say: 'When you open the app, your request first reaches a load balancer that the cloud provider runs.' }] });
  check(ne.status === 200, 'narration edit accepted');
  job = await waitFor(id, ['review'], 'A narration');
  check(job.status === 'review' && calls.length === cBefore && job.versions.length === 2 && /Narration edits/.test(job.versions[1].label), 'rebuilt to the storyboard with no AI call; version 2 saved');

  section('approve and render');
  check((await post(`/api/jobs/${id}/approve`)).status === 200, 'approved');
  job = await waitFor(id, ['done'], 'A render');
  check(job.status === 'done' && job.outputs.mp4 && job.outputs.captionsSrt && job.outputs.thumbnail, 'rendered with captions files and a thumbnail');
  const srtOut = await (await get(`/api/jobs/${id}/output?w=captionsSrt`)).text();
  check(/^1\n00:00:0\d,\d{3} --> 00:00:\d\d,\d{3}\n/.test(srtOut) && /provider runs\./.test(srtOut), 'captions file follows the edited narration');
  const range = await get(`/api/jobs/${id}/output?w=mp4`, { Range: 'bytes=0-1023' });
  check(range.status === 206 && range.headers.get('content-type') === 'video/mp4', 'video streams with range requests (seeking works)');
  const pub = (await api(`/api/jobs/${id}/publish`)).json;
  check(pub.title === job.title && pub.description.length > 20 && /^0:00 /.test(pub.chapters), 'title, description and chapters for publishing');
  const zip = Buffer.from(await (await get(`/api/jobs/${id}/export`)).arrayBuffer());
  const names = zipNames(zip);
  check(['.mp4', '.srt', '.vtt', 'thumbnail.jpg', 'description.txt', 'spec/video.yaml'].every(s => names.some(n => n.endsWith(s))), `export pack is a valid zip (${names.length} files)`);
  check((await get(`/api/jobs/${id}/file?p=../../queue`)).status === 400, 'file downloads cannot leave the job folder');

  section('change it in plain words');
  const rv = await post(`/api/jobs/${id}/revise`, { instruction: 'Make the last line friendlier.' });
  check(rv.status === 200, 'change request accepted');
  job = await waitFor(id, ['review'], 'A revise');
  const revCall = JSON.parse(readFileSync(join(DATA, 'jobs', id, 'llm', String(job.attempts.llmCalls).padStart(2, '0') + '-revise.json'), 'utf8'));
  check(/Make the last line friendlier/.test(revCall.messages[1].content) && /cloud provider runs/.test(revCall.messages[1].content), 'the revise request has the instruction and the current (edited) spec');
  check(job.versions.length === 3 && /^Change: Make the last line/.test(job.versions[2].label) && job.events.some(e => /Reworded the last beat/.test(e.msg)), 'version 3 saved with what the AI changed');
  const v2 = await (await get(`/api/jobs/${id}/file?p=${job.versions[1].yaml}`)).text(), v3 = await (await get(`/api/jobs/${id}/file?p=${job.versions[2].yaml}`)).text();
  check(v2 !== v3 && /hop by hop, until it reaches you/.test(v2) && /so you always get an answer/.test(v3), 'old and new versions are both kept for the diff');

  section('vertical version');
  const vv = await post(`/api/jobs/${id}/vertical`);
  check(vv.status === 201 && vv.json.look.format === 'vertical', 'vertical job created');
  let vjob = await waitFor(vv.json.id, ['review'], 'B');
  const vspec = YAML.parse(await (await get(`/api/jobs/${vjob.id}/file?p=spec/video.yaml`)).text());
  check(vspec.format === 'vertical' && vspec.brand?.logo === 'logo.svg', 'vertical spec keeps the brand kit');
  await post(`/api/jobs/${vjob.id}/approve`);
  vjob = await waitFor(vjob.id, ['done'], 'B render');
  const vr = vjob.status === 'done' && await (await get(`/api/jobs/${vjob.id}/output?w=verifyReport`)).json();
  check(vr && vr.video.width === 1080 && vr.video.height === 1920 && !vr.problems.length, 'vertical video is 1080×1920 and verified');

  section('storage');
  await post(`/api/jobs/${id}/approve`);
  job = await waitFor(id, ['done'], 'A render 2');
  const u1 = (await api('/api/storage')).json;
  check(u1.disk.free > 0 && u1.jobs.length >= 2 && u1.removable > 0 && u1.cache > 0, 'disk use, per-video sizes and cache size reported');
  const cl = (await post('/api/storage/clean')).json;
  check(cl.freed > 0 && cl.usage.removable === 0, `working files cleaned (${(cl.freed / 1e6).toFixed(1)} MB freed)`);
  check((await get(`/api/jobs/${id}/output?w=mp4`)).ok && (await api(`/api/jobs/${id}/storyboard`)).status === 200 && (await get(`/api/jobs/${id}/export`)).ok, 'video, storyboard and export pack still work after clean-up');
  const bk = zipNames(Buffer.from(await (await get('/api/storage/backup?videos=0')).arrayBuffer()));
  check(bk.includes('settings/settings.json') && bk.includes(`jobs/${id}/job.json`) && !bk.some(n => n.endsWith('.mp4')) && bk.includes('RESTORE.txt'), `backup without videos is a valid zip (${bk.length} files)`);
  const cc = await post('/api/storage/clear-cache');
  check(cc.status === 200 && cc.json.usage.cache === 0, 'render cache cleared');

  section('hand-written spec');
  const before = calls.length;
  const manual = await post('/api/jobs/manual', { title: 'Broken', yaml: 'video: x\ntheme: dark-serif@1\nscenes: []\n' });
  const mj = await waitFor(manual.json.id, ['done'], 'manual');
  check(mj.status === 'failed' && mj.problems.some(p => /scenes/.test(p)) && calls.length === before, 'a broken hand-written spec is rejected with its problems and no AI call');

  srv.close();
} catch (e) {
  console.error(e); failures++;
} finally {
  for (const p of procs) p.kill('SIGTERM');
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
