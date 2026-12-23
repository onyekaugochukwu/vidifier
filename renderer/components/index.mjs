// Component library. Each component renders to fixed HTML from its props and the theme. No randomness,
// no measurement, no callbacks. Animatable parts get inline opacity:0 and a stable id:
//   "x" -> #c-x   "x.glow" -> #c-x-glow   "x.value" -> #c-x-value   "x.deriv" -> #c-x-deriv   "x.label" -> #c-x-label
// QA hooks: .qa-solid (must not overlap / leave safe area), .qa-node (edges must not cross it),
//           .qa-fit (children must stay inside), path.qa-edge (endpoints + markers checked).
import katex from 'katex';
import { autoWidth } from './layout.mjs';
import { screenCss } from './screens.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const DEFAULTS = {
  'param-node': { r: 46 },
  'op-node': { w: 236, h: 62 },
  'data-node': { w: 140, h: 58 },
  'loss-node': { w: 190, h: 92 },
  'grad-slot': { w: 230, h: 52 },
};

// data-node values sit beside the box in landscape and under it in vertical (rows there are narrow)
export const valueSide = (c, th) => c.valueSide || (th?.vertical ? 'below' : 'right');

export function withDefaults(c) {
  const d = { ...(DEFAULTS[c.type] || {}) };
  if (c.type === 'op-node' && c.w === undefined) d.w = autoWidth(c.label);
  return { ...d, ...c };
}

export function texColors(tex, theme) {
  return tex.replace(/\\color\{([a-zA-Z]+)\}/g, (m, tok) => theme.colors[tok] ? `\\color{${theme.colors[tok]}}` : m);
}
export function math(tex, theme) {
  return katex.renderToString(texColors(tex, theme), { throwOnError: true, output: 'html', strict: 'ignore' });
}
// Rich text: $...$ is TeX, **...** is the accent colour, everything else is escaped text.
export function rich(s, theme) {
  return String(s).split(/(\$[^$]+\$)/g).map(part => {
    if (part.startsWith('$') && part.endsWith('$') && part.length > 2) return math(part.slice(1, -1), theme);
    return esc(part).replace(/\*\*(.+?)\*\*/g, '<span class="acc">$1</span>');
  }).join('');
}

const pos = (o) => Object.entries(o).map(([k, v]) => `${k}:${typeof v === 'number' ? v + 'px' : v}`).join(';');
const nodeBox = (c) => c.type === 'param-node'
  ? { left: c.x - c.r, top: c.y - c.r, width: 2 * c.r, height: 2 * c.r }
  : { left: c.x - c.w / 2, top: c.y - c.h / 2, width: c.w, height: c.h };

