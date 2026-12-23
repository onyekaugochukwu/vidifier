// Screenshots of software (Excel, Word, MS Project, Primavera, Tableau, Power BI, any app with a UI).
// A `screen` shows one screenshot in a window frame. Other components point at parts of it:
//   region: "name"         a named box from the screenshot's regions file (marked in the app) or inline `regions`
//   text: "PivotTable"     the box around that visible text (read off the screenshot by OCR, saved in the regions file)
//   box: [x, y, w, h]      a box in screenshot pixels
// Everything here is plain arithmetic on the image size and the regions file, so it is deterministic and
// the app can run the same checks before anything is rendered.
//
// Regions file: next to the image, "<image>.regions.json":
//   { "width": 1920, "height": 1080,
//     "regions": { "insert-tab": [x, y, w, h], ... },
//     "words": [ { "text": "PivotTable", "box": [x, y, w, h], "line": 3 }, ... ] }
import { readFileSync, existsSync } from 'node:fs';
import { join, normalize, isAbsolute } from 'node:path';

export const SCREEN_IMAGE = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.(png|jpe?g|webp)$/i;
export const OVERLAY_TYPES = new Set(['callout', 'cursor', 'typed']);
const MAX_SIDE = 8000;

/** Width and height from a PNG, JPEG or WebP header. */
export function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      // SOF0–SOF15, except DHT (c4), JPG (c8) and DAC (cc)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
    return null;
  }
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
  }
  return null;
}

/** The screenshot's size, regions and words. Throws a plain message when the file can't be used. */
export function loadScreen(specDir, c) {
  if (!SCREEN_IMAGE.test(c.image) || isAbsolute(c.image) || normalize(c.image).startsWith('..'))
    throw new Error(`image "${c.image}" must be a .png, .jpg or .webp file in the spec folder (letters, digits, - and _ only)`);
  const path = join(specDir, c.image);
  if (!existsSync(path)) throw new Error(`image "${c.image}" was not found next to the spec`);
  const size = imageSize(readFileSync(path));
  if (!size || !size.width || !size.height) throw new Error(`image "${c.image}" is not a readable PNG, JPEG or WebP file`);
  if (size.width > MAX_SIDE || size.height > MAX_SIDE) throw new Error(`image "${c.image}" is ${size.width}×${size.height}; at most ${MAX_SIDE} pixels a side`);
  let side = { regions: {}, words: [] };
  const sidePath = `${path}.regions.json`;
  if (existsSync(sidePath)) {
    try { side = JSON.parse(readFileSync(sidePath, 'utf8')); }
    catch (e) { throw new Error(`"${c.image}.regions.json" is not valid JSON: ${e.message}`); }
  }
  return {
    image: c.image, path, width: size.width, height: size.height,
    regions: { ...(side.regions || {}), ...(c.regions || {}) },
    words: Array.isArray(side.words) ? side.words.filter(w => w && typeof w.text === 'string' && Array.isArray(w.box)) : [],
  };
}

const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}%$#@&+=<>/.-]+/gu, ' ').replace(/\s+/g, ' ').trim();
const union = (boxes) => {
  const x1 = Math.min(...boxes.map(b => b[0])), y1 = Math.min(...boxes.map(b => b[1]));
  const x2 = Math.max(...boxes.map(b => b[0] + b[2])), y2 = Math.max(...boxes.map(b => b[1] + b[3]));
  return [x1, y1, x2 - x1, y2 - y1];
};

/** Every place a phrase appears: consecutive words on one line, or text inside one word ("Pivot" in "PivotTable"). */
export function findText(info, phrase) {
  const want = norm(phrase).split(' ').filter(Boolean);
  if (!want.length) return [];
  const words = info.words.map((w, i) => ({ ...w, i, n: norm(w.text) }));
  const hits = [];
  for (let i = 0; i < words.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      const w = words[i + j];
      if (!w || w.line !== words[i].line || w.n !== want[j]) { ok = false; break; }
    }
    if (ok) hits.push(union(words.slice(i, i + want.length).map(w => w.box)));
  }
  if (!hits.length && want.length === 1) for (const w of words) if (w.n.includes(want[0]) && w.n !== want[0]) hits.push(w.box);
  // reading order: top to bottom, then left to right
  return hits.sort((a, b) => (Math.abs(a[1] - b[1]) > 8 ? a[1] - b[1] : a[0] - b[0]));
}

