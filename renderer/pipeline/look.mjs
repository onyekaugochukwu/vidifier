// Per-video look: format (landscape / vertical), brand colours and narration voice, applied on top of
// the theme. A spec without format/brand/voice gets the theme exactly as it is, so older specs and
// their approved golden frames are unaffected.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Kokoro v1.0 voices that speak English (American "a…", British "b…"). Others need a different lang code.
export const VOICES = {
  af_heart: 'Heart (US, female)', af_bella: 'Bella (US, female)', af_nicole: 'Nicole (US, female, soft)', af_sarah: 'Sarah (US, female)',
  af_nova: 'Nova (US, female)', af_sky: 'Sky (US, female)', af_alloy: 'Alloy (US, female)', af_aoede: 'Aoede (US, female)',
  af_jessica: 'Jessica (US, female)', af_kore: 'Kore (US, female)', af_river: 'River (US, female)',
  am_michael: 'Michael (US, male)', am_adam: 'Adam (US, male)', am_echo: 'Echo (US, male)', am_eric: 'Eric (US, male)',
  am_fenrir: 'Fenrir (US, male)', am_liam: 'Liam (US, male)', am_onyx: 'Onyx (US, male, deep)', am_puck: 'Puck (US, male)',
  bf_emma: 'Emma (UK, female)', bf_isabella: 'Isabella (UK, female)', bf_alice: 'Alice (UK, female)', bf_lily: 'Lily (UK, female)',
  bm_george: 'George (UK, male)', bm_lewis: 'Lewis (UK, male)', bm_daniel: 'Daniel (UK, male)', bm_fable: 'Fable (UK, male)',
};
export const langForVoice = (v) => (v.startsWith('b') ? 'en-gb' : 'en-us');

// Vertical is laid out on a 720×1280 canvas and drawn 1.5× larger (1080×1920 output), so text and nodes
// keep their landscape sizes and stay readable on a phone.
export const VERTICAL = { width: 720, height: 1280, scale: 1.5 };

const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const toHex = (rgb) => '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => toHex(hex(a).map((v, i) => v * (1 - t) + hex(b)[i] * t));
export const luminance = (h) => {
  const [r, g, b] = hex(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** Problems with the look settings that the schema can't express. */
export function lookProblems(spec, specDir) {
  const p = [];
  if (spec.voice?.name && !VOICES[spec.voice.name]) p.push(`voice "${spec.voice.name}" is not one of: ${Object.keys(VOICES).join(', ')}`);
  const b = spec.brand || {};
  if (b.logo && specDir && !existsSync(join(specDir, b.logo))) p.push(`brand logo "${b.logo}" is not next to the spec`);
  if (b.background && luminance(b.background) > 0.06) p.push(`brand background ${b.background} is too light; the palette is made for dark backgrounds (use a colour with luminance under 0.06)`);
  if (b.accent && contrast(b.accent, b.background || '#1b1b1e') < 3) p.push(`brand accent ${b.accent} has too little contrast with the background (needs 3:1)`);
  return p;
}

/** The theme this spec actually renders with. Pure function. */
export function applyLook(theme, spec) {
  const t = structuredClone(theme);
  if (spec.format === 'vertical') { t.canvas = { ...t.canvas, ...VERTICAL }; t.type = { ...t.type, title: 46, caption: 26 }; }
  t.canvas.scale = t.canvas.scale || 1;
  t.canvas.outWidth = Math.round(t.canvas.width * t.canvas.scale);
  t.canvas.outHeight = Math.round(t.canvas.height * t.canvas.scale);
  t.vertical = spec.format === 'vertical';
  const b = spec.brand || {};
  if (b.background) t.colors.bg = b.background;
  if (b.accent) {
    t.colors.accent = b.accent;
    t.colors.accentDim = mix(b.accent, t.colors.bg, 0.6);
  }
  if (spec.voice?.name) { t.speech.voice = spec.voice.name; t.speech.lang = langForVoice(spec.voice.name); }
  if (spec.voice?.speed) t.speech.speed = spec.voice.speed;
  t.brand = {
    logo: b.logo || null,
    intro: b.intro ? { seconds: 2.5, ...b.intro } : null,
    outro: b.outro ? { seconds: 2.5, ...b.outro } : null,
  };
  // extra time before the first beat / after the last one
  if (t.brand.intro) t.speech.lead += t.brand.intro.seconds;
  if (t.brand.outro) t.speech.tail += t.brand.outro.seconds;
  return t;
}

export const glowRgb = (theme) => hex(theme.colors.accent).join(',');
