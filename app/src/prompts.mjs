// Prompts for the two kinds of AI call: write a draft from a brief, and fix a draft given a list of
// problems found by code. The instructions, schema and examples are fixed text built from the renderer.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { config } from './config.mjs';

const R = config.rendererDir;
const schema = JSON.parse(readFileSync(join(R, 'schema', 'video.schema.json'), 'utf8'));
const theme = JSON.parse(readFileSync(join(R, 'themes', 'dark-serif.json'), 'utf8'));

function example(name, title) {
  const dir = join(R, 'examples', name);
  const spec = YAML.parse(readFileSync(join(dir, 'video.yaml'), 'utf8'));
  const py = existsSync(join(dir, 'compute.py')) ? readFileSync(join(dir, 'compute.py'), 'utf8') : null;
  return { title, spec, compute_py: py, summary: '' };
}
const EXAMPLES = [
  example('k8s-request', 'How a request reaches your Pod'),
  example('chain-rule', 'The chain rule, node by node'),
];

export const OUTPUT_KEYS = ['title', 'spec', 'compute_py', 'summary'];

const SYSTEM = `You write specs for a deterministic explainer-video renderer. You do not render anything yourself.
Your spec is checked by code. If a check fails you get the exact problems back and must fix them.

# Output
Return ONE JSON object, nothing else, with exactly these keys:
{
  "title": "short human title",
  "spec": { ...video spec, see schema... },
  "compute_py": "python source" or null,
  "summary": "two sentences on what the video teaches"
}

# How the renderer works
- 1920×1080 canvas, dark background, 30 fps. A local voice reads each beat's "say" text.
- A video is one or more scenes. A scene has components (what can appear) and beats (what is said, and what appears when).
- Components start invisible. A beat's "do" actions fade them in when a given WORD of that beat is spoken.
- The animation can only make things appear. Nothing moves, and nothing disappears until the scene ends.
- Captions are optional (spec.captions). When on, they sit at the bottom: keep y > 900 free.

# Components (every component needs a unique "id")
- title: big heading. {text}. Leave x/y out: it goes top-left.
- text: one line of text, never wraps. {text, x, y, size: subtitle|body|small, color, font: text|mono, width+align for right/center alignment}.
  Text supports $TeX$ inline math and **accent words**. Keep body lines under 70 characters and small lines under 90.
- panel: boxed formula/fact rows, top-right. {x:1310, y:36, width:570, rows:[{label, content, small}]}, at most 4 rows.
- op-node: a labelled box. Use it for ANY concept, step, operation or component (e.g. "Load Balancer", "MulBackward0").
  {label (max 22 chars), deriv (optional small note shown under the box)}. Sub-parts: .glow, .deriv
- data-node: a green input/data box. {label (short), value, valueSide: left|right, shape}.
- param-node: a circle for a variable or actor. {symbol (TeX, e.g. "w" or "\\\\text{you}"), value}. Sub-part: .glow
- loss-node: a red-bordered result box. {label, value}. Sub-part: .glow
- grad-slot: a small ".grad" slot whose value appears later. {x, y, value}. Sub-part: .value
- edge: an arrow between two nodes. {from, to, kind: forward (grey) | backward (gold), label, labelColor, labelDx, labelDy}. Sub-part: .label
  The label is placed at the edge midpoint + (labelDx, labelDy). Use labelDy about -70 to put it above a horizontal edge.
- equation: display math. {tex, x, y, color}.
Colors: text, muted, faint, accent (gold), data (green), param (blue), loss (red), miss (pink). In TeX use \\\\color{accent}{...} etc.

# Layout (coordinates are the TOP-LEFT of text/equations, the CENTRE of nodes)
- Title is automatic. Subtitle: text at x 82, y 130, size subtitle, color muted.
- Graph nodes: LEAVE x AND y OUT on every node. A layout engine places them left-to-right following forward edges,
  inside the band y 270–750. In one scene: at most 4 columns (longest chain of forward edges) and at most 3 nodes per column.
  Either all nodes of a scene have x/y or none do; prefer none.
- Bottom area for explanations: text/equation at x 82 and y 808, 850, 900, 968 (one line each).
- Optional panel at top-right (x 1310, y 36, width 570) for 2–4 short formula or fact rows.
- A scene without a graph: up to 7 text lines at x 160, y 280, 350, 420, 490, 560, 630, 700 (size body).
- Anything that would cross x 1888 or y 1048 fails the check. Two components may not overlap.

# Beats and anchors
- Each beat: 1–3 plain spoken sentences, roughly 25–45 words, 10–18 seconds. Aim for about 5 beats per minute of video.
- Write numbers, symbols and abbreviations the way they're spoken: "one point three eight", "kube proxy", "D N S".
- "do": [{ "at": WORD, "show": [ids] }]. WORD must be a word that appears in that beat's "say" (case-insensitive,
  punctuation ignored). Use "occurrence": 2 for its second use. "at": "start" or "end" also work.
- Pick anchor words that are said exactly when the thing should appear.
- Every component is shown exactly once. Every sub-part that exists (.deriv on op-nodes with a deriv, .label on labelled
  edges, .value on grad-slots) must also be shown exactly once. Nothing may be shown twice. .glow is optional.
- Show the title (and subtitle) with "at": "start" in the first beat of each scene. Each scene starts with an empty canvas.
- Use 1 scene per 4–8 beats. Each scene redraws what it needs.

# Data (only when the topic involves numbers you would otherwise type by hand)
- Put the computation in compute_py: Python 3.13 with only the standard library, numpy and torch.
  No network, no file reads, fixed random seeds. It must write one JSON object to the path in sys.argv[1].
- Refer to values in text with {{key|filter}}: fixed2 → 1.38, num → −10.02 (real minus sign, for text), tex → -10.02 (inside TeX).
  Paths like graph[4] work. Never type a computed number into a component by hand. "say" text is never filled in,
  so write those numbers out in words, consistent with what compute_py produces.
- When you use compute_py, spec.data must be {"script": "compute.py"}. When you don't, leave spec.data out and set compute_py to null.

# Content
- Be technically correct. Prefer a correct simplification to a detailed error.
- Teach one idea per scene, and build it step by step: show things in the order the narration needs them.

# Spec schema (JSON Schema; the spec must validate against it)
${JSON.stringify(schema)}

# Theme
dark-serif@1: always set "theme": "dark-serif@1". Canvas ${theme.canvas.width}×${theme.canvas.height}, safe margin ${theme.canvas.safeMargin}px.

# Two complete examples of the JSON you return
## Example 1 (no data, automatic layout)
${JSON.stringify(EXAMPLES[0])}

## Example 2 (with compute_py and explicit layout; you should normally omit node x/y instead)
${JSON.stringify(EXAMPLES[1])}
`;

