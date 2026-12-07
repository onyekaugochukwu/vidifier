// Settings that apply across videos: narration voice, pronunciation dictionary, brand kit, brief presets.
// Stored as one JSON file on the data volume; the logo sits next to it.
import { mkdirSync, existsSync, rmSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { config } from './config.mjs';
import { writeAtomic, readJsonFile } from './jobs.mjs';

export const SETTINGS_DIR = join(config.dataDir, 'settings');
mkdirSync(SETTINGS_DIR, { recursive: true });
const FILE = join(SETTINGS_DIR, 'settings.json');

const { VOICES, contrast, luminance } = await import(join(config.rendererDir, 'pipeline', 'look.mjs'));
export { VOICES };

const DEFAULTS = {
  voice: { name: 'af_heart', speed: 1.0 },
  pronunciations: [],              // [{term, say}]
  brand: { accent: '', background: '', logo: null, intro: { title: '', subtitle: '' }, outro: { title: '', subtitle: '' } },
  presets: [],                     // [{id, name, values}]
};

export function getSettings() {
  const s = readJsonFile(FILE, {});
  return {
    voice: { ...DEFAULTS.voice, ...(s.voice || {}) },
    pronunciations: s.pronunciations || [],
    brand: { ...DEFAULTS.brand, ...(s.brand || {}), intro: { ...DEFAULTS.brand.intro, ...(s.brand?.intro || {}) }, outro: { ...DEFAULTS.brand.outro, ...(s.brand?.outro || {}) } },
    presets: s.presets || [],
  };
}
const saveAll = (s) => writeAtomic(FILE, JSON.stringify(s, null, 2));

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const HEX = /^#[0-9a-fA-F]{6}$/;
export const TERM = /^[A-Za-z0-9][A-Za-z0-9 _/'+-]{0,40}$/;

/** Validate and store the voice, pronunciations and brand parts. Returns problems (empty = saved). */
export function updateSettings(input) {
  const cur = getSettings(), problems = [];
  if (input.voice) {
    const name = str(input.voice.name, 30), speed = Number(input.voice.speed);
    if (!VOICES[name]) problems.push(`unknown voice "${name}"`);
    if (!(speed >= 0.75 && speed <= 1.3)) problems.push('speed must be between 0.75 and 1.3');
    cur.voice = { name, speed: Math.round(speed * 100) / 100 };
  }
  if (input.pronunciations) {
    const seen = new Set();
    cur.pronunciations = [];
    for (const p of input.pronunciations) {
      const term = str(p.term, 41), say = str(p.say, 80);
      if (!term && !say) continue;
      if (!TERM.test(term)) { problems.push(`"${term}": a term can have letters, digits, spaces and - _ / ' + (no . , ; : ! ?)`); continue; }
      if (!say) { problems.push(`"${term}": say how it should sound`); continue; }
      if (seen.has(term.toLowerCase())) { problems.push(`"${term}" is listed twice`); continue; }
      seen.add(term.toLowerCase());
      cur.pronunciations.push({ term, say });
    }
  }
  if (input.brand) {
    const b = input.brand;
    const accent = str(b.accent, 7), background = str(b.background, 7);
    if (accent && !HEX.test(accent)) problems.push('accent must be a colour like #f2b43c');
    if (background && !HEX.test(background)) problems.push('background must be a colour like #1b1b1e');
    if (background && HEX.test(background) && luminance(background) > 0.06) problems.push('the background must be dark (the palette is made for dark backgrounds)');
    if (accent && HEX.test(accent) && contrast(accent, HEX.test(background) ? background : '#1b1b1e') < 3) problems.push('the accent needs more contrast with the background');
    const card = (c) => ({ title: str(c?.title, 60), subtitle: str(c?.subtitle, 90) });
    cur.brand = { ...cur.brand, accent, background, intro: card(b.intro), outro: card(b.outro) };
  }
  if (!problems.length) saveAll(cur);
  return problems;
}

// ---- logo ----
const SIGS = [
  ['.png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['.jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['.webp', (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'],
  ['.svg', (b) => /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8', 0, 2000))],
];
export function saveLogo(buf) {
  if (buf.length > 2 << 20) throw new Error('the logo must be under 2 MB');
  const type = SIGS.find(([, test]) => test(buf));
  if (!type) throw new Error('the logo must be a PNG, JPEG, WebP or SVG image');
  if (type[0] === '.svg' && /<script|on\w+\s*=|<foreignObject/i.test(buf.toString('utf8'))) throw new Error('SVG logos may not contain scripts or event handlers');
  removeLogo(false);
  const name = `logo${type[0]}`;
  writeFileSync(join(SETTINGS_DIR, name), buf);
  const s = getSettings(); s.brand.logo = name; saveAll(s);
  return name;
}
export function removeLogo(save = true) {
  for (const f of readdirSync(SETTINGS_DIR)) if (/^logo\./.test(f)) rmSync(join(SETTINGS_DIR, f), { force: true });
  if (save) { const s = getSettings(); s.brand.logo = null; saveAll(s); }
}
export const logoPath = () => { const l = getSettings().brand.logo; return l && existsSync(join(SETTINGS_DIR, l)) ? join(SETTINGS_DIR, l) : null; };

export function hasBrand(s = getSettings()) {
  const b = s.brand;
  return !!(b.accent || b.background || b.logo || b.intro.title || b.outro.title);
}

/**
 * The look a new video gets: format, voice, pronunciations and (optionally) the brand kit,
 * as spec fields. The logo is copied into the job's spec folder.
 */
export function lookForJob(specDir, { format = 'landscape', useBrand = false } = {}) {
  const s = getSettings();
  const look = { format: format === 'vertical' ? 'vertical' : 'landscape', voice: { ...s.voice } };
  if (s.pronunciations.length) look.pronounce = Object.fromEntries(s.pronunciations.map(p => [p.term, p.say]));
  if (useBrand && hasBrand(s)) {
    const b = s.brand, brand = {};
    if (b.accent) brand.accent = b.accent;
    if (b.background) brand.background = b.background;
    const lp = logoPath();
    if (lp) { copyFileSync(lp, join(specDir, b.logo)); brand.logo = b.logo; }
    if (b.intro.title) brand.intro = { title: b.intro.title, ...(b.intro.subtitle ? { subtitle: b.intro.subtitle } : {}) };
    if (b.outro.title) brand.outro = { title: b.outro.title, ...(b.outro.subtitle ? { subtitle: b.outro.subtitle } : {}) };
    if (Object.keys(brand).length) look.brand = brand;
  }
  return look;
}

// ---- presets ----
const PRESET_FIELDS = ['audience', 'minutes', 'style', 'facts', 'captions', 'format', 'provider', 'useBrand', 'review'];
export function savePreset(name, values) {
  name = str(name, 60);
  if (!name) throw new Error('give the preset a name');
  const s = getSettings();
  const clean = Object.fromEntries(PRESET_FIELDS.filter(k => k in values).map(k => [k, typeof values[k] === 'string' ? values[k].slice(0, 4000) : values[k]]));
  const existing = s.presets.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (existing) existing.values = clean;
  else s.presets.push({ id: randomBytes(4).toString('hex'), name, values: clean });
  if (s.presets.length > 50) throw new Error('at most 50 presets');
  saveAll(s);
  return s.presets;
}
export function deletePreset(id) {
  const s = getSettings(); s.presets = s.presets.filter(p => p.id !== id); saveAll(s); return s.presets;
}
