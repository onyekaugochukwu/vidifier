// Stage 6: QA gates on the compiled page, in headless Chrome, at every checkpoint.
//   fonts       every theme font face actually loaded (plus KaTeX when math is present)
//   scenes      exactly one scene is on screen
//   visibility  everything the spec says is on screen has effective opacity >= 0.95; everything not yet shown <= 0.05
//   safe-area   visible solid elements stay inside the canvas minus the theme's safe margin
//   overlap     visible solid elements from different components don't overlap (unless allowOverlap)
//   fit         node contents stay inside their node
//   edges       edges stay on canvas, have visible arrowheads, and don't cross other nodes
//   screens     callouts, labels, keys and typed text stay inside the visible part of their screenshot
// Saves a screenshot per checkpoint for the render-parity check in verify.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import puppeteer from 'puppeteer-core';
import { ensureDir, writeJson, log, PipelineError } from './util.mjs';
import { visibleAt } from './timeline.mjs';
import { targetSelector } from './compile.mjs';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wav': 'audio/wav', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export function serve(dir) {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      const p = join(dir, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
      if (!p.startsWith(dir) || !existsSync(p)) { rsp.writeHead(404); return rsp.end(); }
      rsp.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' });
      rsp.end(readFileSync(p));
    }).listen(0, '127.0.0.1', () => res(srv));
  });
}


// One way to open a compiled page: used by QA and by the tests, so both see exactly the same thing.
export async function openPage(siteDir, W, H) {
  const srv = await serve(siteDir);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--no-proxy-server', '--font-render-hinting=none', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${srv.address().port}/index.html`, { waitUntil: 'load', timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  return { srv, browser, page };
}

export async function screenshotAt(siteDir, t, out, W = 1920, H = 1080) {
  const S = theme.canvas.scale || 1;
  const { srv, browser, page } = await openPage(siteDir, theme.canvas.outWidth || W, theme.canvas.outHeight || H);
  try {
    await page.evaluate((t) => { window.__timelines.main.seek(t, true); }, t);   // block body: seek() returns the timeline, which must not be serialised
    await page.screenshot({ path: out, type: 'png' });
  } finally { await browser.close(); srv.close(); }
}

