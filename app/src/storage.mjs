// Disk use, clean-up and backup of the data volume.
//   usage()        free space, and how much each video, the render cache and settings take
//   cleanBuilds()  delete the bulky build files of finished videos, keeping what the UI shows
//   clearCache()   delete the narration/data cache (it refills on the next build)
//   streamBackup() a zip of settings and every job, with or without the videos
import { readdirSync, statSync, statfsSync, rmSync, existsSync, lstatSync } from 'node:fs';
import { join, relative } from 'node:path';
import { config } from './config.mjs';
import { listJobs, jobDir, JOBS, ACTIVE, event } from './jobs.mjs';
import { ZipWriter } from './zip.mjs';

export const CACHE = join(config.dataDir, 'cache');

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name), st = lstatSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (st.isFile()) yield { path: p, size: st.size };
  }
}
const sizeOf = (dir) => { let n = 0; for (const f of walk(dir)) n += f.size; return n; };

// Build files kept by a clean-up: everything the job page and the export pack use.
const KEEP = [/^out\/[^/]+\.mp4$/, /^verify\/contact-sheet\.jpg$/, /^verify\/verify-report\.json$/, /^exports\//, /^storyboard\//];
const keep = (rel) => KEEP.some(r => r.test(rel));

export function usage() {
  const fs = statfsSync(config.dataDir);
  const jobs = listJobs().map(j => {
    const total = sizeOf(jobDir(j.id)), build = join(jobDir(j.id), 'build');
    let removable = 0;
    for (const f of walk(build)) if (!keep(relative(build, f.path))) removable += f.size;
    return { id: j.id, title: j.title, status: j.status, createdAt: j.createdAt, total, removable: j.status === 'done' ? removable : 0 };
  });
  return {
    disk: { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize },
    jobsTotal: jobs.reduce((a, j) => a + j.total, 0),
    removable: jobs.reduce((a, j) => a + j.removable, 0),
    cache: sizeOf(CACHE),
    settings: sizeOf(join(config.dataDir, 'settings')),
    jobs,
  };
}

/** Delete working files of finished videos (ids, or all finished ones). Returns bytes freed. */
export function cleanBuilds(ids = null) {
  let freed = 0;
  for (const j of listJobs()) {
    if (j.status !== 'done' || (ids && !ids.includes(j.id))) continue;
    const build = join(jobDir(j.id), 'build');
    for (const f of walk(build)) {
      if (keep(relative(build, f.path))) continue;
      rmSync(f.path, { force: true }); freed += f.size;
    }
    pruneEmpty(build);
    event(j, 'Working files cleaned up (video, captions, storyboard and thumbnails kept)');
  }
  return freed;
}
function pruneEmpty(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) pruneEmpty(p); }
  if (dir.includes('/build') && !readdirSync(dir).length) rmSync(dir, { recursive: true, force: true });
}

export function clearCache(rendererBusy) {
  if (rendererBusy) throw new Error('the renderer is busy; try again when it is idle');
  if (listJobs().some(j => ACTIVE.has(j.status))) throw new Error('a video is being made; try again when it has finished');
  const n = sizeOf(CACHE);
  rmSync(CACHE, { recursive: true, force: true });
  return n;
}

/** Settings + every job folder. Without videos, the .mp4 files are left out; build working files never go in. */
export async function streamBackup(res, { videos = true } = {}) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="vidifier-backup-${stamp}.zip"`, 'Cache-Control': 'no-store' });
  const z = new ZipWriter(res);
  for (const f of walk(join(config.dataDir, 'settings'))) await z.addFile(relative(config.dataDir, f.path), f.path);
  for (const id of readdirSync(JOBS)) {
    const dir = join(JOBS, id), build = join(dir, 'build');
    for (const f of walk(dir)) {
      if (f.path.startsWith(build + '/')) {
        const rel = relative(build, f.path);
        if (!keep(rel) || (!videos && rel.endsWith('.mp4'))) continue;
      }
      if (f.path.endsWith('.tmp')) continue;
      await z.addFile(relative(config.dataDir, f.path), f.path);
    }
  }
  await z.addBuffer('RESTORE.txt', [
    'vidifier backup',
    '',
    'People, their passwords and the AI keys are not in a backup. After a restore on a new server,',
    'sign in with APP_USER and APP_PASSWORD from .env, then add people and AI keys again.',
    '',
    'To restore on a new server (with vidifier set up and stopped):',
    '  docker compose down',
    '  docker run --rm -v vidifier_vidifier-data:/d -v "$PWD":/b python:3.13-alpine sh -c "python -m zipfile -e /b/<this file>.zip /d && chown -R 1000:1000 /d"',
    '  docker compose up -d',
    '',
  ].join('\n'));
  await z.finish();
}