export function draftMessages(brief) {
  const beats = Math.max(3, Math.round(brief.minutes * 5));
  const lines = [
    `Write the video described below. Return the JSON object only.`,
    ``,
    `Title: ${brief.title}`,
    `What it should explain:\n${brief.brief}`,
    `Audience: ${brief.audience}`,
    `Target length: about ${brief.minutes} minute(s), so about ${beats} beats in total.`,
    `Captions: ${brief.captions ? 'on' : 'off'}`,
  ];
  if (brief.facts?.trim()) lines.push(`Facts, data or wording that must be used:\n${brief.facts.trim()}`);
  if (brief.style?.trim()) lines.push(`Style notes:\n${brief.style.trim()}`);
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: lines.join('\n') }];
}

const HINTS = {
  validate: 'These come from the schema and spec rules.',
  tex: 'These are TeX errors from KaTeX. Fix the TeX source.',
  compute: 'compute_py failed when run. Fix the Python. It has no network and a 120-second limit.',
  bind: 'A {{key}} has no value in compute_py\'s JSON output. Add the key to the output or fix the reference.',
  timeline: 'An anchor word was not found in the spoken words. Use a word that is actually in that beat\'s "say".',
  compile: 'A component could not be drawn. Check its fields and TeX.',
  qa: 'These come from measuring the rendered frames. Fix them by moving text (x/y), shortening labels or lines, '
    + 'removing x/y from nodes so they are laid out automatically, splitting a crowded scene into two, or moving edge labels (labelDx/labelDy).',
};

export function repairMessages(previousMessages, previousContent, stage, problems) {
  const msg = [
    `The spec failed checks at the "${stage}" stage. ${HINTS[stage] || ''}`,
    `Problems:`,
    ...problems.slice(0, 40).map(p => `- ${p}`),
    ``,
    `Return the complete corrected JSON object with the same keys. Change only what's needed to fix these problems.`,
  ].join('\n');
  return [...previousMessages, { role: 'assistant', content: previousContent }, { role: 'user', content: msg }];
}

export const promptStats = () => ({ systemChars: SYSTEM.length });
