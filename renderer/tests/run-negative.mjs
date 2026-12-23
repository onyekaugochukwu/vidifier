// Negative tests: plant one known defect per case and assert the pipeline refuses to build,
// in the right stage, with the right message. Includes every defect found in the hand-built videos.
// Runs everything up to QA (no render), so the whole suite takes about a minute with a warm cache.
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT, PipelineError } from '../pipeline/util.mjs';
import { validateSpec } from '../pipeline/validate.mjs';
import { computeData, bind } from '../pipeline/data.mjs';
import { synthesize } from '../pipeline/tts.mjs';
import { buildTimeline } from '../pipeline/timeline.mjs';
import { compile } from '../pipeline/compile.mjs';
import { runQA } from '../pipeline/qa.mjs';
import { diffRatio, LIMITS } from '../pipeline/verify.mjs';

const EX = join(ROOT, 'examples', 'chain-rule');
const SW = join(ROOT, 'examples', 'sheet-walkthrough');
const CACHE = process.env.EXPLAINER_CACHE || join(ROOT, '.cache');
const base = readFileSync(join(EX, 'video.yaml'), 'utf8');
const sheet = readFileSync(join(SW, 'video.yaml'), 'utf8');

async function runToQA({ yaml = base, mutateHtml, themeDir, walkthrough = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'neg-'));
  if (walkthrough) cpSync(join(SW, 'shots'), join(dir, 'shots'), { recursive: true });
  else cpSync(join(EX, 'compute.py'), join(dir, 'compute.py'));
  writeFileSync(join(dir, 'video.yaml'), yaml);
  if (themeDir) process.env.EXPLAINER_THEME_DIR = themeDir; else delete process.env.EXPLAINER_THEME_DIR;
  const { spec: raw, theme } = validateSpec(join(dir, 'video.yaml'));
  const spec = bind(raw, await computeData(raw, dir, CACHE));
  const timeline = buildTimeline(spec, theme, await synthesize(spec, theme, CACHE));
  const site = join(dir, 'build', 'site');
  const { sceneWindows } = compile(spec, theme, timeline, site, dir);
  if (mutateHtml) writeFileSync(join(site, 'index.html'), mutateHtml(readFileSync(join(site, 'index.html'), 'utf8')));
  await runQA(spec, theme, timeline, site, join(dir, 'build', 'qa'), sceneWindows);
  return timeline;
}

const replaceOnce = (s, a, b) => { if (!s.includes(a)) throw new Error(`test setup: "${a}" not in spec`); return s.replace(a, b); };

// Two scenes; the last word of the first one brings in its final item.
const twoScenes = (y) => `video: two-scenes
theme: dark-serif@1
format: vertical
scenes:
  - id: one
    components:
      - { id: t1, type: title, text: First }
      - { id: a, type: text, x: 42, y: 300, text: "The first line" }
      - { id: b, type: text, x: 42, y: ${y}, text: "The last line" }
    beats:
      - { say: "Here is the first line.", do: [{ at: start, show: [t1, a] }] }
      - { say: "And here is the last.", do: [{ at: last, show: [b], offset: 0.4 }] }
  - id: two
    components: [{ id: t2, type: title, text: Second }]
    beats: [{ say: "Now the second scene.", do: [{ at: start, show: [t2] }] }]
`;