export const RENDER = {
  title: (c, th) => `<div id="c-${c.id}" class="cmp title qa-solid" data-owner="${c.id}" style="opacity:0;${pos({ left: c.x ?? (th.vertical ? 40 : 80), top: c.y ?? (th.vertical ? 40 : 52) })}">${rich(c.text, th)}</div>`,

  text: (c, th, W) => {
    const p = { top: c.y };
    if (c.align === 'right' && c.width) p.right = W - (c.x + c.width);
    else if (c.align === 'center' && c.width) { p.left = c.x + c.width / 2; p.transform = 'translateX(-50%)'; }
    else { p.left = c.x; if (c.width) p['max-width'] = c.width; }
    return `<div id="c-${c.id}" class="cmp text size-${c.size || 'body'} col-${c.color || 'text'} font-${c.font || 'text'} qa-solid" data-owner="${c.id}" style="opacity:0;${pos(p)}">${rich(c.text, th)}</div>`;
  },

  panel: (c, th) => `<div id="c-${c.id}" class="cmp panel qa-solid" data-owner="${c.id}" style="opacity:0;${pos({ left: c.x, top: c.y, width: c.width })}">` +
    c.rows.map(r => `<div class="row${r.small ? ' small' : ''}"><span class="k">${esc(r.label || '')}</span><span class="v">${rich(r.content, th)}</span></div>`).join('') + `</div>`,

  'param-node': (c, th) => {
    const b = nodeBox(c);
    return `<div id="c-${c.id}" class="cmp node param qa-solid qa-node qa-fit" data-owner="${c.id}" data-node="${c.id}" style="opacity:0;${pos(b)}"><span class="sym">${math(c.symbol, th)}</span>${c.value !== undefined ? `<span class="pv">${esc(c.value)}</span>` : ''}</div>` +
      `<div id="c-${c.id}-glow" class="glow round" style="opacity:0;${pos(b)}"></div>`;
  },

  'op-node': (c, th) => {
    const b = nodeBox(c);
    let h = `<div id="c-${c.id}" class="cmp node op qa-solid qa-node qa-fit" data-owner="${c.id}" data-node="${c.id}" style="opacity:0;${pos(b)}"><span class="lbl">${esc(c.label)}</span></div>` +
      `<div id="c-${c.id}-glow" class="glow" style="opacity:0;${pos(b)}"></div>`;
    if (c.deriv) h += `<div id="c-${c.id}-deriv" class="deriv qa-solid" data-owner="${c.id}" style="opacity:0;${pos({ left: c.x, top: c.y + c.h / 2 + 10, transform: 'translateX(-50%)' })}">${rich(c.deriv, th)}</div>`;
    return h;
  },

  'data-node': (c, th, W) => {
    const b = nodeBox(c);
    let h = `<div id="c-${c.id}" class="cmp-group" data-owner="${c.id}" style="opacity:0">` +
      `<div class="node data qa-solid qa-node qa-fit" data-owner="${c.id}" data-node="${c.id}" style="${pos(b)}"><span class="lbl">${esc(c.label)}</span></div>`;
    const side = valueSide(c, th);
    let below = b.top + c.h + 6;
    if (c.value !== undefined) {
      const vp = side === 'left' ? { right: W - (b.left - 22), top: c.y - 17 }
        : side === 'below' ? { left: c.x, top: below, transform: 'translateX(-50%)' }
        : { left: b.left + c.w + 22, top: c.y - 17 };
      h += `<div class="dval qa-solid" data-owner="${c.id}" style="${pos(vp)}">${esc(c.value)}</div>`;
      if (side === 'below') below += 38;
    }
    if (c.shape) h += `<div class="shape qa-solid" data-owner="${c.id}" style="${pos({ left: c.x, top: below, transform: 'translateX(-50%)' })}">${esc(c.shape)}</div>`;
    return h + `</div>`;
  },

  'loss-node': (c, th) => {
    const b = nodeBox(c);
    return `<div id="c-${c.id}" class="cmp node lossn qa-solid qa-node qa-fit" data-owner="${c.id}" data-node="${c.id}" style="opacity:0;${pos(b)}"><span class="ll">${esc(c.label || 'loss')}</span><span class="lv">${esc(c.value)}</span></div>` +
      `<div id="c-${c.id}-glow" class="glow" style="opacity:0;${pos(b)}"></div>`;
  },

  'grad-slot': (c) => `<div id="c-${c.id}" class="cmp gradslot qa-solid qa-fit" data-owner="${c.id}" style="opacity:0;${pos({ left: c.x, top: c.y, width: c.w, height: c.h })}"><span class="gl">.grad</span>` +
    (c.value !== undefined ? `<span id="c-${c.id}-value" class="gv" style="opacity:0">${esc(c.value)}</span>` : '') + `</div>`,

  equation: (c, th) => `<div id="c-${c.id}" class="cmp equation col-${c.color || 'text'} qa-solid" data-owner="${c.id}" style="opacity:0;${pos({ left: c.x, top: c.y })}">${math(c.tex, th)}</div>`,
};

