// Stage 5: compile spec + timeline into a HyperFrames site. Deterministic string building only.
import { cpSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import { RENDER, renderEdges, css, withDefaults, rich, scaleStyleAttrs } from '../components/index.mjs';
import { autoLayout } from '../components/layout.mjs';
import { renderScreen, renderCallout, renderCursor, renderTyped, renderKeys, cursorPoint } from '../components/screens.mjs';
import { loadScreen, resolveRef, refOf, screenPlacement, zoomFor, OVERLAY_TYPES } from './screens.mjs';
import { ensureDir, ROOT, log, PipelineError } from './util.mjs';

export const targetSelector = (t) => {
  if (t.startsWith('cap-')) return `#${t}`;
  const [id, part] = t.split('.');
  return part ? `#c-${id}-${part}` : `#c-${id}`;
};

export function compile(spec, theme, timeline, siteDir, specDir = '.') {
  rmSync(siteDir, { recursive: true, force: true });
  ensureDir(join(siteDir, 'assets', 'voice'));
  cpSync(join(ROOT, 'vendor'), join(siteDir, 'vendor'), { recursive: true });
  const W = theme.canvas.width, H = theme.canvas.height;

  // brand: logo on every scene, intro card over the start, outro card over the end
  const brand = theme.brand || {};
  let logoSrc = null;
  if (brand.logo) {
    ensureDir(join(siteDir, 'assets', 'brand'));
    logoSrc = `assets/brand/logo${extname(brand.logo).toLowerCase()}`;
    copyFileSync(join(specDir, brand.logo), join(siteDir, logoSrc));
  }
  const card = (id, c, opacity) => `<div id="${id}" class="brand-card" style="opacity:${opacity}">` +
    (logoSrc ? `<img class="bc-logo" src="${logoSrc}" alt="">` : '') +
    `<div class="bc-title">${rich(c.title, theme)}</div>` + (c.subtitle ? `<div class="bc-sub">${rich(c.subtitle, theme)}</div>` : '') + `</div>`;
  const extraTweens = [];
  if (brand.intro) extraTweens.push(`tl.to("#brand-intro",{opacity:0,duration:${timeline.fade},ease:"power1.in"},${+(brand.intro.seconds - timeline.fade).toFixed(3)});`);
  if (brand.outro) extraTweens.push(`tl.to("#brand-outro",{opacity:1,duration:${timeline.fade},ease:"power1.out"},${+(timeline.beats.at(-1).end + 1.0).toFixed(3)});`);

  let scenesHtml = '';
  const { sceneWindows } = timeline;
  const geometry = new Map();   // "scene/id" -> screenshot size and placement, for zoom and cursor tweens
  const typedIds = new Set(spec.scenes.flatMap(sc => sc.components.filter(c => c.type === 'typed').map(c => `${sc.id}/${c.id}`)));
  const typedText = new Map(spec.scenes.flatMap(sc => sc.components.filter(c => c.type === 'typed').map(c => [`${sc.id}/${c.id}`, c.text])));
  for (const scene of spec.scenes) {
    const { start, end } = sceneWindows[scene.id];

    const comps = autoLayout(scene, scene.components.map(withDefaults), { vertical: !!theme.vertical });
    const nodes = new Map(comps.filter(c => /node$/.test(c.type)).map(c => [c.id, c]));
    let body = renderEdges(comps.filter(c => c.type === 'edge'), nodes, theme, W, H);

    // screenshots: each screen holds its callouts, cursor and typed text (they zoom with it) and its keys
    const onScreen = (c) => OVERLAY_TYPES.has(c.type) || (c.type === 'keys' && c.screen);
    for (const c of comps.filter(x => x.type === 'screen')) {
      let info;
      try { info = loadScreen(specDir, c); } catch (e) { throw new PipelineError('compile', `screen "${c.id}": ${e.message}`); }
      const place = screenPlacement(c, info, theme, !!spec.captions);
      geometry.set(`${scene.id}/${c.id}`, { info, place });
      ensureDir(join(siteDir, 'assets', 'screens'));
      const src = `assets/screens/${scene.id}-${c.id}${extname(c.image).toLowerCase()}`;
      copyFileSync(info.path, join(siteDir, src));
      const at = (o) => { const r = resolveRef(info, refOf(o)); if (r.problem) throw new PipelineError('compile', `"${o.id}": ${r.problem}`); return r.box; };
      let layer = '', fixed = '';
      for (const o of comps.filter(x => onScreen(x) && x.screen === c.id)) {
        if (o.type === 'callout') layer += renderCallout(o, place, at(o), place.view);
        else if (o.type === 'typed') layer += renderTyped(o, place, at(o));
        else if (o.type === 'cursor') {
          const has = o.region !== undefined || o.text !== undefined || o.box !== undefined;
          const startBox = has ? at(o) : null;
          layer += renderCursor(o, place, startBox);
          geometry.set(`${scene.id}/${o.id}`, { info, place, screen: c.id, start: cursorPoint(place, startBox) });
        } else if (o.type === 'keys') fixed += renderKeys(o, true);
      }
      body += renderScreen(c, place, src, layer, fixed);
    }
    for (const c of comps) {
      if (c.type === 'edge' || c.type === 'screen' || onScreen(c)) continue;
      if (c.type === 'keys') { body += renderKeys(c, false); continue; }
      const r = RENDER[c.type];
      if (!r) throw new PipelineError('compile', `no renderer for component type "${c.type}"`);
      try { body += r(c, theme, W, H); }
      catch (e) { throw new PipelineError('compile', `component "${c.id}": ${e.message}`); }
    }
    if (spec.captions) scene.beats.forEach((b, i) => { body += `<div id="cap-${scene.id}-${i}" class="caption qa-solid" data-owner="caption" style="opacity:0">${rich(b.say, theme)}</div>`; });
    if (logoSrc) body += `<img class="brand-logo qa-solid" data-owner="brand-logo" src="${logoSrc}" alt="">`;
    scenesHtml += `<div id="scene-${scene.id}" class="scene clip" data-start="${start}" data-duration="${+(end - start).toFixed(3)}">${body}</div>\n`;
  }

  // intro/outro cards are their own clips at full output resolution (not inside a scaled scene)
  if (brand.intro) scenesHtml += `<div class="clip brand-clip" data-start="0" data-duration="${brand.intro.seconds}">${card('brand-intro', brand.intro, 1)}</div>\n`;
  if (brand.outro) {
    const os = +(timeline.beats.at(-1).end + 1.0).toFixed(3);
    scenesHtml += `<div class="clip brand-clip" data-start="${os}" data-duration="${+(timeline.total - os).toFixed(3)}">${card('brand-outro', brand.outro, 0)}</div>\n`;
  }

  scenesHtml = scaleStyleAttrs(scenesHtml, theme.canvas.scale || 1);

  let audio = '';
  for (const b of timeline.beats) {
    const name = `${b.scene}-${b.index + 1}.wav`;
    copyFileSync(b.audio, join(siteDir, 'assets', 'voice', name));
    audio += `<audio id="a-${b.scene}-${b.index + 1}" class="clip" src="assets/voice/${name}" data-start="${b.start}" data-duration="${b.duration}"></audio>\n`;
  }

  const S = theme.canvas.scale || 1;
  const tweenList = timeline.events.map(e =>
    `tl.to(${JSON.stringify(targetSelector(e.target))},{opacity:${e.kind === 'show' ? 1 : 0},duration:${timeline.fade},ease:"power1.out"},${e.t});`);
  // typed text appears letter by letter once its box has faded in
  for (const e of timeline.events) {
    const key = `${e.scene}/${e.target}`;
    if (e.kind !== 'show' || !typedIds.has(key)) continue;
    const n = Math.max(1, [...typedText.get(key)].length);
    const d = +Math.min(2.4, 0.07 * n + 0.2).toFixed(3);
    tweenList.push(`tl.fromTo(${JSON.stringify(`#c-${e.target}-text`)},{clipPath:"inset(0 100% 0 0)"},{clipPath:"inset(0 0% 0 0)",duration:${d},ease:"steps(${n})"},${+(e.t + timeline.fade * 0.6).toFixed(3)});`);
  }
  // zooms and cursor moves
  const fmtN = (v) => +(+v).toFixed(2);
  for (const m of timeline.motions || []) {
    const g = geometry.get(`${m.scene}/${m.target}`);
    if (!g) throw new PipelineError('compile', `${m.kind} on "${m.target}": no screen for it`);
    if (m.kind === 'zoom') {
      let z = { scale: 1, x: 0, y: 0 };
      if (!m.spec.all) {
        const r = resolveRef(g.info, refOf(m.spec));
        if (r.problem) throw new PipelineError('compile', `zoom: ${r.problem}`);
        z = zoomFor(g.place, r.box, m.spec.scale);
      }
      tweenList.push(`tl.to(${JSON.stringify(`#c-${m.target}-zoom`)},{x:${fmtN(z.x * S)},y:${fmtN(z.y * S)},scale:${z.scale},transformOrigin:"0 0",duration:${m.duration},ease:"power2.inOut"},${m.t});`);
    } else {
      const r = resolveRef(g.info, refOf(m.spec));
      if (r.problem) throw new PipelineError('compile', `move: ${r.problem}`);
      const p = cursorPoint(g.place, r.box);
      // a transform from where the cursor started (HyperFrames needs transforms for smooth motion)
      tweenList.push(`tl.to(${JSON.stringify(`#c-${m.target}`)},{x:${fmtN((p.x - g.start.x) * S)},y:${fmtN((p.y - g.start.y) * S)},duration:${m.duration},ease:"power2.inOut"},${m.t});`);
      if (m.spec.click) tweenList.push(`tl.fromTo(${JSON.stringify(`#c-${m.target}-click`)},{opacity:0.9,scale:0.25},{opacity:0,scale:1,duration:${timeline.clickSeconds},ease:"power1.out"},${+(m.t + m.duration).toFixed(3)});`);
    }
  }
  const tweens = tweenList.join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<link rel="stylesheet" href="vendor/katex.min.css" />
<script src="vendor/gsap.min.js"></script>
<style>${css(theme, { screens: spec.scenes.some(sc => sc.components.some(c => c.type === 'screen' || c.type === 'keys')) })}</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${timeline.total}" data-width="${theme.canvas.outWidth}" data-height="${theme.canvas.outHeight}">
${scenesHtml}${audio}</div>
<script>
const tl = gsap.timeline({ paused: true });
window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
${tweens}
${extraTweens.join('\n')}${extraTweens.length ? '\n' : ''}tl.to({}, { duration: 0.01 }, ${timeline.total - 0.05});
</script>
</body>
</html>
`;
  writeFileSync(join(siteDir, 'index.html'), html);
  writeFileSync(join(siteDir, 'hyperframes.json'), JSON.stringify({ $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json', paths: { assets: 'assets' }, media: { autoProxy: false } }, null, 2));
  writeFileSync(join(siteDir, 'meta.json'), JSON.stringify({ id: spec.video, name: spec.video, createdAt: '1970-01-01T00:00:00.000Z' }, null, 2));
  log('compile', `${timeline.events.length} animation events, ${timeline.beats.length} audio clips, ${timeline.total}s`);
  return { sceneWindows };
}
