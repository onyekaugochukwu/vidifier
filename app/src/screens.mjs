// Screenshots for software walkthroughs (Excel, Word, MS Project, Primavera, Tableau, Power BI, any app with a UI).
//
//   upload   POST /api/screens (one image) → kept in data/uploads, its text read with Tesseract
//   attach   when a video is made, its screenshots are copied into the job's spec/shots/ with a
//            "<image>.regions.json" next to each (size, named regions, words), which is all the renderer reads
//   catalog  what the AI is told about each screenshot: size, app, the user's note, named regions, visible text
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync, copyFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { config } from './config.mjs';

const { imageSize } = await import(join(config.rendererDir, 'pipeline', 'screens.mjs'));
const { readScreenText, phrases } = await import(join(config.rendererDir, 'pipeline', 'ocr.mjs'));

export const UPLOADS = join(config.dataDir, 'uploads');
mkdirSync(UPLOADS, { recursive: true });

export const MAX_SCREENS = 12;
export const MAX_UPLOAD_BYTES = 20 << 20;
const MAX_SIDE = 8000;
const KEEP_UPLOADS_MS = 3 * 86400_000;
const ID = /^[a-f0-9]{16}$/;
export const REGION_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;

const extOf = (buf) => buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 ? 'png'
  : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg'
  : buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;

const metaPath = (id) => join(UPLOADS, `${id}.json`);
export const uploadMeta = (id) => {
  if (!ID.test(String(id))) return null;
  try { return JSON.parse(readFileSync(metaPath(id), 'utf8')); } catch { return null; }
};
export const uploadFile = (id) => { const m = uploadMeta(id); return m ? join(UPLOADS, `${id}.${m.ext}`) : null; };

/** Store an uploaded screenshot and read its text. Returns what the editor needs. */
export async function saveUpload(name, buf, owner) {
  cleanUploads();
  if (!buf.length) throw new Error('the file is empty');
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error(`screenshots can be at most ${MAX_UPLOAD_BYTES >> 20} MB`);
  const ext = extOf(buf);
  if (!ext) throw new Error('use a PNG, JPEG or WebP screenshot');
  const size = imageSize(buf);
  if (!size?.width || !size?.height) throw new Error('this image could not be read');
  if (size.width > MAX_SIDE || size.height > MAX_SIDE) throw new Error(`this image is ${size.width}×${size.height}; at most ${MAX_SIDE} pixels a side`);
  if (size.width < 200 || size.height < 120) throw new Error('this image is too small to be a screenshot');
  const id = randomBytes(8).toString('hex');
  writeFileSync(join(UPLOADS, `${id}.${ext}`), buf);
  let words = [], ocr = 'ok';
  try { words = await readScreenText(buf); } catch (e) { ocr = e.message; }
  const meta = { id, name: String(name || 'screenshot').slice(0, 120), ext, width: size.width, height: size.height, words, ocr, owner, at: Date.now() };
  writeFileSync(metaPath(id), JSON.stringify(meta));
  return publicUpload(meta);
}

export const publicUpload = (m) => ({ id: m.id, name: m.name, width: m.width, height: m.height, words: m.words, phrases: phrases(m.words), ocr: m.ocr, url: `/api/screens/${m.id}.${m.ext}` });

function cleanUploads() {
  const now = Date.now();
  for (const f of readdirSync(UPLOADS)) {
    try { if (now - statSync(join(UPLOADS, f)).mtimeMs > KEEP_UPLOADS_MS) rmSync(join(UPLOADS, f), { force: true }); } catch { /* gone */ }
  }
}

const slug = (s) => String(s || 'screen').toLowerCase().normalize('NFKD').replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'screen';
const cleanBox = (b, w, h) => {
  if (!Array.isArray(b) || b.length !== 4) return null;
  let [x, y, bw, bh] = b.map(Number);
  if (![x, y, bw, bh].every(Number.isFinite)) return null;
  x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
  bw = Math.round(Math.min(bw, w - x)); bh = Math.round(Math.min(bh, h - y));
  return bw >= 4 && bh >= 4 ? [x, y, bw, bh] : null;
};

