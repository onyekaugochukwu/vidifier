// vidifier web UI. Views: #/ new, #/videos, #/job/<id>, #/settings, #/storage. Polls while a job runs.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ACTIVE = ['queued', 'writing', 'revising', 'checking', 'repairing', 'preflight', 'rendering'];
const LABEL = { queued: 'Queued', writing: 'Writing spec', revising: 'Making your change', checking: 'Checking', repairing: 'AI fixing problems', preflight: 'Preflight',
  review: 'Ready to review', rendering: 'Rendering', done: 'Done', failed: 'Failed' };
let timer = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const chip = (status) => `<span class="chip ${status === 'done' ? 'done' : status === 'failed' ? 'failed' : status === 'review' ? 'review' : 'active'}">${esc(LABEL[status] || status)}</span>`;
const when = (iso) => new Date(iso).toLocaleString();
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const bytes = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(0)} kB` : `${n} B`;
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), 4200);
}
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1400);
}

function showRenderer(r) {
  const el = $('#renderer'); if (!r) return;
  el.className = `renderer ${r.state}`;
  el.querySelector('span').textContent = r.state === 'busy' ? `renderer: ${r.mode} (${r.stage})` : `renderer: ${r.state}`;
}

// ---------- new ----------
const FORM_FIELDS = ['title', 'brief', 'audience', 'minutes', 'provider', 'facts', 'style'];
async function newView() {
  view.replaceChildren($('#tpl-new').content.cloneNode(true));
  const cfg = await api('/api/config');
  showRenderer(cfg.renderer);
  const form = $('#new-form');
  $('#provider').innerHTML = cfg.providers.map(p => `<option value="${p.id}" ${p.id === cfg.defaultProvider ? 'selected' : ''}>${esc(p.label)} · ${esc(p.model)}</option>`).join('');
  if (!cfg.providers.length) { $('#new-hint').textContent = 'No API key is configured, so only hand-written specs can be built.'; form.querySelector('button[type=submit]').disabled = true; $('#fill-form').disabled = true; }
  if (cfg.hasBrand) { $('#use-brand').checked = true; $('#brand-note').innerHTML = '<a href="#/settings">edit</a>'; }
  else { $('#use-brand').disabled = true; $('#brand-note').innerHTML = '(none yet: <a href="#/settings">set one up</a>)'; }
  $('#material-types').textContent = cfg.materialTypes.join(' ');
  $('#material-file').accept = cfg.materialTypes.join(',');

  // presets
  const presetSel = $('#preset');
  const fillPresets = (presets) => { presetSel.innerHTML = `<option value="">Presets…</option>` + presets.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join(''); presetSel._p = presets; };
  fillPresets(cfg.presets);
  presetSel.onchange = () => {
    const p = presetSel._p.find(x => x.id === presetSel.value); if (!p) return;
    const v = p.values;
    for (const k of ['audience', 'minutes', 'style', 'facts', 'provider']) if (v[k] !== undefined && form.elements[k]) form.elements[k].value = v[k];
    if (v.format) form.querySelector(`input[name=format][value=${v.format}]`).checked = true;
    for (const k of ['captions', 'review']) if (v[k] !== undefined) form.elements[k].checked = !!v[k];
    if (v.useBrand !== undefined && !$('#use-brand').disabled) $('#use-brand').checked = !!v.useBrand;
    toast(`Preset "${p.name}" applied`);
  };
  $('#save-preset').onclick = async () => {
    const name = prompt('Name for this preset (saves audience, length, style, facts, format, captions, brand kit and review settings):');
    if (!name) return;
    const f = new FormData(form);
    const values = { audience: f.get('audience'), minutes: Number(f.get('minutes')), style: f.get('style'), facts: f.get('facts'), provider: f.get('provider'),
      format: f.get('format'), captions: f.has('captions'), useBrand: f.has('useBrand'), review: f.has('review') };
    try { const r = await post('/api/presets', { name, values }); fillPresets(r.presets); presetSel.value = r.presets.find(p => p.name === name)?.id || ''; toast('Preset saved'); }
    catch (e) { toast(e.message, 'bad'); }
  };

  // material
  const mat = $('#material'), info = $('#material-info');
  const showInfo = () => { const n = mat.value.length; info.textContent = n ? `${n.toLocaleString()} characters${n > cfg.maxMaterialChars ? ` (only the first ${cfg.maxMaterialChars.toLocaleString()} are used)` : ''}` : ''; };
  mat.oninput = showInfo;
  $('#material-file').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    info.textContent = `Reading ${file.name}…`;
    try {
      const r = await api('/api/material', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) } });
      mat.value = (mat.value.trim() ? mat.value.trim() + '\n\n' : '') + r.text;
      showInfo(); if (r.truncated) toast(`${file.name} is long; only the first part is used`);
    } catch (err) { info.textContent = err.message; }
    e.target.value = '';
  };
  $('#fill-form').onclick = async (e) => {
    const btn = e.target; btn.disabled = true; $('#fill-hint').textContent = 'Asking the AI…';
    try {
      const r = await post('/api/brief-from-material', { material: mat.value, hint: $('#material-hint').value, provider: form.elements.provider.value });
      for (const [k, v] of Object.entries(r.fields)) if (form.elements[k] && FORM_FIELDS.includes(k)) form.elements[k].value = v;
      $('#fill-hint').textContent = 'Filled in. Check the fields below, then make the video.';
      form.elements.title.focus();
    } catch (err) { $('#fill-hint').textContent = err.message; }
    btn.disabled = false;
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form), b = Object.fromEntries(f.entries());
    b.captions = f.has('captions'); b.useBrand = f.has('useBrand'); b.review = f.has('review'); b.material = mat.value;
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true; $('#new-hint').textContent = 'Starting…';
    try { const job = await post('/api/jobs', b); location.hash = `#/job/${job.id}`; }
    catch (err) { $('#new-hint').textContent = err.message; btn.disabled = false; }
  };
  $('#manual-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), b = Object.fromEntries(f.entries());
    b.captions = f.has('captions');
    try { const job = await post('/api/jobs/manual', b); location.hash = `#/job/${job.id}`; }
    catch (err) { toast(err.message, 'bad'); }
  };
}

