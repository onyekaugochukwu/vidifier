// HTTP server: the web UI, a small JSON API, and file downloads. No framework, no session state.
import http from 'node:http';
import { createReadStream, statSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { timingSafeEqual, createHash } from 'node:crypto';
import YAML from 'yaml';
import { config, availableProviders } from './config.mjs';
import { createJob, getJob, listJobs, deleteJob, save, event, jobDir, ACTIVE, recoverInterrupted, writeAtomic, draftPath, readJsonFile, QUEUE } from './jobs.mjs';
import { runJob, retryJob, enqueue, approveJob, startRevision, startNarrationEdit, startRebuild, startVerticalVersion } from './orchestrator.mjs';
import { getSettings, updateSettings, saveLogo, removeLogo, logoPath, hasBrand, lookForJob, savePreset, deletePreset, VOICES, TERM } from './settings.mjs';
import { extractMaterial, clip, MATERIAL_TYPES, MAX_MATERIAL_CHARS } from './material.mjs';
import { streamExportZip, publishText, outputPath } from './exports.mjs';
import { usage, cleanBuilds, clearCache, streamBackup } from './storage.mjs';
import { callJson } from './llm.mjs';
import { briefFromMaterialMessages, BRIEF_KEYS } from './prompts.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.yaml': 'text/yaml; charset=utf-8', '.py': 'text/x-python; charset=utf-8', '.log': 'text/plain; charset=utf-8',
  '.webp': 'image/webp', '.wav': 'audio/wav', '.srt': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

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

async function raw(req, limit) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error(`the upload is larger than ${Math.round(limit / 1048576)} MB`); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function body(req, limit = 2 << 20) {
  const b = await raw(req, limit);
  try { return JSON.parse(b.toString() || '{}'); } catch { throw new Error('invalid JSON'); }
}

function serveFile(req, res, path) {
  if (!existsSync(path)) return bad(res, 'not found', 404);
  const size = statSync(path).size, type = MIME[extname(path)] || 'application/octet-stream';
  // user files are never run as pages (an SVG could carry a script)
  if (!path.startsWith(config.publicDir + '/')) res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; media-src 'self'; sandbox");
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
    error: job.error, failedStage: job.failedStage, problems: job.problems, summary: job.summary, brief: job.brief,
    look: job.look, versions: job.versions || [], storyboard: !!job.storyboard, parentId: job.parentId || null, duration: job.duration || null };
  if (!full) return { id: v.id, title: v.title, status: v.status, createdAt: v.createdAt, outputs: v.outputs ? { duration: v.outputs.duration } : null, error: v.error,
    format: job.look?.format || 'landscape', thumb: job.outputs?.thumbnail ? true : false };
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
    format: b.format === 'vertical' ? 'vertical' : 'landscape', useBrand: !!b.useBrand, review: b.review !== false,
    material: b.material ? clip(String(b.material)).text : '',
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
    if (p === '/api/config' && req.method === 'GET') {
      const st = getSettings();
      return send(res, 200, { providers: availableProviders(), defaultProvider: config.defaultProvider, limits: config.limits, renderer: rendererStatus(),
        hasBrand: hasBrand(st), presets: st.presets, materialTypes: MATERIAL_TYPES, maxMaterialChars: MAX_MATERIAL_CHARS });
    }

    // ---- settings ----
    if (p === '/api/settings' && req.method === 'GET')
      return send(res, 200, { ...getSettings(), voices: VOICES, hasBrand: hasBrand() });
    if (p === '/api/settings' && req.method === 'PUT') {
      const problems = updateSettings(await body(req));
      return problems.length ? send(res, 400, { error: problems.join('; '), problems }) : send(res, 200, { ...getSettings(), voices: VOICES, hasBrand: hasBrand() });
    }
    if (p === '/api/settings/logo') {
      if (req.method === 'GET') { const lp = logoPath(); return lp ? serveFile(req, res, lp) : bad(res, 'no logo', 404); }
      if (req.method === 'POST') { try { saveLogo(await raw(req, 2 << 20)); } catch (e) { return bad(res, e.message); } return send(res, 200, getSettings()); }
      if (req.method === 'DELETE') { removeLogo(); return send(res, 200, getSettings()); }
    }
    if (p === '/api/presets' && req.method === 'POST') {
      const b = await body(req);
      try { return send(res, 200, { presets: savePreset(b.name, b.values || {}) }); } catch (e) { return bad(res, e.message); }
    }
    const pm = p.match(/^\/api\/presets\/([a-f0-9]{8})$/);
    if (pm && req.method === 'DELETE') return send(res, 200, { presets: deletePreset(pm[1]) });

    // ---- voice samples (made by the renderer, which has the voice model) ----
    if (p === '/api/voice-sample' && req.method === 'POST') {
      const b = await body(req);
      const voice = String(b.voice || ''), speed = Math.min(1.3, Math.max(0.75, Number(b.speed) || 1));
      if (!VOICES[voice]) return bad(res, 'unknown voice');
      let text = 'This is how your explainer videos will sound. Each idea appears just as it is said.';
      let pronounce = [];
      if (b.term) {
        const term = String(b.term).trim(), say = String(b.say || '').trim();
        if (!TERM.test(term)) return bad(res, 'a term can have letters, digits, spaces and - _ / \' +');
        text = `Next, we look at ${term} in a little more detail.`;
        if (say) pronounce = [[term, say.slice(0, 80)]];
      }
      const id = createHash('sha256').update(JSON.stringify({ voice, speed, text, pronounce, v: 1 })).digest('hex').slice(0, 16);
      const dir = join(config.dataDir, 'samples'); mkdirSync(dir, { recursive: true });
      const wav = join(dir, `${id}.wav`), result = join(dir, `${id}.json`);
      if (!existsSync(wav)) {
        writeAtomic(join(QUEUE, `0-sample-${id}.json`), JSON.stringify({ mode: 'sample', id, text, voice, speed, pronounce }));
        const t0 = Date.now();
        while (!existsSync(result) && Date.now() - t0 < 90000) await new Promise(r => setTimeout(r, 400));
        const r = readJsonFile(result);
        if (!r) { const st = rendererStatus(); return bad(res, st.state === 'busy' ? 'The renderer is busy making a video; the sample will play when it is free. Try again in a minute.' : 'The renderer did not answer. Is it running?', 503); }
        if (!r.ok) return bad(res, `could not make the sample: ${r.error}`, 500);
      }
      return send(res, 200, { url: `/api/samples/${id}.wav` });
    }
    const sm = p.match(/^\/api\/samples\/([a-f0-9]{16})\.wav$/);
    if (sm && req.method === 'GET') return serveFile(req, res, join(config.dataDir, 'samples', `${sm[1]}.wav`));

    // ---- material: text from a file, and form fields from material ----
    if (p === '/api/material' && req.method === 'POST') {
      const name = decodeURIComponent(String(req.headers['x-filename'] || ''));
      try { return send(res, 200, await extractMaterial(name, await raw(req, 25 << 20))); }
      catch (e) { return bad(res, `could not read ${name || 'the file'}: ${e.message}`); }
    }
    if (p === '/api/brief-from-material' && req.method === 'POST') {
      const b = await body(req, 1 << 20);
      const material = clip(String(b.material || '')).text;
      if (material.length < 80) return bad(res, 'paste or upload some material first (at least a few sentences)');
      const provider = String(b.provider || config.defaultProvider);
      if (!config.providers[provider]?.apiKey) return bad(res, `provider "${provider}" has no API key configured`);
      const messages = briefFromMaterialMessages(material, String(b.hint || '').slice(0, 500));
      const logDir = join(config.dataDir, 'assist'); mkdirSync(logDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      try {
        const r = await callJson(provider, messages, { maxTokens: 4000 });
        writeAtomic(join(logDir, `${stamp}-brief.json`), JSON.stringify({ purpose: 'brief-from-material', model: r.model, usage: r.usage, messages, response: r.content }, null, 2));
        const j = r.json || {}, out = {};
        for (const k of BRIEF_KEYS) if (j[k] !== undefined && j[k] !== null) out[k] = k === 'minutes' ? Math.min(8, Math.max(0.5, Number(j[k]) || 2)) : String(j[k]).slice(0, 6000);
        if (!out.title || !out.brief) return bad(res, 'the AI did not suggest a title and brief; try again or fill the form yourself', 502);
        return send(res, 200, { fields: out, usage: r.usage });
      } catch (e) {
        writeAtomic(join(logDir, `${stamp}-brief-error.json`), JSON.stringify({ purpose: 'brief-from-material', error: e.message, messages }, null, 2));
        return bad(res, e.message, 502);
      }
    }

    // ---- storage ----
    if (p === '/api/storage' && req.method === 'GET') return send(res, 200, usage());
    if (p === '/api/storage/clean' && req.method === 'POST') {
      const b = await body(req);
      return send(res, 200, { freed: cleanBuilds(Array.isArray(b.ids) ? b.ids.map(String) : null), usage: usage() });
    }
    if (p === '/api/storage/clear-cache' && req.method === 'POST') {
      try { return send(res, 200, { freed: clearCache(rendererStatus().state === 'busy'), usage: usage() }); } catch (e) { return bad(res, e.message, 409); }
    }
    if (p === '/api/storage/backup' && req.method === 'GET') return streamBackup(res, { videos: url.searchParams.get('videos') !== '0' });

    if (p === '/api/jobs' && req.method === 'GET') return send(res, 200, { jobs: listJobs().map(j => view(j)), renderer: rendererStatus() });

    if (p === '/api/jobs' && req.method === 'POST') {
      const b = await body(req);
      let brief; try { brief = cleanBrief(b); } catch (e) { return bad(res, e.message); }
      if (!brief.brief) return bad(res, 'describe what the video should explain');
      if (!config.providers[brief.provider]?.apiKey) return bad(res, `provider "${brief.provider}" has no API key configured`);
      const job = createJob(brief, 'ai');
      job.look = lookForJob(join(jobDir(job.id), 'spec'), { format: brief.format, useBrand: brief.useBrand });
      save(job);
      event(job, `Created (${config.providers[brief.provider].label}, ${brief.format}${job.look.brand ? ', brand kit' : ''}${brief.material ? `, ${brief.material.length.toLocaleString()} characters of material` : ''})`);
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
      enqueue(() => runJob(job, { kind: 'saved' }));
      return send(res, 201, view(job, true));
    }

    const m = p.match(/^\/api\/jobs\/([0-9a-f-]+)(\/[a-z-]+)?$/);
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
        if (!spec || typeof spec !== 'object') return bad(res, 'the YAML is empty');
        enqueue(startRebuild(job, spec, b.compute_py));
        return send(res, 200, view(job, true));
      }

      if (action === '/approve' && req.method === 'POST') {
        if (job.status !== 'review') return bad(res, 'this video is not waiting for approval', 409);
        job.status = 'queued'; event(job, 'Storyboard approved');
        enqueue(() => approveJob(job));
        return send(res, 200, view(job, true));
      }

      if (action === '/revise' && req.method === 'POST') {
        if (ACTIVE.has(job.status)) return bad(res, 'the job is still running', 409);
        const b = await body(req);
        const instruction = String(b.instruction || '').trim().slice(0, 3000);
        if (instruction.length < 3) return bad(res, 'say what should change');
        if (!config.providers[job.provider]?.apiKey) {
          const alt = availableProviders()[0];
          if (!alt) return bad(res, 'no AI provider has an API key configured');
          job.provider = alt.id;
        }
        try { enqueue(startRevision(job, instruction)); } catch (e) { return bad(res, e.message); }
        return send(res, 200, view(job, true));
      }

      if (action === '/narration' && req.method === 'POST') {
        if (ACTIVE.has(job.status)) return bad(res, 'the job is still running', 409);
        const b = await body(req);
        try { enqueue(startNarrationEdit(job, Array.isArray(b.beats) ? b.beats : [])); } catch (e) { return bad(res, e.message); }
        return send(res, 200, view(job, true));
      }

      if (action === '/vertical' && req.method === 'POST') {
        if (job.look?.format === 'vertical') return bad(res, 'this video is already vertical');
        if (!config.providers[job.provider]?.apiKey && !availableProviders().length) return bad(res, 'no AI provider has an API key configured');
        let made; try { made = startVerticalVersion(job); } catch (e) { return bad(res, e.message); }
        if (!config.providers[made.job.provider]?.apiKey) { made.job.provider = availableProviders()[0].id; save(made.job); }
        enqueue(made.run);
        return send(res, 201, view(made.job, true));
      }

      if (action === '/storyboard' && req.method === 'GET') {
        const sbPath = job.storyboard && resolve(config.dataDir, job.storyboard);
        if (!sbPath || !sbPath.startsWith(jobDir(job.id) + '/') || !existsSync(sbPath)) return bad(res, 'no storyboard yet', 404);
        const sb = JSON.parse(readFileSync(sbPath, 'utf8'));
        const buildRel = (r) => `/api/jobs/${job.id}/file?p=${encodeURIComponent('build/' + r)}`;
        return send(res, 200, { ...sb, beats: sb.beats.map(b => ({ ...b, frameUrl: buildRel(b.frame) })) });
      }

      if (action === '/publish' && req.method === 'GET') {
        if (job.status !== 'done') return bad(res, 'not finished', 409);
        return send(res, 200, publishText(job));
      }

      if (action === '/export' && req.method === 'GET') {
        if (job.status !== 'done' || !outputPath(job, 'mp4')) return bad(res, 'not finished', 409);
        return streamExportZip(job, res);
      }

      if (action === '/file' && req.method === 'GET') {
        const rel = url.searchParams.get('p') || '';
        const dir = jobDir(job.id), full = resolve(dir, rel);
        if (!full.startsWith(dir + '/')) return bad(res, 'bad path', 400);
        return serveFile(req, res, full);
      }

      if (action === '/output' && req.method === 'GET') {          // files the renderer reported, relative to the data dir
        const which = url.searchParams.get('w');
        const full = outputPath(job, which);
        if (!full) return bad(res, 'not available', 404);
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
