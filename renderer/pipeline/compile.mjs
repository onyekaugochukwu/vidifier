// Stage 5: compile spec + timeline into a HyperFrames site. Deterministic string building only.
import { cpSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import { RENDER, renderEdges, css, withDefaults, rich, scaleStyleAttrs } from '../components/index.mjs';
import { autoLayout } from '../components/layout.mjs';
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
  const sceneWindows = {};
  for (const scene of spec.scenes) {
    const beats = timeline.beats.filter(b => b.scene === scene.id);
    const start = scene === spec.scenes[0] ? 0 : +(beats[0].start - 0.3).toFixed(3);
    const end = scene === spec.scenes.at(-1) ? timeline.total : +(beats.at(-1).end + 0.4).toFixed(3);
    sceneWindows[scene.id] = { start, end };

    const comps = autoLayout(scene, scene.components.map(withDefaults), { vertical: !!theme.vertical });
    const nodes = new Map(comps.filter(c => /node$/.test(c.type)).map(c => [c.id, c]));
    let body = renderEdges(comps.filter(c => c.type === 'edge'), nodes, theme, W, H);
    for (const c of comps) {
      if (c.type === 'edge') continue;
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

  const tweens = timeline.events.map(e =>
    `tl.to(${JSON.stringify(targetSelector(e.target))},{opacity:${e.kind === 'show' ? 1 : 0},duration:${timeline.fade},ease:"power1.out"},${e.t});`).join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<link rel="stylesheet" href="vendor/katex.min.css" />
<script src="vendor/gsap.min.js"></script>
<style>${css(theme)}</style>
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