// ---------- list ----------
async function listView() {
  const { jobs, renderer } = await api('/api/jobs');
  showRenderer(renderer);
  view.innerHTML = `<h1>Videos</h1><p class="lead">${jobs.length} video${jobs.length === 1 ? '' : 's'}</p>` + (jobs.length
    ? `<div class="list">${jobs.map(j => `
        <a class="item" href="#/job/${j.id}">
          <span class="thumb ${j.format}">${j.thumb ? `<img src="/api/jobs/${j.id}/output?w=thumbnail" alt="" loading="lazy">` : ''}</span>
          <span><span class="t">${esc(j.title)}</span><br><span class="d">${when(j.createdAt)}${j.format === 'vertical' ? ' · vertical' : ''}${j.error ? ' · ' + esc(j.error.slice(0, 90)) : ''}</span></span>
          <span class="d">${j.outputs?.duration ? mmss(j.outputs.duration) : ''}</span>
          ${chip(j.status)}
        </a>`).join('')}</div>`
    : `<p class="empty">No videos yet. <a href="#/">Make one</a>.</p>`);
  if (jobs.some(j => ACTIVE.includes(j.status))) timer = setTimeout(route, 3000);
}

// ---------- job ----------
const STEPS = [['writing', 'Write spec'], ['checking', 'Check'], ['preflight', 'Preflight'], ['review', 'Review'], ['rendering', 'Render'], ['done', 'Done']];
function stepIndex(job) {
  const order = { queued: -1, writing: 0, revising: 0, checking: 1, repairing: 1, preflight: 2, review: 3, rendering: 4, done: 5 };
  if (job.status !== 'failed') return order[job.status];
  return order[job.failedStage] ?? { ai: 0, validate: 1, tex: 1, compute: 2, bind: 2, timeline: 2, compile: 2, qa: 2, tts: 2, render: 4, verify: 4 }[job.failedStage] ?? 1;
}
function stepNote(job, k) {
  const a = job.attempts;
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (k === 'writing') return pl(a.llmCalls, 'AI call');
  if (k === 'checking') return pl(a.specRepairs, 'fix').replace('fixs', 'fixes');
  if (k === 'preflight') return pl(a.preflightRounds, 'round');
  if (k === 'review') return job.brief?.review === false ? 'skipped' : job.status === 'review' ? 'waiting for you' : '';
  if (k === 'rendering') return pl(a.renders, 'run');
  return job.outputs?.duration ? `${mmss(job.outputs.duration)} video` : '';
}