const CASES = [
  { name: 'theme font named like a CSS generic keyword (the serif→sans swap)', stage: 'validate', expect: 'generic keyword',
    setup: () => {
      const d = mkdtempSync(join(tmpdir(), 'theme-'));
      const t = JSON.parse(readFileSync(join(ROOT, 'themes', 'dark-serif.json'), 'utf8'));
      t.name = 'bad-font'; t.fonts.text.family = 'Serif';
      writeFileSync(join(d, 'bad-font.json'), JSON.stringify(t));
      return { yaml: replaceOnce(base, 'theme: dark-serif@1', 'theme: bad-font@1'), themeDir: d };
    } },
  { name: 'data placeholder with no computed value', stage: 'bind', expect: 'not found in compute output',
    setup: () => ({ yaml: replaceOnce(base, '{{loss|fixed2}}', '{{loss_total|fixed2}}') }) },
  { name: 'animation anchored to a word that is never spoken', stage: 'validate', expect: 'not found in narration',
    setup: () => ({ yaml: replaceOnce(base, '{ at: square, show: [pow, e_sub_pow] }', '{ at: squared, show: [pow, e_sub_pow] }') }) },
  { name: 'component defined but never shown', stage: 'validate', expect: 'never shown',
    setup: () => ({ yaml: replaceOnce(base, '      - { id: bt1,', '      - { id: orphan, type: text, x: 82, y: 760, text: "never referenced" }\n      - { id: bt1,') }) },
  { name: 'label collides with another component (the 11.40 / ×1 collision)', stage: 'qa', expect: 'overlaps',
    setup: () => ({ yaml: replaceOnce(base, 'x: 975, y: 655 }', 'x: 1010, y: 650 }') }) },
  { name: 'node pushed off the canvas', stage: 'qa', expect: 'safe area',
    setup: () => ({ yaml: replaceOnce(base, 'x: 1712, y: 385 }', 'x: 1880, y: 385 }') }) },
  { name: 'edge drawn through an unrelated node (the stray Genie lines)', stage: 'qa', expect: 'passes through node',
    setup: () => ({ yaml: replaceOnce(base, '{ id: e_b_add,    type: edge, from: b,    to: add,  kind: forward }',
      '{ id: e_b_add,    type: edge, from: b,    to: add,  kind: forward }\n      - { id: e_w_sub, type: edge, from: w, to: sub, kind: forward }')
      .replace('{ at: add, show: [add, e_mul_add, e_b_add] }', '{ at: add, show: [add, e_mul_add, e_b_add, e_w_sub] }') }) },
  { name: 'nodes too close for a visible arrow', stage: 'qa', expect: 'too close',
    setup: () => ({ yaml: replaceOnce(base, '{ id: pow,  type: op-node, label: "{{graph[1]}}", x: 1440,', '{ id: pow,  type: op-node, label: "{{graph[1]}}", x: 1395,') }) },
  { name: 'whole edge layer hidden by CSS (yesterday\'s invisible arrows)', stage: 'qa', expect: 'should be visible',
    setup: () => ({ mutateHtml: (h) => h.replace('</style>', '#edges{opacity:0}</style>') }) },
  { name: 'arrowheads hidden by CSS (yesterday\'s missing arrowheads)', stage: 'qa', expect: 'arrowhead is not visible',
    setup: () => ({ mutateHtml: (h) => h.replace('</style>', 'marker path{opacity:0}</style>') }) },
  { name: 'captions never become visible (the earlier videos\' missing captions)', stage: 'qa', expect: 'cap-chain-0',
    setup: () => ({ yaml: replaceOnce(base, 'captions: false', 'captions: true'), mutateHtml: (h) => h.replace('</style>', '.caption{display:none}</style>') }) },
  { name: 'node label overflowing its box', stage: 'qa', expect: 'spills outside',
    setup: () => ({ yaml: replaceOnce(base, 'x: 1170, y: 560, w: 214,', 'x: 1170, y: 560, w: 150,') }) },
  { name: 'overlap that only appears on the last word of a scene', stage: 'qa', expect: '"a" overlaps "b"',
    setup: () => ({ yaml: twoScenes(310) }) },
  // Software walkthroughs (screenshots)
  { name: 'callout points at text that is not on the screenshot', stage: 'validate', expect: 'looks similar: "PivotTable"',
    setup: () => ({ walkthrough: true, yaml: replaceOnce(sheet, 'text: "PivotTable", style: spotlight', 'text: "PivotTabel", style: spotlight') }) },
  { name: 'screenshot file missing', stage: 'validate', expect: 'shots/missing.png',
    setup: () => ({ walkthrough: true, yaml: replaceOnce(sheet, 'image: shots/sheet.png, app: "Ledger: sales.xlsx" }', 'image: shots/missing.png, app: "Ledger: sales.xlsx" }') }) },
  { name: 'cursor moved before it is shown', stage: 'validate', expect: 'before it is shown',
    setup: () => ({ walkthrough: true, yaml: replaceOnce(sheet, '{ at: first, show: [cur] }', '{ at: data, show: [cur] }') }) },
  { name: 'zoom pushes a callout label off the visible screen', stage: 'qa', expect: 'outside the visible part of screen',
    setup: () => ({ walkthrough: true, yaml: replaceOnce(sheet, 'zoom: { screen: s1, text: "PivotTable", scale: 2.2 }', 'zoom: { screen: s1, text: "Slicer", scale: 3 }') }) },
];

let passed = 0;
for (const c of CASES) {
  let got = null;
  try { await runToQA(c.setup()); } catch (e) { got = e; }
  const ok = got instanceof PipelineError && got.stage === c.stage && got.message.includes(c.expect);
  if (ok) passed++;
  const detail = got instanceof PipelineError ? got.problems[0].slice(0, 110) : got ? `unexpected: ${got.message.slice(0, 110)}` : 'build passed — defect NOT caught';
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${c.stage}] ${c.name}\n      ${detail}`);
}

// Render-only defect: font substituted by the renderer. Checked with the parity metric on real frames.
const fx = join(ROOT, 'tests', 'fixtures');
const swapRatio = diffRatio(join(fx, 'preview-font-swapped.png'), join(fx, 'preview.png'), 12, 24);
const goodRatio = diffRatio(join(fx, 'render-good.png'), join(fx, 'preview.png'), 12, 24);
const parityOk = swapRatio > LIMITS.parity && goodRatio <= LIMITS.parity;
if (parityOk) passed++;
console.log(`${parityOk ? 'PASS' : 'FAIL'}  [verify] renderer substitutes the text font\n      parity: substituted ${(swapRatio * 100).toFixed(2)}%, good render ${(goodRatio * 100).toFixed(3)}%, limit ${(LIMITS.parity * 100).toFixed(2)}%`);

// Scene endings: the last item is fully shown before the cut, and one scene hands over to the next exactly.
let endingOk = false, endingNote;
try {
  const tl = await runToQA({ yaml: twoScenes(420) });
  const { one, two } = tl.sceneWindows, shown = tl.events.find(e => e.target === 'b').t + tl.fade;
  endingOk = shown < one.end && one.end === two.start && tl.checkpoints.some(t => t >= shown && t < one.end) && tl.beats.every(b => tl.checkpoints.some(t => Math.abs(t - b.settled) <= 0.5 / tl.fps + 0.001));
  endingNote = `last item shown at ${shown.toFixed(2)}s, cut at ${one.end.toFixed(2)}s`;
} catch (e) { endingNote = e.message.slice(0, 200); }
if (endingOk) passed++;
console.log(`${endingOk ? 'PASS' : 'FAIL'}  [timeline] a scene finishes before the next one starts\n      ${endingNote}`);

const total = CASES.length + 2;
console.log(`\n${passed}/${total} checks passed`);
process.exit(passed === total ? 0 : 1);