// ---------- edges ----------
function boundary(n, dx, dy) {
  const len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  if (n.type === 'param-node') return [n.x + ux * n.r, n.y + uy * n.r];
  const s = Math.min((n.w / 2) / Math.abs(ux || 1e-9), (n.h / 2) / Math.abs(uy || 1e-9));
  return [n.x + ux * s, n.y + uy * s];
}
export function edgeGeometry(e, nodes, offset = -5, pad = 8) {
  const A = nodes.get(e.from), B = nodes.get(e.to);
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy);
  const nx = -dy / len * offset, ny = dx / len * offset, ux = dx / len, uy = dy / len;
  let [x1, y1] = boundary(A, dx, dy), [x2, y2] = boundary(B, -dx, -dy);
  x1 += ux * pad + nx; y1 += uy * pad + ny; x2 -= ux * pad - nx; y2 -= uy * pad - ny;
  const f = (v) => +v.toFixed(1);
  return { x1: f(x1), y1: f(y1), x2: f(x2), y2: f(y2), mx: f((A.x + B.x) / 2), my: f((A.y + B.y) / 2) };
}
export function renderEdges(edges, nodes, th, W, H) {
  const S = th.canvas.scale || 1;
  let svg = `<svg id="edges" class="edges" width="${Math.round(W * S)}" height="${Math.round(H * S)}" viewBox="0 0 ${W} ${H}"><defs>` +
    `<marker id="ah-forward" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${th.colors.edge}"/></marker>` +
    `<marker id="ah-backward" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${th.colors.accent}"/></marker></defs>`;
  let labels = '';
  for (const e of edges) {
    const g = edgeGeometry(e, nodes);
    svg += `<path id="c-${e.id}" class="qa-edge ${e.kind}" data-from="${e.from}" data-to="${e.to}" d="M${g.x1},${g.y1} L${g.x2},${g.y2}" marker-end="url(#ah-${e.kind})" style="opacity:0"/>`;
    if (e.label) labels += `<div id="c-${e.id}-label" class="edgelab col-${e.labelColor || 'text'} qa-solid" data-owner="${e.id}" style="opacity:0;${pos({ left: g.mx + (e.labelDx || 0), top: g.my + (e.labelDy || 0) })}">${rich(e.label, th)}</div>`;
  }
  return svg + `</svg>` + labels;
}

export function css(th, { screens = false } = {}) { return scalePx(cssLogical(th, screens), th.canvas.scale || 1); }