/** Text on the screenshot that looks like what was asked for, for "did you mean" hints. */
export function closestTexts(info, phrase, n = 4) {
  const target = norm(phrase);
  const lines = new Map();
  for (const w of info.words) lines.set(w.line, [...(lines.get(w.line) || []), w.text]);
  const candidates = new Set([...info.words.map(w => w.text), ...[...lines.values()].map(ws => ws.join(' '))].filter(t => t.length > 1));
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  return [...candidates].map(t => ({ t, d: dist(norm(t), target) / Math.max(target.length, 1) })).filter(x => x.d < 0.5).sort((a, b) => a.d - b.d).slice(0, n).map(x => x.t);
}

/** A part of a screenshot, from region / text / box. Returns {box} or {problem}. */
export function resolveRef(info, ref) {
  const fits = (b) => b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0 && b[0] >= 0 && b[1] >= 0 && b[0] + b[2] <= info.width + 1 && b[1] + b[3] <= info.height + 1;
  if (ref.box) {
    if (!fits(ref.box)) return { problem: `box [${ref.box.join(', ')}] is not inside the ${info.width}×${info.height} screenshot "${info.image}"` };
    return { box: ref.box };
  }
  if (ref.region) {
    const b = info.regions[ref.region];
    if (!b) {
      const names = Object.keys(info.regions);
      return { problem: `screenshot "${info.image}" has no region "${ref.region}"${names.length ? ` (it has: ${names.slice(0, 20).join(', ')})` : ' (it has no named regions; use text: or box: instead)'}` };
    }
    if (!fits(b)) return { problem: `region "${ref.region}" of "${info.image}" is not inside the screenshot` };
    return { box: b };
  }
  if (ref.text !== undefined) {
    const hits = findText(info, ref.text), occ = ref.occurrence || 1;
    if (hits.length >= occ) return { box: hits[occ - 1] };
    if (!info.words.length) return { problem: `no text has been read from "${info.image}", so text: "${ref.text}" can't be found; use a named region or box: instead` };
    const near = closestTexts(info, ref.text);
    return { problem: `text "${ref.text}"${occ > 1 ? ` (occurrence ${occ})` : ''} is not on "${info.image}"${hits.length ? ` (it appears ${hits.length} time(s))` : ''}${near.length ? `; text there that looks similar: ${near.map(t => `"${t}"`).join(', ')}` : ''}` };
  }
  return { problem: 'needs region, text or box to say which part of the screenshot' };
}

/** Where a screen sits on the canvas, from its layout (or x/y/width/height) and the image's shape. */
export function screenPlacement(c, info, theme, captions = false) {
  const V = !!theme.vertical;
  const bar = c.frame === 'plain' ? 0 : (V ? 26 : 34);
  const bottom = V ? 810 : (captions ? 880 : 1010);
  const top = V ? 170 : 150;
  const boxes = V
    ? { full: { x: 40, y: top, w: 640, h: bottom - top } }
    : { full: { x: 80, y: top, w: 1760, h: bottom - top }, left: { x: 80, y: top, w: 1180, h: bottom - top }, right: { x: 660, y: top, w: 1180, h: bottom - top } };
  const area = { ...(boxes[c.layout || 'full'] || boxes.full) };
  if (c.x !== undefined) area.x = c.x;
  if (c.y !== undefined) area.y = c.y;
  if (c.width !== undefined) area.w = c.width;
  if (c.height !== undefined) area.h = c.height;
  // the picture keeps its shape: as big as fits under the title bar, centred across the area
  const k = Math.min(area.w / info.width, (area.h - bar) / info.height);
  const w = Math.floor(info.width * k), h = Math.floor(info.height * k);
  const x = Math.round(area.x + (area.w - w) / 2), y = area.y;
  return { frame: { x, y, w, h: h + bar }, view: { x, y: y + bar, w, h }, bar, k };
}

/** A box in screenshot pixels → the same box in view (layer) coordinates. */
export const toView = (place, b) => ({ x: b[0] * place.k, y: b[1] * place.k, w: b[2] * place.k, h: b[3] * place.k });

/** Zoom so the box fills about 60% of the view, keeping the picture covering the whole view. */
export function zoomFor(place, box, scale) {
  const r = toView(place, box), V = place.view;
  const fitScale = Math.min(V.w / (r.w / 0.6), V.h / (r.h / 0.6));
  const z = Math.max(1, Math.min(4, scale ?? fitScale));
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const tx = Math.min(0, Math.max(V.w - z * V.w, V.w / 2 - z * cx));
  const ty = Math.min(0, Math.max(V.h - z * V.h, V.h / 2 - z * cy));
  return { scale: +z.toFixed(4), x: +tx.toFixed(2), y: +ty.toFixed(2) };
}

/** Which screen each overlay component belongs to and the part of it it points at (problems as strings). */
export const refOf = (o) => ({ region: o.region, text: o.text, occurrence: o.occurrence, box: o.box });
