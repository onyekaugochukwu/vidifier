// Stage 1: validate a spec against the JSON Schema, then run semantic checks the schema can't express.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { applyLook, lookProblems } from './look.mjs';
import Ajv from 'ajv';
import YAML from 'yaml';
import { ROOT, PipelineError, splitWords, normWord } from './util.mjs';
import { loadScreen, resolveRef, refOf, OVERLAY_TYPES } from './screens.mjs';

const GENERIC_FAMILIES = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif',
  'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong', 'inherit', 'initial', 'unset'];
const NODE_TYPES = new Set(['param-node', 'op-node', 'data-node', 'loss-node']);
const GLOWABLE = new Set(['param-node', 'op-node', 'loss-node']);

export function loadTheme(ref) {
  const [name, ver] = ref.split('@');
  const dirs = [process.env.EXPLAINER_THEME_DIR, join(ROOT, 'themes')].filter(Boolean);
  const p = dirs.map(d => join(d, `${name}.json`)).find(existsSync) || join(ROOT, 'themes', `${name}.json`);
  if (!existsSync(p)) throw new PipelineError('validate', `theme "${name}" not found in themes/`);
  const theme = JSON.parse(readFileSync(p, 'utf8'));
  if (theme.version !== ver) throw new PipelineError('validate', `theme ${name} is version ${theme.version}, spec asks for @${ver}`);
  return theme;
}