const PAGE_PROBE = (S = 1) => {
  const eff = (el) => { let o = 1; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden') return 0; o *= parseFloat(cs.opacity); } return o; };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left / S, y: r.top / S, w: r.width / S, h: r.height / S }; };
  const out = { ids: {}, solids: [], nodes: [], fits: [], edges: [] };
  document.querySelectorAll('[id^="c-"],[id^="cap-"]').forEach(el => { out.ids[el.id] = { eff: eff(el), rect: rect(el), len: el instanceof SVGPathElement ? el.getTotalLength() : null }; });
  document.querySelectorAll('.qa-solid').forEach(el => { const e = eff(el); if (e >= 0.95) out.solids.push({ owner: el.dataset.owner, id: el.id || el.className, rect: rect(el) }); });
  document.querySelectorAll('.qa-node').forEach(el => { if (eff(el) >= 0.95) out.nodes.push({ node: el.dataset.node, rect: rect(el) }); });
  document.querySelectorAll('.qa-fit').forEach(el => {
    if (eff(el) < 0.95) return;
    const p = rect(el);
    for (const ch of el.children) {
      const c = rect(ch);
      if (c.w === 0 && c.h === 0) continue;
      if (c.x < p.x - 1 || c.y < p.y - 1 || c.x + c.w > p.x + p.w + 1 || c.y + c.h > p.y + p.h + 1)
        out.fits.push({ owner: el.dataset.owner, child: ch.className, parent: p, childRect: c });
    }
  });
  // things placed on a screenshot must stay inside its visible part (zooming can push them out)
  out.views = {}; out.onScreen = [];
  document.querySelectorAll('.screen-view').forEach(el => { if (eff(el) >= 0.95) out.views[el.dataset.view] = rect(el); });
  document.querySelectorAll('[data-screen]').forEach(el => { if (eff(el) >= 0.95) out.onScreen.push({ owner: el.dataset.owner, screen: el.dataset.screen, cls: el.className.split(' ')[0], rect: rect(el) }); });
  document.querySelectorAll('path.qa-edge').forEach(el => {
    const e = eff(el); if (e < 0.95) return;
    const len = el.getTotalLength(); const a = el.getPointAtLength(0), b = el.getPointAtLength(len);
    const mid = el.getAttribute('marker-end')?.match(/#([^)]+)/)?.[1];
    const mk = mid && document.querySelector(`#${mid} path`);
    const markerOk = !!mk && parseFloat(getComputedStyle(mk).opacity) > 0.9 && getComputedStyle(mk).fill !== 'none';
    const cs = getComputedStyle(el);
    out.edges.push({ id: el.id.slice(2), from: el.dataset.from, to: el.dataset.to, len, x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      strokeOk: cs.stroke !== 'none' && parseFloat(cs.strokeWidth) > 0, markerOk });
  });
  return out;
};

function segHitsRect(x1, y1, x2, y2, r) {
  // Liang–Barsky clip test
  let t0 = 0, t1 = 1; const dx = x2 - x1, dy = y2 - y1;
  const p = [-dx, dx, -dy, dy], q = [x1 - r.x, r.x + r.w - x1, y1 - r.y, r.y + r.h - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; continue; }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

export async function runQA(spec, theme, timeline, siteDir, outDir, sceneWindows) {
  const W = theme.canvas.width, H = theme.canvas.height, M = theme.canvas.safeMargin;
  ensureDir(join(outDir, 'frames'));
  const allow = new Map();
  for (const s of spec.scenes) for (const c of s.components) for (const o of c.allowOverlap || []) {
    allow.set(`${c.id}|${o}`, true); allow.set(`${o}|${c.id}`, true);
  }
  // callouts, keys and typed text sit on their screenshot by design (their own overlaps are still checked)
  for (const s of spec.scenes) for (const c of s.components) if (c.screen) { allow.set(`${c.id}|${c.screen}`, true); allow.set(`${c.screen}|${c.id}`, true); }
  // param-node symbols and equations are always TeX; elsewhere only $…$ is
  const hasMath = spec.scenes.some(sc => sc.components.some(c => c.type === 'param-node' || c.type === 'equation'))
    || /\$[^$]+\$/.test(JSON.stringify(spec.scenes));

  const S = theme.canvas.scale || 1;
  const { srv, browser, page } = await openPage(siteDir, theme.canvas.outWidth || W, theme.canvas.outHeight || H);
  const failures = new Map();   // message -> first time seen
  const fail = (check, msg, t) => { const k = `${check}: ${msg}`; if (!failures.has(k)) failures.set(k, t); };
  const frames = [];
  try {

    // ---- fonts ----
    // Force-load every declared theme face (browsers only load weights that some text uses), then check them.
    const wanted = Object.values(theme.fonts).flatMap(f => Object.keys(f.files).map(wt => `${wt} 20px "${f.family}"`));
    const faces = await page.evaluate(async (wanted) => {
      for (const w of wanted) { try { await document.fonts.load(w); } catch { /* reported below */ } }
      await document.fonts.ready;
      return [...document.fonts].map(f => ({ family: f.family.replace(/["']/g, ''), weight: f.weight, status: f.status }));
    }, wanted);
    for (const f of Object.values(theme.fonts)) for (const wt of Object.keys(f.files)) {
      const face = faces.find(x => x.family === f.family && String(x.weight) === wt);
      if (!face) fail('fonts', `font face "${f.family}" ${wt} is not declared`, 0);
      else if (face.status !== 'loaded') fail('fonts', `font face "${f.family}" ${wt} did not load (status ${face.status})`, 0);
    }
    const broken = await page.evaluate(() => [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.getAttribute('src')));
    for (const src of [...new Set(broken)]) fail('images', `image "${src}" did not load (unsupported or damaged file)`, 0);
    if (hasMath && !faces.some(x => x.family.startsWith('KaTeX') && x.status === 'loaded')) fail('fonts', 'math is present but no KaTeX font loaded', 0);

    for (const t of timeline.checkpoints) {
      const active = Object.entries(sceneWindows).filter(([, w]) => t >= w.start && t < w.end).map(([id]) => id);
      if (active.length !== 1) fail('scenes', `${active.length ? `scenes ${active.join(', ')} are on screen together` : 'no scene is on screen'}`, t);
      await page.evaluate((t, active) => {
        document.querySelectorAll('.scene').forEach(s => { s.style.display = active.includes(s.id.slice(6)) ? '' : 'none'; });
        window.__timelines.main.seek(t, true);
      }, t, active);
      const probe = await page.evaluate(PAGE_PROBE, S);

      // visibility vs spec
      const expected = visibleAt({ ...timeline, events: timeline.events.filter(e => active.includes(e.scene)) }, t);
      for (const [target, shouldShow] of expected) {
        const el = probe.ids[targetSelector(target).slice(1)];
        if (!el) { fail('visibility', `"${target}" has no element on the page`, t); continue; }
        const sized = el.len !== null ? el.len > 0 : (el.rect.w > 0 && el.rect.h > 0);
        if (shouldShow && (el.eff < 0.95 || !sized))
          fail('visibility', `"${target}" should be visible but has effective opacity ${el.eff.toFixed(2)} and size ${Math.round(el.rect.w)}×${Math.round(el.rect.h)}`, t);
        if (!shouldShow && el.eff > 0.05) fail('visibility', `"${target}" should not be visible yet but has opacity ${el.eff.toFixed(2)}`, t);
      }
      // safe area
      for (const s of probe.solids) {
        const r = s.rect;
        if (r.x < M || r.y < M || r.x + r.w > W - M || r.y + r.h > H - M)
          fail('safe-area', `"${s.owner}" (${s.id}) at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}×${Math.round(r.h)} leaves the ${M}px safe area`, t);
      }
      // overlap
      for (let i = 0; i < probe.solids.length; i++) for (let j = i + 1; j < probe.solids.length; j++) {
        const a = probe.solids[i], b = probe.solids[j];
        if (a.owner === b.owner || allow.has(`${a.owner}|${b.owner}`)) continue;
        const ix = Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w) - Math.max(a.rect.x, b.rect.x);
        const iy = Math.min(a.rect.y + a.rect.h, b.rect.y + b.rect.h) - Math.max(a.rect.y, b.rect.y);
        if (ix > 3 && iy > 3 && ix * iy > 25) fail('overlap', `"${a.owner}" overlaps "${b.owner}" by ${Math.round(ix)}×${Math.round(iy)}px`, t);
      }
      // fit
      for (const f of probe.fits) fail('fit', `content "${f.child}" spills outside "${f.owner}"`, t);
      // screenshots
      for (const o of probe.onScreen) {
        const v = probe.views[o.screen]; if (!v) continue;
        const r = o.rect, what = o.cls === 'callout' ? 'the highlighted part' : o.cls === 'callout-label' ? 'its label' : o.cls === 'callout-num' ? 'its number' : o.cls === 'typed' ? 'its text' : 'it';
        if (r.x < v.x - 2 || r.y < v.y - 2 || r.x + r.w > v.x + v.w + 2 || r.y + r.h > v.y + v.h + 2)
          fail('screens', `"${o.owner}": ${what} is outside the visible part of screen "${o.screen}" (zoomed away, or too near the edge: use side, a shorter label, or zoom out)`, t);
      }
      // edges
      for (const e of probe.edges) {
        if (!e.strokeOk) fail('edges', `edge "${e.id}" has no visible stroke`, t);
        if (!e.markerOk) fail('edges', `edge "${e.id}" arrowhead is not visible`, t);
        if (e.len < 12) fail('edges', `edge "${e.id}" is only ${e.len.toFixed(0)}px long; its nodes are too close`, t);
        for (const [x, y] of [[e.x1, e.y1], [e.x2, e.y2]]) if (x < 0 || y < 0 || x > W || y > H) fail('edges', `edge "${e.id}" ends off-canvas at ${Math.round(x)},${Math.round(y)}`, t);
        for (const n of probe.nodes) {
          if (n.node === e.from || n.node === e.to) continue;
          const r = { x: n.rect.x + 3, y: n.rect.y + 3, w: n.rect.w - 6, h: n.rect.h - 6 };
          if (segHitsRect(e.x1, e.y1, e.x2, e.y2, r)) fail('edges', `edge "${e.id}" (${e.from}→${e.to}) passes through node "${n.node}"`, t);
        }
      }
      const file = join(outDir, 'frames', `t-${t.toFixed(3)}.png`);
      await page.screenshot({ path: file, type: 'png' });
      frames.push({ t, file });
    }
  } finally {
    await browser.close(); srv.close();
  }
  const list = [...failures].map(([msg, t]) => ({ msg, t }));
  writeJson(join(outDir, 'qa-report.json'), { checkpoints: timeline.checkpoints.length, failures: list, frames: frames.map(f => f.t) });
  log('qa', `${timeline.checkpoints.length} checkpoints, ${list.length} failure(s)`);
  if (list.length) throw new PipelineError('qa', list.map(f => `${f.msg} (first at ${f.t}s)`));
  return frames;
}