/**
 * Check the screens sent with a video: [{upload, app, note, regions: {name: [x,y,w,h]}}]. On a finished video,
 * an entry can instead keep one of its screenshots: {keep: "shots/…", app, note, regions}.
 * Returns a clean list, or throws a message for the person.
 */
export function cleanScreens(list, { specDir = null, current = [] } = {}) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > MAX_SCREENS) throw new Error(`at most ${MAX_SCREENS} screenshots per video`);
  return list.map((s, i) => {
    if (s?.keep !== undefined) {
      const had = current.find(c => c.image === s.keep);
      if (!specDir || !had) throw new Error(`screenshot ${i + 1} is not one of this video's screenshots`);
      const m = { width: had.width, height: had.height };
      return { keep: had.image, app: String(s.app || '').trim().slice(0, 60), note: String(s.note || '').trim().slice(0, 1000), regions: cleanRegions(s.regions, m, i) };
    }
    const m = uploadMeta(s?.upload);
    if (!m || !existsSync(uploadFile(m.id))) throw new Error(`screenshot ${i + 1} is no longer on the server; add it again`);
    return { upload: m.id, app: String(s.app || '').trim().slice(0, 60), note: String(s.note || '').trim().slice(0, 1000), regions: cleanRegions(s.regions, m, i),
      replaces: typeof s.replaces === 'string' && current.some(c => c.image === s.replaces) ? s.replaces : null };
  });
}

function cleanRegions(given, m, i) {
  const regions = {};
  for (const [name, box] of Object.entries(given && typeof given === 'object' ? given : {}).slice(0, 60)) {
    const n = String(name).trim();
    if (!REGION_NAME.test(n)) throw new Error(`screenshot ${i + 1}: "${n}" can't be a region name (letters, digits, spaces and - _ . only, up to 60)`);
    const b = cleanBox(box, m.width, m.height);
    if (!b) throw new Error(`screenshot ${i + 1}: region "${n}" is not a box on the image`);
    regions[n] = b;
  }
  return regions;
}

const sidecar = (specDir, image) => { try { return JSON.parse(readFileSync(join(specDir, `${image}.regions.json`), 'utf8')); } catch { return { regions: {}, words: [] }; } };

/** A finished video's screenshots, with what the editor needs (text read from them, regions). */
export function jobScreens(specDir, screens, urlFor) {
  return (screens || []).map(sc => {
    const side = sidecar(specDir, sc.image);
    const words = Array.isArray(side.words) ? side.words : [];
    return { ...sc, keep: sc.image, url: urlFor(sc.image), words, phrases: phrases(words), regions: side.regions || {}, ocr: 'ok' };
  });
}

/**
 * Change a finished video's screenshots. Files are never overwritten or deleted, so earlier versions of the
 * spec still build; new screenshots get new names. Returns {screens, changes}: the new job.screens, and
 * plain sentences saying what changed, for the AI.
 */
