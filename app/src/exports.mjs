// The "ready to publish" pack: video, captions, thumbnail, chapters and a description, from the
// files the renderer made. No AI: the description is the job's title and summary plus the chapters.
import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { config } from './config.mjs';
import { jobDir } from './jobs.mjs';
import { ZipWriter } from './zip.mjs';

const ts = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };

/** Absolute path of a renderer output for this job, or null. */
export function outputPath(job, which) {
  const rel = job.outputs?.[which];
  if (!rel) return null;
  const full = resolve(config.dataDir, rel);
  return full.startsWith(jobDir(job.id) + '/') && existsSync(full) ? full : null;
}

export function chapters(job) {
  const p = outputPath(job, 'chapters');
  return p ? JSON.parse(readFileSync(p, 'utf8')) : [];
}

export function publishText(job) {
  const ch = chapters(job);
  const chapterText = ch.map(c => `${ts(c.start)} ${c.title}`).join('\n');
  // YouTube shows chapters only with 3+ entries starting at 0:00, each at least 10 s long
  const ytChapters = ch.length >= 3 && ch.every((c, i) => i === 0 || c.start - ch[i - 1].start >= 10);
  const description = [job.summary || job.brief?.brief?.split('\n')[0] || '', ytChapters ? `\nChapters\n${chapterText}` : ''].join('\n').trim();
  return { title: job.title, description, chapters: chapterText, chaptersUsable: ytChapters };
}

const safeName = (s) => String(s || 'video').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'video';

export async function streamExportZip(job, res) {
  const name = safeName(job.title);
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}.zip"`, 'Cache-Control': 'no-store' });
  const z = new ZipWriter(res);
  const files = [['mp4', `${name}.mp4`], ['captionsSrt', `${name}.srt`], ['captionsVtt', `${name}.vtt`], ['thumbnail', 'thumbnail.jpg'], ['contactSheet', 'key-frames.jpg']];
  for (const [w, n] of files) { const p = outputPath(job, w); if (p) await z.addFile(`${name}/${n}`, p); }
  const t = publishText(job);
  await z.addBuffer(`${name}/title.txt`, t.title + '\n');
  await z.addBuffer(`${name}/description.txt`, t.description + '\n');
  if (t.chapters) await z.addBuffer(`${name}/chapters.txt`, t.chapters + '\n');
  const spec = join(jobDir(job.id), 'spec', 'video.yaml');
  if (existsSync(spec)) await z.addFile(`${name}/spec/video.yaml`, spec);
  const py = join(jobDir(job.id), 'spec', 'compute.py');
  if (existsSync(py)) await z.addFile(`${name}/spec/compute.py`, py);
  await z.finish();
}