export function validateSpec(specPath) {
  const raw = readFileSync(specPath, 'utf8');
  const spec = YAML.parse(raw);
  const schema = JSON.parse(readFileSync(join(ROOT, 'schema', 'video.schema.json'), 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false, useDefaults: true });
  const ok = ajv.validate(schema, spec);
  if (!ok) {
    const msgs = ajv.errors
      .filter(e => e.keyword !== 'if')
      .map(e => `${e.instancePath || '(root)'} ${e.message}${e.params?.additionalProperty ? ` ("${e.params.additionalProperty}")` : ''}${e.params?.allowedValues ? ` (allowed: ${e.params.allowedValues.join(', ')})` : ''}`);
    throw new PipelineError('validate', [...new Set(msgs)]);
  }

  const problems = [];
  const baseTheme = loadTheme(spec.theme);
  problems.push(...lookProblems(spec, dirname(specPath)));
  const theme = applyLook(baseTheme, spec);

  // Font family names must never collide with CSS generic keywords (the renderer substitutes them).
  for (const [role, f] of Object.entries(theme.fonts)) {
    if (GENERIC_FAMILIES.includes(f.family.toLowerCase()))
      problems.push(`theme font "${role}" uses family name "${f.family}", which is a CSS generic keyword; renderers may substitute it`);
  }

  for (const scene of spec.scenes) {
    const where = `scene "${scene.id}"`;
    const byId = new Map();
    for (const c of scene.components) {
      if (byId.has(c.id)) problems.push(`${where}: duplicate component id "${c.id}"`);
      byId.set(c.id, c);
    }
    for (const c of scene.components) {
      if (c.type === 'edge') {
        for (const end of ['from', 'to']) {
          const t = byId.get(c[end]);
          if (!t) problems.push(`${where}: edge "${c.id}" ${end} "${c[end]}" does not exist`);
          else if (!NODE_TYPES.has(t.type)) problems.push(`${where}: edge "${c.id}" ${end} "${c[end]}" is a ${t.type}, not a node`);
        }
      }
      for (const o of c.allowOverlap || []) if (!byId.has(o)) problems.push(`${where}: "${c.id}" allowOverlap references unknown "${o}"`);
    }

    // screenshots: the file, and every part of it something points at
    const screens = new Map();
    for (const c of scene.components) if (c.type === 'screen') {
      try { screens.set(c.id, loadScreen(dirname(specPath), c)); }
      catch (e) { problems.push(`${where}: screen "${c.id}": ${e.message}`); }
    }
    const screenRef = (owner, screenId, ref, required) => {
      const s = byId.get(screenId);
      if (!s) { problems.push(`${where}: "${owner}" refers to screen "${screenId}", which does not exist in this scene`); return; }
      if (s.type !== 'screen') { problems.push(`${where}: "${owner}" refers to "${screenId}", which is a ${s.type}, not a screen`); return; }
      const info = screens.get(screenId);
      if (!info) return;
      const hasRef = ref.region !== undefined || ref.text !== undefined || ref.box !== undefined;
      if (!hasRef) { if (required) problems.push(`${where}: "${owner}" needs region, text or box to say which part of screen "${screenId}"`); return; }
      const r = resolveRef(info, ref);
      if (r.problem) problems.push(`${where}: "${owner}": ${r.problem}`);
    };
    for (const c of scene.components) {
      if (OVERLAY_TYPES.has(c.type)) screenRef(c.id, c.screen, refOf(c), c.type !== 'cursor');
      if (c.type === 'keys' && c.screen !== undefined) screenRef(c.id, c.screen, {}, false);
      if (c.type === 'keys' && c.screen === undefined && (c.x === undefined || c.y === undefined)) problems.push(`${where}: keys "${c.id}" needs a screen, or x and y`);
    }

    const graphNodes = scene.components.filter(c => NODE_TYPES.has(c.type));
    const placed = graphNodes.filter(c => c.x !== undefined && c.y !== undefined).length;
    if (placed && placed !== graphNodes.length)
      problems.push(`${where}: ${placed} of ${graphNodes.length} nodes have x/y; give all nodes positions or none (none = automatic layout)`);
    for (const c of graphNodes) if ((c.x === undefined) !== (c.y === undefined)) problems.push(`${where}: node "${c.id}" has only one of x/y`);

    const shown = new Map(), hidden = new Set();
    scene.beats.forEach((beat, bi) => {
      const words = splitWords(beat.say);
      // check actions in the order they are spoken, not the order they are listed
      const spokenAt = (a) => {
        if (a.at === 'start') return -1;
        if (a.at === 'end') return words.length + 1;
        const w = normWord(a.at), occ = a.occurrence || 1;
        let seen = 0;
        for (let i = 0; i < words.length; i++) if (words[i] === w && ++seen === occ) return i + Math.min(Math.max(a.offset || 0, -0.4), 0.4);
        return words.length;
      };
      const ordered = (beat.do || []).map((a, i) => ({ a, i, p: spokenAt(a) })).sort((x, y) => x.p - y.p || x.i - y.i).map(x => x.a);
      for (const a of ordered) {
        if (a.at !== 'start' && a.at !== 'end') {
          const w = normWord(a.at);
          const count = words.filter(x => x === w).length;
          const occ = a.occurrence || 1;
          if (count < occ) problems.push(`${where} beat ${bi + 1}: anchor "${a.at}" (occurrence ${occ}) not found in narration; it appears ${count} time(s)`);
        }
        if (a.zoom) {
          if (a.zoom.all) { const s = byId.get(a.zoom.screen); if (!s || s.type !== 'screen') problems.push(`${where} beat ${bi + 1}: zoom screen "${a.zoom.screen}" is not a screen in this scene`); }
          else screenRef(`zoom in beat ${bi + 1}`, a.zoom.screen, refOf(a.zoom), true);
          if (!shown.has(a.zoom.screen)) problems.push(`${where} beat ${bi + 1}: zoom on "${a.zoom.screen}" before it is shown`);
        }
        if (a.move) {
          const cur = byId.get(a.move.cursor);
          if (!cur || cur.type !== 'cursor') problems.push(`${where} beat ${bi + 1}: move needs a cursor component; "${a.move.cursor}" is ${cur ? `a ${cur.type}` : 'not in this scene'}`);
          else {
            screenRef(`move in beat ${bi + 1}`, cur.screen, refOf(a.move), true);
            if (!shown.has(cur.id)) problems.push(`${where} beat ${bi + 1}: cursor "${cur.id}" moves before it is shown; show it in an earlier action`);
          }
        }
        for (const target of a.hide || []) {
          if (!shown.has(target)) problems.push(`${where} beat ${bi + 1}: "${target}" is hidden before it is shown`);
          if (hidden.has(target)) problems.push(`${where}: "${target}" is hidden twice`);
          hidden.add(target);
        }
        for (const target of a.show || []) {
          const [id, part] = target.split('.');
          const c = byId.get(id);
          if (!c) { problems.push(`${where} beat ${bi + 1}: show target "${target}" does not exist`); continue; }
          if (part === 'glow' && !GLOWABLE.has(c.type)) problems.push(`${where}: "${target}": ${c.type} has no glow`);
          if (part === 'value' && c.type !== 'grad-slot') problems.push(`${where}: "${target}": only grad-slot has a separate .value`);
          if (part === 'deriv' && !(c.type === 'op-node' && c.deriv)) problems.push(`${where}: "${target}": component has no deriv`);
          if (part === 'label' && !(c.type === 'edge' && c.label)) problems.push(`${where}: "${target}": component has no label`);
          if (shown.has(target)) problems.push(`${where}: "${target}" is shown twice (beats ${shown.get(target)} and ${bi + 1})`);
          shown.set(target, bi + 1);
          // things on a screenshot appear with it or after it
          const host = (OVERLAY_TYPES.has(c.type) || (c.type === 'keys' && c.screen)) ? c.screen : null;
          if (host && byId.get(host)?.type === 'screen' && !shown.has(host)) problems.push(`${where} beat ${bi + 1}: "${target}" is shown before its screen "${host}"; show the screen first (an earlier action or earlier in the same list)`);
        }
      }
    });
    for (const c of scene.components) {
      if (!shown.has(c.id)) problems.push(`${where}: component "${c.id}" is never shown`);
      if (c.type === 'grad-slot' && c.value !== undefined && !shown.has(`${c.id}.value`)) problems.push(`${where}: "${c.id}.value" is never shown`);
      if (c.type === 'edge' && c.label && !shown.has(`${c.id}.label`)) problems.push(`${where}: "${c.id}.label" is never shown`);
      if (c.type === 'op-node' && c.deriv && !shown.has(`${c.id}.deriv`)) problems.push(`${where}: "${c.id}.deriv" is never shown`);
    }
  }
  if (problems.length) throw new PipelineError('validate', problems);
  return { spec, theme, raw };
}
