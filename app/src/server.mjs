// HTTP server: the web UI, a small JSON API, and file downloads. No framework, no session state.
import http from 'node:http';
import { createReadStream, statSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import YAML from 'yaml';
import { config, availableProviders } from './config.mjs';
import { createJob, getJob, listJobs, deleteJob, save, event, jobDir, ACTIVE, recoverInterrupted, writeAtomic, draftPath, readJsonFile } from './jobs.mjs';
import { runJob, retryJob, enqueue } from './orchestrator.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.yaml': 'text/yaml; charset=utf-8', '.py': 'text/x-python; charset=utf-8', '.log': 'text/plain; charset=utf-8' };

if (!config.auth.password && !config.auth.disabled) {
  console.error('APP_PASSWORD is not set. Set it in .env (or set ALLOW_NO_AUTH=true for a trusted local network only).');
  process.exit(1);
}
if (!availableProviders().length) console.warn('warning: no OPENAI_API_KEY or DEEPSEEK_API_KEY set; only manual specs can be built');

function authorized(req) {
  if (config.auth.disabled) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...rest] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  const p = rest.join(':');
  const eq = (a, b) => { const A = Buffer.from(a), B = Buffer.from(b); return A.length === B.length && timingSafeEqual(A, B); };
  return eq(u, config.auth.user) & eq(p, config.auth.password);
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const bad = (res, msg, code = 400) => send(res, code, { error: msg });

async function body(req, limit = 2 << 20) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('request too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new Error('invalid JSON'); }
}