let jobTab = 'events';
let diffSel = null;
async function jobView(id) {
  const { job, renderer } = await api(`/api/jobs/${id}`);
  showRenderer(renderer);
  const active = ACTIVE.includes(job.status);
  const out = job.outputs, u = job.usage, a = job.attempts;
  const file = (p) => `/api/jobs/${id}/file?p=${encodeURIComponent(p)}`;
  const outp = (w, dl) => `/api/jobs/${id}/output?w=${w}${dl ? '&download' : ''}`;
  const cur = stepIndex(job);
  const vertical = job.look?.format === 'vertical';
  const canChange = !active && job.files.spec;

  view.innerHTML = `
    <div class="jobhead">
      <div><h1>${esc(job.title)}</h1>
        <div class="meta">${when(job.createdAt)} · ${job.source === 'manual' ? 'hand-written spec' : `${esc(job.provider)} · ${esc(job.model || '')}`}
          · ${vertical ? 'vertical 9:16' : 'landscape 16:9'}${job.look?.brand ? ' · brand kit' : ''}${job.parentId ? ` · <a href="#/job/${job.parentId}">landscape original</a>` : ''}</div></div>
      <div>${chip(job.status)}</div>
    </div>
    <div class="steps">${STEPS.map(([k, l], i) => {
      const st = job.status === 'failed' && i === cur ? 'bad' : (i < cur || job.status === 'done') ? 'ok' : i === cur ? 'now' : '';
      return `<div class="step ${st}"><b>${l}</b>${stepNote(job, k)}</div>`; }).join('')}</div>
    ${job.status === 'failed' ? `<div class="card err"><b>${esc(job.error)}</b>${job.problems?.length ? `<ul>${job.problems.slice(0, 30).map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      <div class="btns"><button id="retry">Retry</button></div></div><br>` : ''}
    ${job.status === 'review' ? `<div class="card callout"><div><b>The storyboard is ready.</b> Check the narration and the frames below. Edit any beat's narration, ask for a change, or render it as it is.</div>
      <div class="btns"><button class="primary" id="approve">Render this video</button></div></div><br>` : ''}
    <div class="grid2">
      <div>
        ${out?.mp4 ? `<div class="card"><video controls preload="metadata" class="${vertical ? 'tall' : ''}" src="${outp('mp4')}" ${out.captionsVtt ? '' : ''}></video></div><br>` : ''}
        ${job.storyboard ? `<div class="card"><h3>Storyboard <span class="opt" id="sb-note"></span></h3><div id="storyboard" class="storyboard ${vertical ? 'tall' : ''}"><p class="hint">Loading…</p></div>
          <div class="actions sb-actions"><button id="save-narration" disabled>Save narration changes</button><span class="hint" id="sb-hint">Edits rebuild the storyboard without the AI. If an edit removes a word an animation waits for, the AI fixes that.</span></div></div><br>` : ''}
        ${canChange ? `<div class="card"><h3>Change it</h3>
          <form id="revise" class="form"><textarea name="instruction" rows="3" placeholder="e.g. slow down beat 3, say “cluster IP” instead of “virtual IP”, and drop the last diagram"></textarea>
          <div class="actions"><button type="submit">Make this change</button><span class="hint">One AI call (plus fixes if a check fails). You'll see the new storyboard before it renders; earlier versions stay under Versions.</span></div></form></div><br>` : ''}
        <div class="card">
          <div class="tabs"><button data-tab="events">Progress</button><button data-tab="versions">Versions${job.versions.length ? ` (${job.versions.length})` : ''}</button><button data-tab="spec">Spec</button><button data-tab="renderer">Renderer log</button></div>
          <div id="tab"></div>
        </div>
      </div>
      <div>
        ${job.summary ? `<div class="card"><h3>Summary</h3>${esc(job.summary)}</div><br>` : ''}
        ${out?.mp4 ? `<div class="card" id="publish"><h3>Ready to publish</h3><p class="hint">Loading…</p></div><br>` : ''}
        ${!vertical && canChange && job.source !== 'manual' ? `<div class="card"><h3>Vertical version</h3><p class="hint">Re-lays this video out for Shorts, Reels and TikTok (9:16) as a new video. One AI call.</p><div class="btns"><button id="make-vertical">Make a vertical version</button></div></div><br>` : ''}
        ${out?.contactSheet ? `<div class="card"><h3>Key frames</h3><img class="sheet" src="${outp('contactSheet')}" alt="contact sheet"></div><br>` : ''}
        <div class="card"><h3>Details</h3><dl class="stats">
          <dt>AI calls</dt><dd>${a.llmCalls} (${a.specRepairs} validation fixes${a.revisions ? `, ${a.revisions} change${a.revisions === 1 ? '' : 's'}` : ''})</dd>
          <dt>Tokens</dt><dd>${(u.total_tokens || 0).toLocaleString()} (${(u.prompt_tokens || 0).toLocaleString()} in / ${(u.completion_tokens || 0).toLocaleString()} out)</dd>
          <dt>Preflight</dt><dd>${a.preflightRounds} round(s)</dd>
          ${out?.seconds ? `<dt>Render time</dt><dd>${out.seconds} s</dd>` : ''}
          ${job.look?.voice ? `<dt>Voice</dt><dd>${esc(job.look.voice.name)} · ${job.look.voice.speed}×</dd>` : ''}
        </dl>
        <div class="btns">${job.files.spec ? `<a href="${file('spec/video.yaml')}" download>video.yaml</a>` : ''}${job.files.compute ? `<a href="${file('spec/compute.py')}" download>compute.py</a>` : ''}
          ${out?.verifyReport ? `<a href="${outp('verifyReport', 1)}">Verify report</a>` : ''}
          ${!active ? `<button class="danger" id="del">Delete</button>` : ''}</div></div>
      </div>
    </div>`;

  // ---- tabs ----
  const tab = $('#tab');
  const show = async (name) => {
    jobTab = name;
    $$('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    if (name === 'events') {
      tab.innerHTML = `<pre class="log">${job.events.map(e => `<span class="tm">${e.t.slice(11, 19)}</span> <span class="${e.kind}">${esc(e.msg)}</span>`).join('\n')}</pre>`;
      const pre = tab.querySelector('pre'); pre.scrollTop = pre.scrollHeight;
    } else if (name === 'renderer') {
      const txt = job.files.rendererLog ? await (await fetch(file('renderer.log'))).text() : 'Nothing yet.';
      tab.innerHTML = `<pre class="log">${esc(txt)}</pre>`; const pre = tab.querySelector('pre'); pre.scrollTop = pre.scrollHeight;
    } else if (name === 'versions') {
      await versionsTab(job, tab, file, active);
    } else {
      if (!job.files.spec) { tab.innerHTML = '<p class="hint">No spec yet.</p>'; return; }
      const yaml = await (await fetch(file('spec/video.yaml'))).text();
      const py = job.files.compute ? await (await fetch(file('spec/compute.py'))).text() : '';
      tab.innerHTML = `<form id="edit" class="form">
        <label>video.yaml<textarea name="yaml" rows="22" class="code">${esc(yaml)}</textarea></label>
        <label><span>compute.py <span class="opt">optional</span></span><textarea name="compute_py" rows="8" class="code">${esc(py)}</textarea></label>
        <div class="actions"><button type="submit" ${active ? 'disabled' : ''}>Rebuild from this spec</button><span class="hint">No AI is used for a rebuild.</span></div></form>`;
      $('#edit').onsubmit = async (e) => {
        e.preventDefault(); const f = Object.fromEntries(new FormData(e.target).entries());
        try { await post(`/api/jobs/${id}/rebuild`, f); jobTab = 'events'; route(); } catch (err) { toast(err.message, 'bad'); }
      };
    }
  };
  $$('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
  await show(jobTab === 'spec' && active ? 'events' : jobTab);

  // ---- storyboard ----
  if (job.storyboard) loadStoryboard(job, active);

  // ---- publish pack ----
  if (out?.mp4) {
    api(`/api/jobs/${id}/publish`).then(p => {
      $('#publish').innerHTML = `<h3>Ready to publish</h3>
        ${out.thumbnail ? `<img class="thumbnail ${vertical ? 'tall' : ''}" src="${outp('thumbnail')}" alt="thumbnail">` : ''}
        <div class="pub"><span class="k">Title</span><button class="small" data-copy="title">Copy</button></div><div class="pubtext">${esc(p.title)}</div>
        <div class="pub"><span class="k">Description</span><button class="small" data-copy="description">Copy</button></div><div class="pubtext pre">${esc(p.description)}</div>
        ${p.chapters ? `<div class="pub"><span class="k">Chapters</span><button class="small" data-copy="chapters">Copy</button></div><div class="pubtext pre">${esc(p.chapters)}</div>
          ${p.chaptersUsable ? '' : '<p class="hint">YouTube shows chapters only for 3 or more scenes of at least 10 seconds, so they are left out of the description.</p>'}` : ''}
        <div class="btns"><a href="/api/jobs/${id}/export" class="strong">Download everything (.zip)</a><a href="${outp('mp4', 1)}">MP4</a>
          ${out.captionsSrt ? `<a href="${outp('captionsSrt', 1)}">Captions .srt</a><a href="${outp('captionsVtt', 1)}">.vtt</a>` : ''}
          ${out.thumbnail ? `<a href="${outp('thumbnail', 1)}">Thumbnail</a>` : ''}</div>`;
      $$('[data-copy]', $('#publish')).forEach(b => b.onclick = () => copy(p[b.dataset.copy], b));
    }).catch(() => {});
  }

  $('#retry')?.addEventListener('click', async () => { await post(`/api/jobs/${id}/retry`); route(); });
  $('#approve')?.addEventListener('click', async (e) => { e.target.disabled = true; try { await post(`/api/jobs/${id}/approve`); route(); } catch (err) { toast(err.message, 'bad'); e.target.disabled = false; } });
  $('#make-vertical')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { const j = await post(`/api/jobs/${id}/vertical`); location.hash = `#/job/${j.id}`; } catch (err) { toast(err.message, 'bad'); e.target.disabled = false; }
  });
  $('#revise')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const instruction = e.target.elements.instruction.value.trim();
    if (!instruction) return;
    if (out?.mp4 && !confirm('This replaces the current video once the change is rendered. The current spec stays under Versions. Go ahead?')) return;
    try { await post(`/api/jobs/${id}/revise`, { instruction }); jobTab = 'events'; route(); } catch (err) { toast(err.message, 'bad'); }
  });
  $('#del')?.addEventListener('click', async () => { if (confirm('Delete this video and all its files?')) { await api(`/api/jobs/${id}`, { method: 'DELETE' }); location.hash = '#/videos'; } });
  if (active && jobTab !== 'spec') timer = setTimeout(route, 2000);
}

