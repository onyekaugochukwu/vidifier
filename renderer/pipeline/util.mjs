// Shared helpers: hashing, cached stages, errors, logging.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export class PipelineError extends Error {
  constructor(stage, problems) {
    const list = Array.isArray(problems) ? problems : [problems];
    super(`[${stage}] ${list.length} problem(s):\n  - ` + list.join('\n  - '));
    this.stage = stage; this.problems = list;
  }
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const hashJson = (obj) => sha256(JSON.stringify(obj));
export const hashFile = (p) => sha256(readFileSync(p));

export function ensureDir(p) { mkdirSync(p, { recursive: true }); return p; }

// Cached stage: if <cacheDir>/<stage>/<key>/done exists, reuse; else run fn(outDir) and mark done.
export async function cached(cacheRoot, stage, key, fn) {
  const dir = join(cacheRoot, stage, key.slice(0, 24));
  if (existsSync(join(dir, '.done'))) return { dir, hit: true };
  ensureDir(dir);
  await fn(dir);
  writeFileSync(join(dir, '.done'), new Date(0).toISOString());   // fixed content: no timestamps in outputs
  return { dir, hit: false };
}

let logSink = null;
export function setLogSink(fn) { logSink = fn; }
export function log(stage, msg) {
  process.stdout.write(`  ${stage.padEnd(9)} ${msg}\n`);
  if (logSink) logSink(stage, msg);
}

export function readJson(p) { return JSON.parse(readFileSync(p, 'utf8')); }
export function writeJson(p, obj) { ensureDir(dirname(p)); writeFileSync(p, JSON.stringify(obj, null, 2) + '\n'); }

export function listFiles(dir) {
  return readdirSync(dir).filter(f => statSync(join(dir, f)).isFile()).sort();
}

// Normalise a narration word for anchor matching: lowercase, letters/digits/apostrophes only.
export const normWord = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
export const splitWords = (text) => text.split(/\s+/).map(normWord).filter(Boolean);
