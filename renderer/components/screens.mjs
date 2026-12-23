// Screenshot components: fixed HTML from props, the image's size and its regions (see pipeline/screens.mjs).
//   screen   #c-s       the window frame; #c-s-zoom is the layer that zooms (picture + callouts + cursor + typed)
//   callout  #c-c       a box / spotlight / underline / circle on part of the screen, with an optional label
//   cursor   #c-c       a pointer; #c-c-click is the ripple when it clicks
//   keys     #c-k       keyboard keys ("Ctrl + Shift + L"), at the bottom of a screen or at x/y
//   typed    #c-t       text typed into a field; #c-t-text is revealed letter by letter
// Labels, keys and typed text are .qa-solid / .qa-fit; data-screen ties them to their screen for the
// "stays on screen" check.
import { toView } from '../pipeline/screens.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const px = (v) => `${+(+v).toFixed(2)}px`;
const box = (r) => `left:${px(r.x)};top:${px(r.y)};width:${px(r.w)};height:${px(r.h)}`;

/** The pointer's tip position in view coordinates: the centre of a box, or the middle of the screen. */
export function cursorPoint(place, b) {
  if (!b) return { x: place.view.w / 2, y: place.view.h / 2 };
  const r = toView(place, b);
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function renderCallout(c, place, b, view) {
  const pad = c.style === 'underline' ? 0 : 6;
  const r0 = toView(place, b);
  let r = { x: r0.x - pad, y: r0.y - pad, w: r0.w + 2 * pad, h: r0.h + 2 * pad };
  if (c.style === 'underline') r = { x: r0.x, y: r0.y + r0.h + 2, w: r0.w, h: 5 };
  if (c.style === 'circle') { const g = Math.max(10, Math.min(r.w, r.h) * 0.25); r = { x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g }; }
  let h = `<div id="c-${c.id}" class="callout ${c.style || 'box'}" data-owner="${c.id}" data-screen="${c.screen}" style="opacity:0;${box(r)}">`;
  // the number sits to the left of the box, or to the right when the box is at the screenshot's left edge
  if (c.number) h += `<span class="callout-num qa-solid" data-owner="${c.id}" data-screen="${c.screen}"${r.x < 52 ? ' style="left:calc(100% + 12px)"' : ''}>${c.number}</span>`;
  if (c.label) {
    let side = c.side && c.side !== 'auto' ? c.side : (r.y + r.h + 64 < view.h ? 'below' : 'above');
    const s = [];
    if (side === 'below') s.push('top:calc(100% + 12px)');
    if (side === 'above') s.push('bottom:calc(100% + 12px)');
    if (side === 'left') s.push('right:calc(100% + 14px)', 'top:50%', 'transform:translateY(-50%)');
    if (side === 'right') s.push('left:calc(100% + 14px)', 'top:50%', 'transform:translateY(-50%)');
    // labels open toward the middle of the screen, so they stay on it
    if (side === 'below' || side === 'above') s.push(r.x + r.w / 2 > view.w / 2 ? 'right:0' : 'left:0');
    h += `<span class="callout-label qa-solid side-${side}" data-owner="${c.id}" data-screen="${c.screen}" style="${s.join(';')}">${esc(c.label)}</span>`;
  }
  return h + `</div>`;
}

const POINTER = `<svg class="cursor-arrow" viewBox="0 0 24 34" width="24" height="34"><path d="M1 1 L1 27 L8 20.5 L12.6 31.5 L17 29.6 L12.4 18.8 L21.5 18.8 Z" fill="#ffffff" stroke="#111111" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

export function renderCursor(c, place, b) {
  const p = cursorPoint(place, b);
  return `<div id="c-${c.id}" class="cursor" data-owner="${c.id}" style="opacity:0;left:${px(p.x)};top:${px(p.y)}">` +
    `<span id="c-${c.id}-click" class="cursor-click" style="opacity:0"></span>${POINTER}</div>`;
}

export function renderTyped(c, place, b) {
  const r = toView(place, b);
  const size = Math.max(11, Math.min(40, Math.round(r.h * 0.62)));
  // the field is covered with a plain box so the typed text replaces what the screenshot showed there
  return `<div id="c-${c.id}" class="typed qa-fit" data-owner="${c.id}" data-screen="${c.screen}" style="opacity:0;${box({ x: r.x - 2, y: r.y - 1, w: r.w + 4, h: r.h + 2 })};font-size:${size}px">` +
    `<span id="c-${c.id}-text" class="typed-text" style="clip-path:inset(0 100% 0 0)">${esc(c.text)}</span></div>`;
}

export function renderKeys(c, inScreen) {
  const keys = c.keys.map(k => `<kbd>${esc(k)}</kbd>`).join('<span class="plus">+</span>');
  const where = inScreen ? '' : `left:${px(c.x)};top:${px(c.y)};`;
  return `<div id="c-${c.id}" class="keys qa-solid${inScreen ? ' in-screen' : ''}" data-owner="${c.id}"${inScreen ? ` data-screen="${c.screen}"` : ''} style="opacity:0;${where}">${keys}</div>`;
}

export function renderScreen(c, place, src, layerHtml, fixedHtml) {
  const f = place.frame, v = place.view;
  const bar = place.bar
    ? `<div class="screen-bar" style="height:${px(place.bar)}"><i></i><i></i><i></i>${c.app ? `<span>${esc(c.app)}</span>` : ''}</div>`
    : '';
  return `<div id="c-${c.id}" class="cmp screen-frame qa-solid${place.bar ? '' : ' plain'}" data-owner="${c.id}" style="opacity:0;${box(f)}">${bar}` +
    `<div class="screen-view" data-view="${c.id}" style="left:0;top:${px(place.bar)};width:${px(v.w)};height:${px(v.h)}">` +
    `<div id="c-${c.id}-zoom" class="screen-layer" style="width:${px(v.w)};height:${px(v.h)}">` +
    `<img class="screen-img" src="${src}" alt="" style="width:${px(v.w)};height:${px(v.h)}">${layerHtml}</div>${fixedHtml}</div></div>`;
}

export function screenCss(th) {
  const c = th.colors, M = `'${th.fonts.mono.family}'`, T = `'${th.fonts.text.family}'`;
  const g = [1, 3, 5].map(i => parseInt(c.accent.slice(i, i + 2), 16)).join(',');
  return `
.screen-frame{border-radius:12px;overflow:hidden;background:#101114;border:1px solid #3d4047;box-shadow:0 18px 50px rgba(0,0,0,0.45)}
.screen-frame.plain{border-radius:8px}
.screen-bar{position:absolute;left:0;top:0;right:0;display:flex;align-items:center;gap:8px;padding:0 14px;background:#2b2d33;border-bottom:1px solid #3d4047;font-family:${T};font-size:17px;color:${c.muted}}
.screen-bar i{width:12px;height:12px;border-radius:50%;background:#55575e;flex:none}
.screen-bar i:nth-child(1){background:#ec6a5e}.screen-bar i:nth-child(2){background:#f4bf4f}.screen-bar i:nth-child(3){background:#61c554}
.screen-bar span{margin-left:10px;white-space:nowrap}
.screen-view{position:absolute;overflow:hidden;background:#ffffff}
.screen-layer{position:absolute;left:0;top:0;transform-origin:0 0}
.screen-img{position:absolute;left:0;top:0;display:block}
.callout{position:absolute;border:4px solid ${c.accent};border-radius:8px;box-shadow:0 0 0 2px rgba(0,0,0,0.35),0 0 18px 2px rgba(${g},0.55)}
.callout.spotlight{box-shadow:0 0 0 4000px rgba(12,13,16,0.62),0 0 0 2px rgba(0,0,0,0.35);border-radius:10px}
.callout.underline{border:0;border-radius:3px;background:${c.accent};box-shadow:0 0 10px rgba(${g},0.6)}
.callout.circle{border-radius:50%}
.callout-label{position:absolute;white-space:nowrap;padding:7px 14px;border-radius:8px;background:${c.accent};color:#16140f;font-family:${T};font-weight:600;font-size:22px;line-height:1.2;box-shadow:0 6px 18px rgba(0,0,0,0.35)}
.callout-num{position:absolute;left:-46px;top:50%;margin-top:-17px;width:34px;height:34px;border-radius:50%;background:${c.accent};color:#16140f;font-family:${T};font-weight:600;font-size:20px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,0,0,0.4)}
.cursor{position:absolute;width:24px;height:34px}
.cursor-arrow{position:absolute;left:-1px;top:-1px;display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.45))}
.cursor-click{position:absolute;left:-30px;top:-30px;width:60px;height:60px;border-radius:50%;border:4px solid ${c.accent};background:rgba(${g},0.25)}
.typed{position:absolute;display:flex;align-items:center;overflow:hidden;padding:0 6px;background:#ffffff;border:2px solid ${c.accent};border-radius:3px;font-family:${M};color:#111111}
.typed-text{white-space:pre;display:inline-block}
.keys{display:flex;align-items:center;gap:10px;padding:10px 16px;border-radius:12px;background:rgba(20,21,25,0.92);border:1px solid #4a4c53;box-shadow:0 10px 30px rgba(0,0,0,0.4)}
.keys.in-screen{position:absolute;left:50%;bottom:24px;transform:translateX(-50%)}
.keys kbd{font-family:${M};font-weight:600;font-size:26px;color:${c.text};padding:6px 14px;border-radius:8px;background:#2c2e34;border:1px solid #5a5d65;border-bottom-width:4px;white-space:nowrap}
.keys .plus{font-family:${T};font-size:24px;color:${c.muted}}
`;
}