async function loadStoryboard(job, active) {
  const box = $('#storyboard');
  let sb;
  try { sb = await api(`/api/jobs/${job.id}/storyboard`); } catch { box.innerHTML = '<p class="hint">No storyboard yet.</p>'; return; }
  $('#sb-note').textContent = `${sb.beats.length} beats · ${mmss(sb.total)}`;
  const editable = !active;
  box.innerHTML = sb.beats.map(b => `
    <div class="beat">
      <img src="${b.frameUrl}" alt="beat ${b.n}" loading="lazy">
      <div class="bt">
        <div class="bm"><b>Beat ${b.n}</b> · ${mmss(b.start)}–${mmss(b.end)} · ${esc(b.sceneTitle)}</div>
        <textarea data-n="${b.n}" data-orig="${esc(b.say)}" rows="3" ${editable ? '' : 'disabled'}>${esc(b.say)}</textarea>
        <div class="shows">${b.shows.map(s => `<span title="appears when this word is said">“${esc(s.at)}”</span> → ${s.show.map(esc).join(', ')}`).join('<br>')}</div>
      </div>
    </div>`).join('');
  const save = $('#save-narration');
  if (!editable) { save.disabled = true; return; }
  const changed = () => $$('textarea[data-n]', box).filter(t => t.value.trim() !== t.dataset.orig);
  box.oninput = () => { const n = changed().length; save.disabled = !n; save.textContent = n ? `Save narration changes (${n})` : 'Save narration changes'; };
  save.onclick = async () => {
    const beats = changed().map(t => ({ n: Number(t.dataset.n), say: t.value.trim() }));
    save.disabled = true;
    try { await post(`/api/jobs/${job.id}/narration`, { beats }); jobTab = 'events'; route(); } catch (err) { toast(err.message, 'bad'); save.disabled = false; }
  };
}

