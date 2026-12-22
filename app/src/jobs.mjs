// Job store on the shared volume. One folder per job:
//   jobs/<id>/job.json        state (written atomically)
//   jobs/<id>/draft.json      latest AI/manual draft {title, summary, spec, compute_py}
//   jobs/<id>/spec/           video.yaml (+ compute.py, logo) handed to the renderer; history/ keeps each version
//   jobs/<id>/llm/            every AI request and response, numbered
//   jobs/<id>/results/        renderer results;  renderer.log  renderer stage log
import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { config } from './config.mjs';

export const JOBS = join(config.dataDir, 'jobs');
export const QUEUE = join(config.dataDir, 'queue');
mkdirSync(JOBS, { recursive: true }); mkdirSync(QUEUE, { recursive: true });

export const ACTIVE = new Set(['queued', 'writing', 'revising', 'checking', 'repairing', 'preflight', 'rendering']);
const cache = new Map();

export const jobDir = (id) => join(JOBS, id);
const validId = (id) => /^[0-9]{8}-[0-9]{6}-[a-f0-9]{4}$/.test(id);

export function writeAtomic(path, text) { writeFileSync(path + '.tmp', text); renameSync(path + '.tmp', path); }
export function readJsonFile(path, fallback = null) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } }

export function createJob(brief, source = 'ai', owner = null) {
  const d = new Date();
  const id = d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + randomBytes(2).toString('hex');
  for (const sub of ['spec', 'llm', 'results']) mkdirSync(join(jobDir(id), sub), { recursive: true });
  const job = {
    id, createdAt: d.toISOString(), updatedAt: d.toISOString(), status: 'queued', source, owner,
    brief, provider: brief.provider, model: config.providers[brief.provider]?.model || null,
    title: brief.title, summary: '',
    attempts: { llmCalls: 0, specRepairs: 0, preflightRounds: 0, renders: 0, revisions: 0 },
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    ticketSeq: 0, events: [], problems: [], failedStage: null, error: null, outputs: null,
    look: null, versions: [], storyboard: null, parentId: null,
  };
  save(job);
  return job;
}

export function save(job) {
  job.updatedAt = new Date().toISOString();
  cache.set(job.id, job);
  writeAtomic(join(jobDir(job.id), 'job.json'), JSON.stringify(job, null, 2));
}

export function getJob(id) {
  if (!validId(id)) return null;
  if (cache.has(id)) return cache.get(id);
  const j = readJsonFile(join(jobDir(id), 'job.json'));
  if (j) cache.set(id, j);
  return j;
}

export function listJobs() {
  return readdirSync(JOBS).filter(validId).sort().reverse().map(getJob).filter(Boolean);
}

export function event(job, msg, kind = 'info') {
  job.events.push({ t: new Date().toISOString(), kind, msg });
  if (job.events.length > 400) job.events.splice(0, job.events.length - 400);
  save(job);
}

export function deleteJob(id) {
  if (!validId(id)) return false;
  cache.delete(id);
  rmSync(jobDir(id), { recursive: true, force: true });
  return true;
}

// After a restart nothing is running any more: say so instead of pretending.
export function recoverInterrupted() {
  for (const job of listJobs()) {
    if (ACTIVE.has(job.status)) {
      job.failedStage = job.status; job.status = 'failed';
      job.error = 'The app restarted while this job was running. Press Retry to continue from the last good step.';
      event(job, job.error, 'error');
    }
  }
}

export const draftPath = (id) => join(jobDir(id), 'draft.json');
export const hasDraft = (id) => existsSync(draftPath(id));