function cssLogical(th, screens) {
  const c = th.colors, t = th.type, W = th.canvas.width, H = th.canvas.height;
  const g = [1, 3, 5].map(i => parseInt(c.accent.slice(i, i + 2), 16)).join(',');
  const faces = Object.values(th.fonts).flatMap(f => Object.entries(f.files).map(([wt, file]) =>
    `@font-face{font-family:'${f.family}';src:url(vendor/fonts/${file}) format('woff2');font-weight:${wt};font-display:block}`)).join('\n');
  const T = `'${th.fonts.text.family}'`, M = `'${th.fonts.mono.family}'`;
  return `${faces}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:${c.bg}}
#root{position:relative;width:${W}px;height:${H}px;color:${c.text};font-family:${T}}
.scene{position:absolute;left:0;top:0;width:${W}px;height:${H}px}
.scene>*{position:absolute}
.cmp-group{left:0;top:0;width:${W}px;height:${H}px}
.cmp-group>*{position:absolute}
.katex{font-size:1em}
.acc{color:${c.accent}}
${Object.entries(c).map(([k, v]) => `.col-${k}{color:${v}}`).join('')}
.title{font-size:${t.title}px;font-weight:600;letter-spacing:-0.5px;white-space:nowrap}
.text{white-space:nowrap}
.size-subtitle{font-size:${t.subtitle}px}.size-body{font-size:${t.body}px}.size-small{font-size:${t.small}px}
.font-mono{font-family:${M}}.font-mono .acc{color:${c.accent}}
.panel{padding:18px 24px;border:1px solid ${c.panelBorder};border-radius:10px;background:rgba(255,255,255,0.025);font-size:27px}
.panel .row{display:flex;align-items:baseline;gap:14px;margin:6px 0}
.panel .row .k{width:118px;flex-shrink:0;font-size:18px;color:${c.muted};text-align:right}
.panel .row.small{margin-top:-4px;font-size:17px;color:${c.muted}}
.panel .row.small .katex{color:${c.data}}
.edges{left:0;top:0}
.edges path.qa-edge{fill:none;stroke-width:3}
.edges path.forward{stroke:${c.edge}}
.edges path.backward{stroke:${c.accent};stroke-width:3.5}
.node{display:flex;align-items:center;justify-content:center;flex-direction:column;background:${c.nodeBg};border:2px solid ${c.nodeBorder};border-radius:9px;font-family:${M};font-weight:600;font-size:${t.node}px;color:${c.text}}
.node.param{border-radius:50%;border-color:${c.accent};background:#202126}
.node.param .sym{font-size:34px;line-height:1;font-family:${T};font-weight:400}
.node.param .pv{font-family:${T};font-weight:400;font-size:17px;color:${c.param};margin-top:2px}
.node.data{border-color:${c.dataBorder};color:${c.data};font-size:24px;background:#1e2620}
.node.lossn{border-color:${c.lossBorder};background:#2a1f1f}
.node.lossn .ll{font-family:${T};font-weight:400;font-size:22px;color:${c.loss}}
.node.lossn .lv{font-family:${T};font-weight:600;font-size:30px;color:#f1d2cd}
.glow{border:2.5px solid ${c.accent};border-radius:9px;box-shadow:0 0 22px 3px rgba(${g},0.45),inset 0 0 12px rgba(${g},0.18)}
.glow.round{border-radius:50%}
.dval{font-size:27px;color:${c.data};white-space:nowrap}
.shape{font-family:${M};font-size:15px;color:${c.faint};white-space:nowrap}
.gradslot{border:1.5px solid ${c.accentDim};border-radius:7px;background:#25231d;display:flex;align-items:center;justify-content:space-between;padding:0 16px}
.gradslot .gl{font-family:${M};font-size:19px;color:#a08850}
.gradslot .gv{font-family:${M};font-weight:600;font-size:22px;color:${c.accent}}
.deriv{font-size:${t.deriv}px;color:${c.accent};white-space:nowrap}
.edgelab{font-size:24px;white-space:nowrap}
.equation{font-size:${t.equation}px;white-space:nowrap}
.equation .katex .boxed{border-color:${c.accent};border-width:2px}
.caption{left:50%;transform:translateX(-50%);bottom:${th.vertical ? 160 : 28}px;max-width:${Math.min(1500, W - 80)}px;padding:10px 22px;border-radius:8px;background:rgba(0,0,0,0.55);font-size:${t.caption}px;color:${c.text};text-align:center;line-height:1.3}
${th.vertical ? `.caption{width:${W - 80}px}` : ''}
${screens ? screenCss(th) + '\n' : ''}.brand-logo{right:${th.vertical ? 34 : 40}px;top:${th.vertical ? 34 : 36}px;height:${th.vertical ? 44 : 56}px;width:auto;max-width:${th.vertical ? 180 : 240}px;object-fit:contain;object-position:right center}
.brand-clip{position:absolute;left:0;top:0;width:${W}px;height:${H}px}
.brand-card{position:absolute;left:0;top:0;width:${W}px;height:${H}px;background:${c.bg};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;text-align:center;padding:0 ${th.vertical ? 50 : 80}px}
.brand-card .bc-logo{height:${th.vertical ? 72 : 96}px;width:${Math.round(W * 0.5)}px;object-fit:contain;margin-bottom:12px;flex:none}
.brand-card .bc-title{font-size:${th.vertical ? 52 : 72}px;font-weight:600;letter-spacing:-0.5px;line-height:1.15}
.brand-card .bc-sub{font-size:${th.vertical ? 28 : 34}px;color:${c.muted}}
.brand-card::after{content:"";width:120px;height:4px;background:${c.accent};border-radius:2px;margin-top:10px}
`;
}

// Vertical videos are laid out on a smaller canvas and drawn larger by multiplying every CSS pixel
// size (not with a transform: scaled layers antialias text differently in preview and render).
const fmt = (v) => String(+v.toFixed(3));
export function scalePx(text, S) {
  if (S === 1) return text;
  return text.replace(/(-?\d*\.?\d+)px/g, (m, n) => `${fmt(parseFloat(n) * S)}px`);
}
export function scaleStyleAttrs(html, S) {
  if (S === 1) return html;
  return html.replace(/style="([^"]*)"/g, (m, st) => `style="${scalePx(st, S)}"`);
}