// line diff (LCS); fine for specs of a few hundred lines
function diffLines(a, b) {
  const A = a.split('\n'), B = b.split('\n'), n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push([' ', A[i]]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push(['-', A[i++]]);
    else out.push(['+', B[j++]]);
  }
  while (i < n) out.push(['-', A[i++]]);
  while (j < m) out.push(['+', B[j++]]);
  return out;
}
function renderDiff(d) {
  // show changes with 2 lines of context; fold long unchanged stretches
  const keep = d.map((x, k) => x[0] !== ' ' || d.slice(Math.max(0, k - 2), k + 3).some(y => y[0] !== ' '));
  let html = '', folded = 0;
  d.forEach((x, k) => {
    if (!keep[k]) { folded++; return; }
    if (folded) { html += `<div class="fold">… ${folded} unchanged line${folded === 1 ? '' : 's'}</div>`; folded = 0; }
    html += `<div class="dl ${x[0] === '+' ? 'add' : x[0] === '-' ? 'del' : ''}"><i>${x[0]}</i>${esc(x[1]) || ' '}</div>`;
  });
  if (folded) html += `<div class="fold">… ${folded} unchanged line${folded === 1 ? '' : 's'}</div>`;
  return html || '<p class="hint">No differences.</p>';
}
async function versionsTab(job, tab, file, active) {
  const v = job.versions;
  if (!v.length) { tab.innerHTML = '<p class="hint">A version is saved each time a spec passes the checks.</p>'; return; }
  if (!diffSel || diffSel.job !== job.id || diffSel.b > v.length) diffSel = { job: job.id, a: Math.max(1, v.length - 1), b: v.length };
  const opts = (sel) => v.map(x => `<option value="${x.n}" ${x.n === sel ? 'selected' : ''}>v${x.n} · ${esc(x.label.slice(0, 60))}</option>`).join('');
  tab.innerHTML = `<ol class="versions">${v.map(x => `<li><b>v${x.n}</b> ${esc(x.label)} <span class="hint">${when(x.at)}</span></li>`).join('')}</ol>
    ${v.length > 1 ? `<div class="diffbar">Compare <select id="va">${opts(diffSel.a)}</select> with <select id="vb">${opts(diffSel.b)}</select></div><div class="diff" id="diff"></div>` : ''}
    <div class="actions"><select id="restore-v">${opts(v.length)}</select><button id="restore" ${active ? 'disabled' : ''}>Rebuild from this version</button><span class="hint">No AI is used.</span></div>`;
  const draw = async () => {
    if (v.length < 2) return;
    diffSel.a = Number($('#va').value); diffSel.b = Number($('#vb').value);
    const [ta, tb] = await Promise.all([v[diffSel.a - 1], v[diffSel.b - 1]].map(x => fetch(file(x.yaml)).then(r => r.text())));
    $('#diff').innerHTML = renderDiff(diffLines(ta, tb));
  };
  if (v.length > 1) { $('#va').onchange = draw; $('#vb').onchange = draw; await draw(); }
  $('#restore').onclick = async () => {
    const x = v[Number($('#restore-v').value) - 1];
    const yaml = await (await fetch(file(x.yaml))).text();
    const py = x.py ? await (await fetch(file(x.py))).text() : '';
    try { await post(`/api/jobs/${job.id}/rebuild`, { yaml, compute_py: py }); jobTab = 'events'; route(); } catch (err) { toast(err.message, 'bad'); }
  };
}