export function updateScreens(specDir, current, list) {
  mkdirSync(join(specDir, 'shots'), { recursive: true });
  const taken = new Set(existsSync(join(specDir, 'shots')) ? readdirSync(join(specDir, 'shots')) : []);
  const screens = list.map((s, i) => {
    if (s.keep) {
      const had = current.find(c => c.image === s.keep);
      const side = sidecar(specDir, had.image);
      writeFileSync(join(specDir, `${had.image}.regions.json`), JSON.stringify({ ...side, width: had.width, height: had.height, regions: s.regions }, null, 1));
      return { image: had.image, app: s.app, note: s.note, width: had.width, height: had.height };
    }
    const m = uploadMeta(s.upload);
    const hash = createHash('sha256').update(readFileSync(uploadFile(m.id))).digest('hex').slice(0, 6);
    let name = `${String(i + 1).padStart(2, '0')}-${slug(m.name)}-${hash}.${m.ext}`;
    for (let n = 2; taken.has(name); n++) name = `${String(i + 1).padStart(2, '0')}-${slug(m.name)}-${hash}-${n}.${m.ext}`;
    taken.add(name);
    const image = `shots/${name}`;
    copyFileSync(uploadFile(m.id), join(specDir, image));
    writeFileSync(join(specDir, `${image}.regions.json`), JSON.stringify({ width: m.width, height: m.height, regions: s.regions, words: m.words }, null, 1));
    return { image, app: s.app, note: s.note, width: m.width, height: m.height, replaces: s.replaces || null };
  });
  // what changed, in words the AI can act on
  const changes = [];
  const kept = new Set(screens.filter((_, i) => list[i].keep).map(sc => sc.image));
  screens.forEach((sc, i) => {
    if (list[i].keep) {
      const before = current.findIndex(c => c.image === sc.image);
      if (before !== i) changes.push(`${sc.image} moved from position ${before + 1} to ${i + 1}.`);
      const was = current[before];
      if (was.note !== sc.note && sc.note) changes.push(`${sc.image} has a new note: ${sc.note}`);
      if (was.app !== sc.app) changes.push(`${sc.image} is now titled "${sc.app}".`);
    } else if (sc.replaces && current.some(c => c.image === sc.replaces)) {
      changes.push(`${sc.image} replaces ${sc.replaces} (position ${i + 1}): point at what is on the new screenshot, and change every component that used ${sc.replaces} to use ${sc.image}.`);
    } else changes.push(`${sc.image} is new, at position ${i + 1}: use it where it fits the walkthrough${sc.note ? ` (${sc.note})` : ''}.`);
    delete sc.replaces;
  });
  const replaced = new Set(list.map(s => s.replaces).filter(Boolean));
  for (const c of current) if (!kept.has(c.image) && !replaced.has(c.image)) changes.push(`${c.image} was removed: take out what showed it, and keep the walkthrough making sense without it.`);
  return { screens, changes };
}

/** Copy the screens into the job's spec folder. Returns job.screens: [{image, app, note, width, height}]. */
export function attachScreens(specDir, screens) {
  if (!screens.length) return [];
  const shots = join(specDir, 'shots');
  mkdirSync(shots, { recursive: true });
  return screens.map((s, i) => {
    const m = uploadMeta(s.upload);
    const image = `shots/${String(i + 1).padStart(2, '0')}-${slug(m.name)}.${m.ext}`;
    copyFileSync(uploadFile(m.id), join(specDir, image));
    writeFileSync(join(specDir, `${image}.regions.json`), JSON.stringify({ width: m.width, height: m.height, regions: s.regions, words: m.words }, null, 1));
    return { image, app: s.app, note: s.note, width: m.width, height: m.height };
  });
}

/** Copy a job's screenshots to another job (the vertical version). */
export function copyShots(fromSpecDir, toSpecDir) {
  const from = join(fromSpecDir, 'shots');
  if (existsSync(from)) cpSync(from, join(toSpecDir, 'shots'), { recursive: true });
}

/** The screenshots as the AI sees them. Empty when the video has none. */
export function screensCatalog(specDir, screens) {
  if (!screens?.length) return '';
  const out = ['Screenshots you can use, in the order the user gave them. Point only at what is on them:'];
  screens.forEach((s, i) => {
    let side = {};
    try { side = JSON.parse(readFileSync(join(specDir, `${s.image}.regions.json`), 'utf8')); } catch { /* none */ }
    out.push(``, `${i + 1}. image: ${s.image} (${s.width}×${s.height})${s.app ? `, app: "${s.app}"` : ''}`);
    if (s.note) out.push(`   What happens on this screen (from the user): ${s.note.replace(/\s+/g, ' ')}`);
    const names = Object.entries(side.regions || {});
    out.push(names.length ? `   Named regions (region: name): ${names.map(([n, b]) => `${n} [${b.join(',')}]`).join('; ')}` : '   Named regions: none');
    const lines = phrases(Array.isArray(side.words) ? side.words : []);
    if (!lines.length) out.push('   Text read from it: none (use the named regions, or box: [x, y, w, h] in image pixels)');
    else {
      let chars = 0; const shown = [];
      for (const l of lines) { const t = `"${l.text}" @${l.box[0]},${l.box[1]}`; if (chars + t.length > 3500) break; shown.push(t); chars += t.length + 3; }
      out.push(`   Text read from it, line by line with its top-left position (text: takes one word, part of a word, or consecutive words from one line):`,
        `   ${shown.join(' | ')}${shown.length < lines.length ? ` | … (${lines.length - shown.length} more lines)` : ''}`);
    }
  });
  return out.join('\n');
}
