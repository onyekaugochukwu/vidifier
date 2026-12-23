// Checks that run in the app before a draft is handed to the renderer: shape of the AI's answer,
// fixed normalisation, the renderer's own schema + semantic validation, and a KaTeX parse of all TeX.
import { mkdtempSync, writeFileSync, rmSync, existsSync, copyFileSync, cpSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import YAML from 'yaml';
import katex from 'katex';
import { config } from './config.mjs';
import { OUTPUT_KEYS } from './prompts.mjs';

const { validateSpec } = await import(join(config.rendererDir, 'pipeline', 'validate.mjs'));
const THEME = JSON.parse((await import('node:fs')).readFileSync(join(config.rendererDir, 'themes', 'dark-serif.json'), 'utf8'));

export const slug = (s) => String(s || 'video').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'video';

const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const usedTerms = (spec, map) => {
  const said = (spec.scenes || []).flatMap(sc => (sc.beats || []).map(b => String(b.say || ''))).join('\n');
  return Object.fromEntries(Object.entries(map || {}).filter(([t]) => new RegExp(`(^|[^A-Za-z0-9])${reEsc(t)}(?=$|[^A-Za-z0-9])`, 'i').test(said)));
};

/**
 * Fixed clean-up of a draft. With a `look` (AI drafts), settings the user chose are not left to the model:
 * video, theme, captions, format, voice, pronunciations and brand come from the job. Without one (a spec
 * written or edited by hand), the spec's own values are kept.
 */
export function normalize(draft, brief, look = null) {
  const spec = (draft && typeof draft.spec === 'object' && draft.spec && !Array.isArray(draft.spec)) ? draft.spec : {};
  const py = typeof draft?.compute_py === 'string' && draft.compute_py.trim() ? draft.compute_py : null;
  const out = { ...spec };
  if (look) {
    for (const k of ['format', 'voice', 'pronounce', 'brand']) delete out[k];
    Object.assign(out, { video: slug(brief.title || draft?.title), theme: 'dark-serif@1', captions: !!brief.captions });
    if (look.format === 'vertical') out.format = 'vertical';
    if (look.voice) out.voice = look.voice;
    const terms = usedTerms(out, look.pronounce);
    if (Object.keys(terms).length) out.pronounce = terms;
    if (look.brand) out.brand = look.brand;
  } else {
    out.video = typeof out.video === 'string' && out.video ? out.video : slug(brief.title || draft?.title);
    out.theme = out.theme || 'dark-serif@1';
    if (typeof out.captions !== 'boolean') out.captions = !!brief.captions;
  }
  if (py) out.data = { script: 'compute.py' }; else delete out.data;
  // key order: the top-level fields first, as in the examples
  const ordered = {};
  for (const k of ['video', 'theme', 'format', 'data', 'captions', 'voice', 'pronounce', 'brand', 'scenes']) if (k in out) ordered[k] = out[k];
  for (const k of Object.keys(out)) if (!(k in ordered)) ordered[k] = out[k];   // unknown keys stay, so validation reports them
  return { title: String(draft?.title || brief.title || ''), summary: String(draft?.summary || ''), spec: ordered, compute_py: py,
    changes: Array.isArray(draft?.changes) ? draft.changes.map(String).slice(0, 20) : [] };
}

/** The look settings a spec carries (used when a hand edit should become the job's look). */
export const lookOf = (spec) => ({ format: spec?.format === 'vertical' ? 'vertical' : 'landscape', voice: spec?.voice, pronounce: spec?.pronounce, brand: spec?.brand });

function texOf(spec) {
  const out = [];
  const visit = (v, path) => {
    if (typeof v === 'string') {
      if (path.endsWith('.tex') || path.endsWith('.symbol')) out.push({ path, tex: v });
      else for (const m of v.matchAll(/\$([^$]+)\$/g)) out.push({ path, tex: m[1] });
    } else if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (k !== 'say') visit(x, `${path}.${k}`);
  };
  visit(spec, 'spec');
  return out;
}

/** Returns { stage, problems[] } for the first failing check, or null when the draft passes. */
export function checkDraft(raw, normalized, { files = [], shots = null } = {}) {
  const shape = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) shape.push('the answer must be a JSON object');
  else {
    for (const k of OUTPUT_KEYS) if (!(k in raw)) shape.push(`missing top-level key "${k}"`);
    if (raw.spec && typeof raw.spec !== 'object') shape.push('"spec" must be an object');
    if (raw.compute_py !== null && raw.compute_py !== undefined && typeof raw.compute_py !== 'string') shape.push('"compute_py" must be a string or null');
  }
  if (shape.length) return { stage: 'validate', problems: shape };

  const { spec, compute_py } = normalized;
  const usesData = /\{\{[^}]+\}\}/.test(JSON.stringify(spec.scenes || []));
  if (usesData && !compute_py) return { stage: 'validate', problems: ['the spec uses {{placeholders}} but compute_py is null; add compute_py or write the text without placeholders'] };
  if (compute_py && !/sys\.argv\[1\]/.test(compute_py)) return { stage: 'validate', problems: ['compute_py must write its JSON to the path given in sys.argv[1]'] };

  const dir = mkdtempSync(join(tmpdir(), 'vidifier-check-'));
  try {
    writeFileSync(join(dir, 'video.yaml'), YAML.stringify(spec));
    if (compute_py) writeFileSync(join(dir, 'compute.py'), compute_py);
    for (const f of files) if (existsSync(f)) copyFileSync(f, join(dir, basename(f)));
    if (shots && existsSync(shots)) cpSync(shots, join(dir, 'shots'), { recursive: true });
    validateSpec(join(dir, 'video.yaml'));
  } catch (e) {
    return { stage: 'validate', problems: e.problems || [e.message] };
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const texProblems = [];
  for (const { path, tex } of texOf(spec)) {
    const t = tex.replace(/\{\{[^}]+\}\}/g, '0').replace(/\\color\{([a-zA-Z]+)\}/g, (m, tok) => THEME.colors[tok] ? `\\color{${THEME.colors[tok]}}` : m);
    try { katex.renderToString(t, { throwOnError: true, strict: 'ignore' }); }
    catch (e) { texProblems.push(`${path}: ${e.message.replace(/^KaTeX parse error: /, '')}`); }
  }
  if (texProblems.length) return { stage: 'tex', problems: texProblems };
  return null;
}