// ---------- settings ----------
async function settingsView() {
  const [s, cfg] = await Promise.all([api('/api/settings'), api('/api/config')]);
  showRenderer(cfg.renderer);
  const b = s.brand;
  const voiceOpts = Object.entries(s.voices).map(([k, l]) => `<option value="${k}" ${k === s.voice.name ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const pronRow = (p = { term: '', say: '' }) => `<div class="prow"><input class="term" placeholder="kubectl" value="${esc(p.term)}"><input class="say" placeholder="cube control" value="${esc(p.say)}"><button class="small play" title="Hear it">▶</button><button class="small rm" title="Remove">✕</button></div>`;
  view.innerHTML = `
    <h1>Voice &amp; brand</h1><p class="lead">These apply to every new video. Each video keeps the settings it was made with.</p>
    <div class="grid2 even">
      <div>
        <div class="card"><h3>Narration voice</h3>
          <div class="form">
            <label>Voice<select id="voice">${voiceOpts}</select></label>
            <label><span>Speed <span class="opt" id="speed-v">${s.voice.speed}×</span></span><input type="range" id="speed" min="0.75" max="1.3" step="0.05" value="${s.voice.speed}"></label>
            <div class="actions"><button id="play-voice">▶ Play a sample</button><button class="primary" id="save-voice">Save voice</button></div>
            <audio id="player" hidden></audio>
          </div>
        </div><br>
        <div class="card"><h3>Pronunciations</h3>
          <p class="hint">How the voice should say words it gets wrong. Only the sound changes: captions and on-screen text keep the written word. A word matches whole and in any case; it can't contain . , ; : ! or ?</p>
          <div class="prow head"><span>Written</span><span>Say it as</span></div>
          <div id="prons">${(s.pronunciations.length ? s.pronunciations : [{ term: '', say: '' }]).map(pronRow).join('')}</div>
          <div class="actions"><button id="add-pron">+ Add a word</button><button class="primary" id="save-pron">Save pronunciations</button></div>
        </div>
      </div>
      <div>
        <div class="card"><h3>Brand kit</h3>
          <p class="hint">Used when "Use my brand kit" is ticked on a new video. Leave anything empty to keep the default.</p>
          <div class="form">
            <div class="row2">
              <label>Accent colour<span class="color"><input type="color" id="accent-c" value="${b.accent || '#f2b43c'}"><input id="accent" placeholder="#f2b43c (default)" value="${esc(b.accent)}"></span></label>
              <label>Background<span class="color"><input type="color" id="bg-c" value="${b.background || '#1b1b1e'}"><input id="bg" placeholder="#1b1b1e (default)" value="${esc(b.background)}"></span></label>
            </div>
            <div class="brandpreview" id="bpreview"><div class="bp-title">Explainer title</div><div class="bp-node">Node</div><div class="bp-acc">accent</div></div>
            <label><span>Logo <span class="opt">PNG, JPEG, WebP or SVG, under 2 MB; shown top-right and on the intro/outro cards</span></span>
              <span class="logo-row">${b.logo ? `<img src="/api/settings/logo?v=${Date.now()}" alt="logo" class="logo-prev">` : '<span class="hint">No logo</span>'}
              <label class="filebtn">${b.logo ? 'Replace…' : 'Upload…'}<input type="file" id="logo" accept=".png,.jpg,.jpeg,.webp,.svg" hidden></label>${b.logo ? '<button class="small danger" id="rm-logo">Remove</button>' : ''}</span>
            </label>
            <div class="row2">
              <label><span>Intro card title <span class="opt">optional</span></span><input id="intro-t" maxlength="60" value="${esc(b.intro.title)}" placeholder="Kubernetes in 5 minutes"></label>
              <label>Intro subtitle<input id="intro-s" maxlength="90" value="${esc(b.intro.subtitle)}" placeholder="Episode 3"></label>
              <label><span>Outro card title <span class="opt">optional</span></span><input id="outro-t" maxlength="60" value="${esc(b.outro.title)}" placeholder="Thanks for watching"></label>
              <label>Outro subtitle<input id="outro-s" maxlength="90" value="${esc(b.outro.subtitle)}" placeholder="Next: Services"></label>
            </div>
            <div class="actions"><button class="primary" id="save-brand">Save brand kit</button></div>
          </div>
        </div><br>
        <div class="card"><h3>Presets</h3>
          ${s.presets.length ? `<ul class="presetlist">${s.presets.map(p => `<li><span><b>${esc(p.name)}</b><br><span class="hint">${esc([p.values.audience, p.values.minutes && `${p.values.minutes} min`, p.values.format, p.values.captions && 'captions', p.values.useBrand && 'brand kit'].filter(Boolean).join(' · '))}</span></span><button class="small danger" data-del="${p.id}">Delete</button></li>`).join('')}</ul>`
            : '<p class="hint">Save one from the New video page with "Save as preset".</p>'}
        </div>
      </div>
    </div>`;

  // voice
  const player = $('#player');
  const play = async (body, btn) => {
    const old = btn.textContent; btn.disabled = true; btn.textContent = '…';
    try { const r = await post('/api/voice-sample', body); player.src = r.url; await player.play(); }
    catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false; btn.textContent = old;
  };
  $('#speed').oninput = (e) => { $('#speed-v').textContent = `${e.target.value}×`; };
  $('#play-voice').onclick = (e) => play({ voice: $('#voice').value, speed: Number($('#speed').value) }, e.target);
  $('#save-voice').onclick = async () => {
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ voice: { name: $('#voice').value, speed: Number($('#speed').value) } }) }); toast('Voice saved'); } catch (e) { toast(e.message, 'bad'); }
  };
  // pronunciations
  const prons = $('#prons');
  $('#add-pron').onclick = () => { prons.insertAdjacentHTML('beforeend', pronRow()); prons.lastElementChild.querySelector('input').focus(); };
  prons.onclick = (e) => {
    const row = e.target.closest('.prow'); if (!row) return;
    if (e.target.classList.contains('rm')) row.remove();
    if (e.target.classList.contains('play')) {
      const term = row.querySelector('.term').value.trim(); if (!term) return;
      play({ voice: $('#voice').value, speed: Number($('#speed').value), term, say: row.querySelector('.say').value.trim() }, e.target);
    }
  };
  $('#save-pron').onclick = async () => {
    const list = $$('.prow:not(.head)', prons).map(r => ({ term: r.querySelector('.term').value, say: r.querySelector('.say').value }));
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ pronunciations: list }) }); toast('Pronunciations saved'); } catch (e) { toast(e.message, 'bad'); }
  };
  // brand
  const sync = (c, t) => { $(c).oninput = () => { $(t).value = $(c).value; preview(); }; $(t).oninput = () => { if (/^#[0-9a-f]{6}$/i.test($(t).value)) $(c).value = $(t).value; preview(); }; };
  const preview = () => {
    const acc = /^#[0-9a-f]{6}$/i.test($('#accent').value) ? $('#accent').value : '#f2b43c', bg = /^#[0-9a-f]{6}$/i.test($('#bg').value) ? $('#bg').value : '#1b1b1e';
    const p = $('#bpreview'); p.style.background = bg; p.style.setProperty('--acc', acc);
  };
  sync('#accent-c', '#accent'); sync('#bg-c', '#bg'); preview();
  $('#logo').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { await api('/api/settings/logo', { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } }); toast('Logo saved'); route(); } catch (err) { toast(err.message, 'bad'); }
  };
  $('#rm-logo')?.addEventListener('click', async () => { await api('/api/settings/logo', { method: 'DELETE' }); route(); });
  $('#save-brand').onclick = async () => {
    const brand = { accent: $('#accent').value.trim(), background: $('#bg').value.trim(),
      intro: { title: $('#intro-t').value, subtitle: $('#intro-s').value }, outro: { title: $('#outro-t').value, subtitle: $('#outro-s').value } };
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ brand }) }); toast('Brand kit saved'); } catch (e) { toast(e.message, 'bad'); }
  };
  $$('[data-del]').forEach(btn => btn.onclick = async () => { await api(`/api/presets/${btn.dataset.del}`, { method: 'DELETE' }); route(); });
}

// ---------- storage ----------
async function storageView() {
  const [u, cfg] = await Promise.all([api('/api/storage'), api('/api/config')]);
  showRenderer(cfg.renderer);
  const used = u.disk.total - u.disk.free, pct = Math.round(used / u.disk.total * 100);
  view.innerHTML = `
    <h1>Storage</h1><p class="lead">Everything lives in the <code>vidifier-data</code> Docker volume.</p>
    <div class="card"><div class="diskbar"><span style="width:${pct}%"></span></div>
      <div class="diskline"><span><b>${bytes(u.disk.free)}</b> free of ${bytes(u.disk.total)}</span><span class="hint">${pct}% of the disk used</span></div>
      <dl class="stats wide">
        <dt>Videos</dt><dd>${bytes(u.jobsTotal)} in ${u.jobs.length} video${u.jobs.length === 1 ? '' : 's'}</dd>
        <dt>Working files</dt><dd>${bytes(u.removable)} can be cleaned up (previews, frames, build files of finished videos)</dd>
        <dt>Render cache</dt><dd>${bytes(u.cache)} (narration and data; refills when needed)</dd>
      </dl>
      <div class="btns">
        <button id="clean" ${u.removable ? '' : 'disabled'}>Clean up working files</button>
        <button id="clear-cache" ${u.cache ? '' : 'disabled'}>Clear render cache</button>
        <a href="/api/storage/backup">Download backup</a><a href="/api/storage/backup?videos=0">Backup without videos</a>
      </div>
      <p class="hint">Clean-up keeps each video, its captions, thumbnail, storyboard and key frames. A backup includes settings, specs, AI logs and (optionally) videos, with restore steps inside.</p>
    </div><br>
    <div class="card"><h3>By video</h3>
      <table class="tbl"><thead><tr><th>Video</th><th>Status</th><th>Size</th><th>Removable</th></tr></thead>
      <tbody>${u.jobs.map(j => `<tr><td><a href="#/job/${j.id}">${esc(j.title)}</a></td><td>${chip(j.status)}</td><td>${bytes(j.total)}</td><td>${j.removable ? bytes(j.removable) : '–'}</td></tr>`).join('')}</tbody></table>
    </div>`;
  $('#clean').onclick = async (e) => { e.target.disabled = true; const r = await post('/api/storage/clean'); toast(`Freed ${bytes(r.freed)}`); route(); };
  $('#clear-cache').onclick = async (e) => {
    e.target.disabled = true;
    try { const r = await post('/api/storage/clear-cache'); toast(`Freed ${bytes(r.freed)}`); } catch (err) { toast(err.message, 'bad'); }
    route();
  };
}

// ---------- router ----------
async function route() {
  clearTimeout(timer);
  const h = location.hash || '#/';
  const nav = h.startsWith('#/videos') || h.startsWith('#/job/') ? 'videos' : h.startsWith('#/settings') ? 'settings' : h.startsWith('#/storage') ? 'storage' : 'new';
  $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
  try {
    if (h.startsWith('#/job/')) await jobView(h.slice(6));
    else if (h.startsWith('#/videos')) await listView();
    else if (h.startsWith('#/settings')) await settingsView();
    else if (h.startsWith('#/storage')) await storageView();
    else await newView();
  } catch (e) { view.innerHTML = `<div class="card err"><b>${esc(e.message)}</b></div>`; }
}
window.addEventListener('hashchange', () => { jobTab = 'events'; route(); });
route();