function serveFile(req, res, path) {
  if (!existsSync(path)) return bad(res, 'not found', 404);
  const size = statSync(path).size, type = MIME[extname(path)] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? parseInt(range[1], 10) : 0, end = range[2] ? Math.min(parseInt(range[2], 10), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
    return createReadStream(path, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  createReadStream(path).pipe(res);
}

// what the UI needs about a job
function view(job, full = false) {
  const v = { id: job.id, title: job.title, status: job.status, source: job.source, provider: job.provider, model: job.model,
    createdAt: job.createdAt, updatedAt: job.updatedAt, attempts: job.attempts, usage: job.usage, outputs: job.outputs,
    error: job.error, failedStage: job.failedStage, problems: job.problems, summary: job.summary, brief: job.brief };
  if (!full) return { id: v.id, title: v.title, status: v.status, createdAt: v.createdAt, outputs: v.outputs ? { duration: v.outputs.duration } : null, error: v.error };
  const dir = jobDir(job.id);
  v.events = job.events;
  v.files = {
    spec: existsSync(join(dir, 'spec', 'video.yaml')),
    compute: existsSync(join(dir, 'spec', 'compute.py')),
    rendererLog: existsSync(join(dir, 'renderer.log')),
  };
  return v;
}

function rendererStatus() {
  const hb = readJsonFile(join(config.dataDir, 'renderer-heartbeat.json'));
  if (!hb) return { state: 'unknown' };
  const age = Date.now() - hb.ts;
  if (hb.busy) return { state: 'busy', job: hb.busy.job, mode: hb.busy.mode, stage: hb.busy.stage, ageSeconds: Math.round(age / 1000) };
  return { state: age < 30000 ? 'idle' : 'offline', ageSeconds: Math.round(age / 1000) };
}

function cleanBrief(b) {
  const s = (v, max) => String(v ?? '').trim().slice(0, max);
  const brief = {
    title: s(b.title, 120), brief: s(b.brief, 6000), audience: s(b.audience || 'beginners', 200),
    minutes: Math.min(8, Math.max(0.5, Number(b.minutes) || 2)), captions: !!b.captions,
    facts: s(b.facts, 6000), style: s(b.style, 2000), provider: s(b.provider || config.defaultProvider, 20).toLowerCase(),
  };
  if (!brief.title) throw new Error('a title is required');
  return brief;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (!authorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="vidifier", charset="UTF-8"' });
      return res.end('authentication required');
    }

    // ---- API ----
    if (p === '/api/config' && req.method === 'GET')
      return send(res, 200, { providers: availableProviders(), defaultProvider: config.defaultProvider, limits: config.limits, renderer: rendererStatus() });

    if (p === '/api/jobs' && req.method === 'GET') return send(res, 200, { jobs: listJobs().map(j => view(j)), renderer: rendererStatus() });

    if (p === '/api/jobs' && req.method === 'POST') {
      const b = await body(req);
      let brief; try { brief = cleanBrief(b); } catch (e) { return bad(res, e.message); }
      if (!brief.brief) return bad(res, 'describe what the video should explain');
      if (!config.providers[brief.provider]?.apiKey) return bad(res, `provider "${brief.provider}" has no API key configured`);
      const job = createJob(brief, 'ai');
      event(job, `Created (${config.providers[brief.provider].label})`);
      enqueue(() => runJob(job));
      return send(res, 201, view(job, true));
    }

    if (p === '/api/jobs/manual' && req.method === 'POST') {
      const b = await body(req);
      let brief, spec;
      try { brief = cleanBrief({ ...b, provider: config.defaultProvider }); spec = YAML.parse(String(b.yaml || '')); }
      catch (e) { return bad(res, `could not read the spec: ${e.message}`); }
      const job = createJob(brief, 'manual');
      writeAtomic(draftPath(job.id), JSON.stringify({ raw: { title: brief.title, summary: '', spec, compute_py: b.compute_py || null }, content: '' }));
      event(job, 'Created from a hand-written spec');
      enqueue(() => runJob(job, { resume: true }));
      return send(res, 201, view(job, true));
    }

    const m = p.match(/^\/api\/jobs\/([0-9a-f-]+)(\/[a-z]+)?$/);
    if (m) {
      const job = getJob(m[1]);
      if (!job) return bad(res, 'no such job', 404);
      const action = m[2] || '';

      if (!action && req.method === 'GET') return send(res, 200, { job: view(job, true), renderer: rendererStatus() });

      if (!action && req.method === 'DELETE') {
        if (ACTIVE.has(job.status)) return bad(res, 'the job is still running', 409);
        deleteJob(job.id); return send(res, 200, { ok: true });
      }

      if (action === '/retry' && req.method === 'POST') {
        if (ACTIVE.has(job.status)) return bad(res, 'the job is already running', 409);
        job.status = 'queued'; event(job, 'Retry requested');
        enqueue(() => retryJob(job));
        return send(res, 200, view(job, true));
      }

      if (action === '/rebuild' && req.method === 'POST') {    // edited spec: same job, no AI
        if (ACTIVE.has(job.status)) return bad(res, 'the job is still running', 409);
        const b = await body(req);
        let spec; try { spec = YAML.parse(String(b.yaml || '')); } catch (e) { return bad(res, `could not read the YAML: ${e.message}`); }
        writeAtomic(draftPath(job.id), JSON.stringify({ raw: { title: job.title, summary: job.summary || '', spec, compute_py: b.compute_py || null }, content: '' }));
        job.source = 'manual'; job.status = 'queued'; job.outputs = null; job.problems = []; job.error = null; job.failedStage = null;
        event(job, 'Rebuilding from your edited spec (no AI)');
        enqueue(() => runJob(job, { resume: true }));
        return send(res, 200, view(job, true));
      }

      if (action === '/file' && req.method === 'GET') {
        const rel = url.searchParams.get('p') || '';
        const dir = jobDir(job.id), full = resolve(dir, rel);
        if (!full.startsWith(dir + '/')) return bad(res, 'bad path', 400);
        return serveFile(req, res, full);
      }

      if (action === '/output' && req.method === 'GET') {          // files the renderer reported, relative to the data dir
        const which = url.searchParams.get('w');
        const rel = job.outputs?.[which];
        if (!rel) return bad(res, 'not available', 404);
        const full = resolve(config.dataDir, rel);
        if (!full.startsWith(jobDir(job.id) + '/')) return bad(res, 'bad path', 400);
        if (url.searchParams.has('download')) res.setHeader('Content-Disposition', `attachment; filename="${job.id}-${full.split('/').pop()}"`);
        return serveFile(req, res, full);
      }
    }

    if (p.startsWith('/api/')) return bad(res, 'not found', 404);

    // ---- static UI ----
    const file = p === '/' ? 'index.html' : p.slice(1);
    const full = resolve(config.publicDir, file);
    if (!full.startsWith(config.publicDir + '/') || !existsSync(full) || !statSync(full).isFile()) return serveFile(req, res, join(config.publicDir, 'index.html'));
    return serveFile(req, res, full);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) bad(res, e.message || 'server error', 500);
  }
});

recoverInterrupted();
server.listen(config.port, () => console.log(`vidifier app on :${config.port} (data ${config.dataDir}, providers: ${availableProviders().map(p => p.id).join(', ') || 'none'})`));
