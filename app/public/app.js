// vidifier web UI. Views: #/ new, #/videos, #/job/<id>, #/settings, #/ai-keys, #/people, #/storage, #/account,
// and before signing in: the sign-in form and #/welcome/<token> (set a password). Polls while a job runs.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ACTIVE = ['queued', 'writing', 'revising', 'checking', 'repairing', 'preflight', 'rendering'];
const LABEL = { queued: 'Queued', writing: 'Writing spec', revising: 'Making your change', checking: 'Checking', repairing: 'AI fixing problems', preflight: 'Preflight',
  review: 'Ready to review', rendering: 'Rendering', done: 'Done', failed: 'Failed' };
let timer = null;
let ME = null;           // the signed-in person (from /api/me)

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.signIn && ME) { ME = null; signInView(); throw new Error('Please sign in again.'); }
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
  if (!cfg.providers.length) { $('#new-hint').innerHTML = ME?.admin ? 'No AI key yet. <a href="#/ai-keys">Add one on the AI keys page</a>. Until then, only hand-written specs can be built.' : 'No AI key yet. Ask an admin to add one. Until then, only hand-written specs can be built.'; form.querySelector('button[type=submit]').disabled = true; $('#fill-form').disabled = true; }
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

  const screens = setupScreens(cfg, form);

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form), b = Object.fromEntries(f.entries());
    b.captions = f.has('captions'); b.useBrand = f.has('useBrand'); b.review = f.has('review'); b.material = mat.value;
    if (b.kind === 'walkthrough') {
      if (screens.busy()) { $('#new-hint').textContent = 'Wait for the screenshots to finish uploading.'; return; }
      b.screens = screens.list();
      if (!b.screens.length) { $('#new-hint').textContent = 'Add at least one screenshot of the software.'; $('#screens-box [data-r=drop]').focus(); return; }
    }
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

// ---------- screenshots (walkthrough videos) ----------
const PLACEHOLDER = {
  concept: { title: 'How a request reaches a Kubernetes Pod', brief: 'Follow one HTTP request from the browser through DNS, the load balancer, Ingress, the Service and kube-proxy to a Pod, and back. Make clear that the load balancer and Ingress are separate layers.' },
  walkthrough: { title: 'Summarise sales with a PivotTable in Excel', brief: 'Show how to turn the monthly sales table into a summary by region: select the data, open Insert, choose PivotTable, then drag Region to Rows and Sales to Values. Point out the shortcut for selecting the table.' },
};
const regionSlug = (s) => String(s).trim().replace(/[^A-Za-z0-9 _.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60);

function setupScreens(cfg, form) {
  const box = $('#screens-box');
  const kindChanged = () => {
    const kind = form.elements.kind.value;
    box.hidden = kind !== 'walkthrough';
    form.elements.title.placeholder = PLACEHOLDER[kind].title;
    form.elements.brief.placeholder = PLACEHOLDER[kind].brief;
  };
  for (const r of $$('input[name=kind]')) r.onchange = kindChanged;
  kindChanged();
  return mountScreens(box, cfg);
}

/**
 * The screenshot list: add (file, drop, paste), replace, reorder, remove, notes and regions.
 * `initial` holds a finished video's screenshots ({keep, url, width, height, words, app, note, regions}).
 */
function mountScreens(box, cfg, initial = [], onChange = () => {}) {
  box.replaceChildren($('#tpl-screens').content.cloneNode(true));
  const r = (n) => box.querySelector(`[data-r=${n}]`);
  const listEl = r('list'), drop = r('drop'), replaceInput = r('replace');
  r('max').textContent = cfg.maxScreens;
  let shots = initial.map(s => ({ ...s })), uploading = 0, replacing = -1;

  const meta = (s) => {
    const n = Object.keys(s.regions).length;
    const read = s.ocr === 'ok' ? `${s.words.length} word${s.words.length === 1 ? '' : 's'} of text read` : `<span class="warn">text not read: ${esc(s.ocr)}</span>`;
    const tag = s.keep ? '' : s.replaces ? ' · <span class="tag">replaces the earlier one</span>' : initial.length ? ' · <span class="tag">new</span>' : '';
    return `${s.width}×${s.height} · ${read} · ${n ? `${n} region${n === 1 ? '' : 's'}: ${Object.keys(s.regions).map(esc).join(', ')}` : 'no regions'}${tag}`;
  };
  const draw = () => {
    listEl.innerHTML = shots.map((s, i) => s.pending ? `<li class="shot pending"><div class="thumb"><span class="spin"></span></div><div class="shot-body"><b>${esc(s.name)}</b><p class="hint">Uploading and reading the text…</p></div></li>`
      : `<li class="shot" data-i="${i}">
        <button type="button" class="thumb" data-a="regions" title="Mark regions"><img src="${s.url}" alt="Screenshot ${i + 1}"><span class="n">${i + 1}</span></button>
        <div class="shot-body">
          <label>App or window title <input data-f="app" value="${esc(s.app)}" maxlength="60" placeholder="e.g. Excel: sales.xlsx"></label>
          <label><span>What happens on this screen <span class="opt">helps the AI</span></span><textarea data-f="note" rows="2" maxlength="1000" placeholder="e.g. Click Insert, then PivotTable. The Create PivotTable box opens.">${esc(s.note)}</textarea></label>
          <div class="shot-foot"><span class="hint">${meta(s)}</span>
            <span class="btns"><button type="button" class="small" data-a="regions">Mark regions…</button><button type="button" class="small" data-a="replace">Replace…</button><button type="button" class="small" data-a="up" ${i ? '' : 'disabled'} aria-label="Move up">↑</button><button type="button" class="small" data-a="down" ${i < shots.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button><button type="button" class="small danger" data-a="remove">Remove</button></span></div>
        </div></li>`).join('');
    drop.classList.toggle('compact', shots.length > 0);
    onChange();
  };
  listEl.oninput = (e) => {
    const li = e.target.closest('.shot'), f = e.target.dataset.f;
    if (li && f) { shots[+li.dataset.i][f] = e.target.value; onChange(); }
  };
  listEl.onclick = (e) => {
    const btn = e.target.closest('[data-a]'), li = e.target.closest('.shot'); if (!btn || !li) return;
    const i = +li.dataset.i, a = btn.dataset.a;
    if (a === 'remove') shots.splice(i, 1);
    if (a === 'up' && i > 0) [shots[i - 1], shots[i]] = [shots[i], shots[i - 1]];
    if (a === 'down' && i < shots.length - 1) [shots[i + 1], shots[i]] = [shots[i], shots[i + 1]];
    if (a === 'replace') { replacing = i; replaceInput.click(); return; }
    if (a === 'regions') return regionEditor(shots[i], i, draw);
    draw();
  };

  async function upload(file, slot) {
    uploading++; draw();
    try {
      const res = await api('/api/screens', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(slot.name) } });
      Object.assign(slot, res, { pending: false, upload: res.id, regions: {} });
      if (res.ocr !== 'ok') toast(`The text on ${slot.name} could not be read. You can still mark regions by hand.`, 'bad');
      return true;
    } catch (err) { toast(err.message, 'bad'); return false; }
    finally { uploading--; }
  }
  const usable = (f) => /^image\/(png|jpeg|webp)$/.test(f.type) && (f.size <= cfg.maxScreenMB * 1048576 || (toast(`${f.name} is larger than ${cfg.maxScreenMB} MB`, 'bad'), false));
  async function add(files) {
    files = [...files].filter(f => /^image\/(png|jpeg|webp)$/.test(f.type));
    if (!files.length) return toast('Use PNG, JPEG or WebP screenshots', 'bad');
    const room = cfg.maxScreens - shots.length;
    if (files.length > room) toast(`Only ${cfg.maxScreens} screenshots per video; ${files.length - room} not added`, 'bad');
    for (const file of files.slice(0, Math.max(0, room)).filter(usable)) {
      const prevApp = [...shots].reverse().find(s => !s.pending && s.app)?.app || '';
      const slot = { pending: true, name: file.name || 'pasted screenshot', app: prevApp, note: '' };
      shots.push(slot);
      if (!await upload(file, slot)) shots.splice(shots.indexOf(slot), 1);
      draw();
    }
  }
  replaceInput.onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    const old = shots[replacing]; if (!file || !old || !usable(file)) return;
    // keeps the title and note; the regions too when the new screenshot is the same size (same window, same layout)
    const slot = { pending: true, name: file.name || 'pasted screenshot', app: old.app, note: old.note, replaces: old.keep || old.replaces || null };
    shots[replacing] = slot;
    if (!await upload(file, slot)) shots[shots.indexOf(slot)] = old;
    else if (slot.width === old.width && slot.height === old.height && Object.keys(old.regions || {}).length) {
      slot.regions = { ...old.regions };
      toast('Same size as before, so its regions were kept. Check them with Mark regions…');
    }
    draw();
  };
  r('files').onchange = (e) => { add(e.target.files); e.target.value = ''; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); };
  // paste a screenshot anywhere on the page while the list is showing
  const onPaste = (e) => {
    if (box.hidden || !document.body.contains(box) || document.querySelector('dialog[open]')) return;
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); add(files); }
  };
  document.addEventListener('paste', onPaste);
  window.addEventListener('hashchange', () => document.removeEventListener('paste', onPaste), { once: true });
  draw();

  return {
    busy: () => uploading > 0,
    list: () => shots.filter(s => !s.pending).map(s => s.keep ? { keep: s.keep, app: s.app, note: s.note, regions: s.regions }
      : { upload: s.upload, app: s.app, note: s.note, regions: s.regions, ...(s.replaces ? { replaces: s.replaces } : {}) }),
    /** True when screenshots were added, replaced, moved or removed (not just notes or regions). */
    structural: () => shots.length !== initial.length || shots.some((s, i) => s.keep !== initial[i].keep),
  };
}

/** Change a finished walkthrough's screenshots, then let the AI update the video (or just save notes and regions). */
async function editScreens(job) {
  const card = $('#shots-card');
  card.innerHTML = '<p class="hint">Loading…</p>';
  const [cfg, { screens }] = await Promise.all([api('/api/config'), api(`/api/jobs/${job.id}/screens`)]);
  card.innerHTML = `<h3>Change screenshots</h3>
    <p class="hint">Add, replace, reorder or remove screenshots, or change their notes and regions. Replacing keeps a screenshot's place in the video. Your earlier versions keep their own screenshots.</p>
    <section class="screens" id="shots-edit"></section>
    <form class="form" id="shots-form">
      <label><span>Anything else to change? <span class="opt">optional</span></span><textarea name="instruction" rows="2" maxlength="2000" placeholder="e.g. the new screenshot shows the Values box: add a step that drags Sales into it"></textarea></label>
      <div class="actions wrap"><button type="submit" class="primary">Update the video</button><button type="button" id="shots-save">Save notes and regions only</button><button type="button" id="shots-cancel">Cancel</button>
        <span class="hint" id="shots-hint">The AI is told exactly what changed. You'll see the new storyboard before it renders.</span></div>
    </form>`;
  let ed = null;
  ed = mountScreens($('#shots-edit'), cfg, screens, () => { const b = $('#shots-save'); if (b && ed) b.disabled = ed.structural(); });
  $('#shots-save').disabled = false;
  const send = async (update) => {
    if (ed.busy()) return ($('#shots-hint').textContent = 'Wait for the screenshots to finish uploading.');
    const list = ed.list();
    if (!list.length) return ($('#shots-hint').textContent = 'A walkthrough needs at least one screenshot.');
    $$('#shots-form button').forEach(b => { b.disabled = true; });
    try {
      await api(`/api/jobs/${job.id}/screens`, { method: 'PUT', body: JSON.stringify({ screens: list, update, instruction: $('#shots-form').elements.instruction.value }) });
      toast(update ? 'Updating the video with the new screenshots' : 'Saved');
      route();
    } catch (err) { $('#shots-hint').textContent = err.message; $$('#shots-form button').forEach(b => { b.disabled = false; }); $('#shots-save').disabled = ed.structural(); }
  };
  $('#shots-form').onsubmit = (e) => { e.preventDefault(); send(true); };
  $('#shots-save').onclick = () => send(false);
  $('#shots-cancel').onclick = () => route();
}

/** Draw and name boxes on a screenshot, or turn text found on it into a region. Edits shot.regions in place. */
function regionEditor(shot, index, onClose) {
  document.body.append($('#tpl-regions').content.cloneNode(true));
  const dlg = $('#regions-dlg'), img = $('#rd-img'), svg = $('#rd-svg'), nameEl = $('#rd-name');
  const W = shot.width, H = shot.height, NS = 'http://www.w3.org/2000/svg';
  $('#rd-title').textContent = `Mark regions on screenshot ${index + 1}`;
  $('#rd-count').textContent = `(${shot.words.length} words)`;
  img.src = shot.url;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  let sel = null, picked = new Set(), dragging = null, editing = null;

  const el = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.append(e); return e; };
  const union = (boxes) => { const x1 = Math.min(...boxes.map(b => b[0])), y1 = Math.min(...boxes.map(b => b[1])); return [x1, y1, Math.max(...boxes.map(b => b[0] + b[2])) - x1, Math.max(...boxes.map(b => b[1] + b[3])) - y1]; };
  const toImg = (e) => { const r = svg.getBoundingClientRect(); return [Math.round((e.clientX - r.left) * W / r.width), Math.round((e.clientY - r.top) * H / r.height)]; };
  const stroke = Math.max(2, Math.round(W / 640));

  function render() {
    svg.replaceChildren();
    if ($('#rd-words').checked) shot.words.forEach((w, i) => {
      const r = el('rect', { x: w.box[0] - 2, y: w.box[1] - 2, width: w.box[2] + 4, height: w.box[3] + 4, class: `word${picked.has(i) ? ' on' : ''}`, 'data-w': i, 'stroke-width': stroke });
      el('title', {}, r).textContent = w.text;
    });
    for (const [n, b] of Object.entries(shot.regions)) {
      el('rect', { x: b[0], y: b[1], width: b[2], height: b[3], class: `region${editing === n ? ' editing' : ''}`, 'stroke-width': stroke * 1.5 });
      const t = el('text', { x: b[0] + 4, y: Math.max(b[1] - 6, 14 * W / 1000), class: 'rlabel', 'font-size': Math.round(14 * W / 1000) });
      t.textContent = n;
    }
    if (sel) el('rect', { x: sel[0], y: sel[1], width: sel[2], height: sel[3], class: 'sel', 'stroke-width': stroke * 1.5 });
    nameEl.disabled = $('#rd-save').disabled = $('#rd-clear').disabled = !sel;
    $('#rd-n').textContent = `(${Object.keys(shot.regions).length})`;
    $('#rd-list').innerHTML = Object.entries(shot.regions).map(([n, b]) => `<li data-n="${esc(n)}"><b>${esc(n)}</b> <span class="opt">${b[2]}×${b[3]} at ${b[0]},${b[1]}</span>
      <span class="btns"><button type="button" class="small" data-r="edit">Redraw</button><button type="button" class="small danger" data-r="del">Delete</button></span></li>`).join('') || '<li class="hint">None yet.</li>';
  }
  const select = (box, suggest) => {
    sel = box;
    if (!editing && !nameEl.value && suggest) nameEl.value = regionSlug(suggest).toLowerCase().replace(/\s+/g, '-');
    render(); nameEl.focus();
  };

  svg.onpointerdown = (e) => {
    const w = e.target.dataset?.w;
    if (w !== undefined) {   // a word: pick it (shift adds), and the selection is the box around the picked words
      const i = +w;
      if (!e.shiftKey) picked = new Set([i]); else picked.has(i) ? picked.delete(i) : picked.add(i);
      if (!picked.size) { sel = null; return render(); }
      const ws = [...picked].map(k => shot.words[k]);
      return select(union(ws.map(x => x.box)).map((v, k) => k < 2 ? Math.max(0, v - 4) : v + 8), ws.map(x => x.text).join(' '));
    }
    const p = toImg(e); dragging = { x: p[0], y: p[1] }; picked.clear();
    svg.setPointerCapture(e.pointerId);
  };
  svg.onpointermove = (e) => {
    if (!dragging) return;
    const [x, y] = toImg(e);
    sel = [Math.max(0, Math.min(x, dragging.x)), Math.max(0, Math.min(y, dragging.y)), Math.abs(x - dragging.x), Math.abs(y - dragging.y)];
    render();
  };
  svg.onpointerup = () => {
    if (!dragging) return; dragging = null;
    if (!sel || sel[2] < 6 || sel[3] < 6) { sel = null; return render(); }
    sel = [sel[0], sel[1], Math.min(sel[2], W - sel[0]), Math.min(sel[3], H - sel[1])];
    select(sel);
  };
  $('#rd-form').onsubmit = (e) => {
    e.preventDefault();
    const n = regionSlug(nameEl.value);
    if (!n) return toast('Give the region a name', 'bad');
    if (shot.regions[n] && editing !== n && !confirm(`Replace the region "${n}"?`)) return;
    if (editing && editing !== n) delete shot.regions[editing];
    shot.regions[n] = sel; sel = null; editing = null; picked.clear(); nameEl.value = '';
    render();
  };
  $('#rd-clear').onclick = () => { sel = null; editing = null; picked.clear(); nameEl.value = ''; render(); };
  $('#rd-list').onclick = (e) => {
    const b = e.target.closest('[data-r]'), n = e.target.closest('li')?.dataset.n; if (!b || !n) return;
    if (b.dataset.r === 'del') { delete shot.regions[n]; if (editing === n) editing = null; }
    if (b.dataset.r === 'edit') { editing = n; sel = shot.regions[n]; nameEl.value = n; }
    render();
  };
  $('#rd-words').onchange = render;
  const close = () => { dlg.close(); dlg.remove(); onClose(); };
  $('#rd-done').onclick = close;
  dlg.oncancel = (e) => { e.preventDefault(); close(); };
  render();
  dlg.showModal();
}

// ---------- list ----------
let listMine = false;
async function listView() {
  const { jobs: all, renderer } = await api('/api/jobs');
  showRenderer(renderer);
  const jobs = listMine ? all.filter(j => j.mine) : all;
  view.innerHTML = `<div class="titlebar"><div><h1>Videos</h1><p class="lead">${jobs.length} video${jobs.length === 1 ? '' : 's'}</p></div>
      ${ME?.local ? '' : `<div class="seg" role="group" aria-label="Show"><button type="button" data-mine="1" aria-pressed="${listMine}">Mine</button><button type="button" data-mine="0" aria-pressed="${!listMine}">Everyone's</button></div>`}</div>` + (jobs.length
    ? `<div class="list">${jobs.map(j => `
        <a class="item" href="#/job/${j.id}">
          <span class="thumb ${j.format}">${j.thumb ? `<img src="/api/jobs/${j.id}/output?w=thumbnail" alt="" loading="lazy">` : ''}</span>
          <span><span class="t">${esc(j.title)}</span><br><span class="d">${when(j.createdAt)}${j.format === 'vertical' ? ' · vertical' : ''}${madeBy(j)}${j.error ? ' · ' + esc(j.error.slice(0, 90)) : ''}</span></span>
          <span class="d">${j.outputs?.duration ? mmss(j.outputs.duration) : ''}</span>
          ${chip(j.status)}
        </a>`).join('')}</div>`
    : `<p class="empty">${listMine && all.length ? 'You haven\'t made any videos yet.' : 'No videos yet.'} <a href="#/">Make one</a>.</p>`);
  $$('[data-mine]').forEach(b => b.onclick = () => { listMine = b.dataset.mine === '1'; route(); });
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
  const mayEdit = job.canChange;
  const canChange = !active && job.files.spec && mayEdit;

  view.innerHTML = `
    <div class="jobhead">
      <div><h1>${esc(job.title)}</h1>
        <div class="meta">${when(job.createdAt)} · ${job.source === 'manual' ? 'hand-written spec' : `${esc(job.provider)} · ${esc(job.model || '')}`}
          · ${vertical ? 'vertical 9:16' : 'landscape 16:9'}${job.look?.brand ? ' · brand kit' : ''}${madeBy(job)}${job.parentId ? ` · <a href="#/job/${job.parentId}">landscape original</a>` : ''}</div></div>
      <div>${chip(job.status)}</div>
    </div>
    <div class="steps">${STEPS.map(([k, l], i) => {
      const st = job.status === 'failed' && i === cur ? 'bad' : (i < cur || job.status === 'done') ? 'ok' : i === cur ? 'now' : '';
      return `<div class="step ${st}"><b>${l}</b>${stepNote(job, k)}</div>`; }).join('')}</div>
    ${job.status === 'failed' ? `<div class="card err"><b>${esc(job.error)}</b>${job.problems?.length ? `<ul>${job.problems.slice(0, 30).map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      ${mayEdit ? '<div class="btns"><button id="retry">Retry</button></div>' : ''}</div><br>` : ''}
    ${job.status === 'review' ? (mayEdit ? `<div class="card callout"><div><b>The storyboard is ready.</b> Check the narration and the frames below. Edit any beat's narration, ask for a change, or render it as it is.</div>
      <div class="btns"><button class="primary" id="approve">Render this video</button></div></div><br>` : `<div class="card callout"><div><b>The storyboard is ready.</b> ${esc(job.ownerName || 'An admin')} checks it before it renders.</div></div><br>`) : ''}
    <div class="grid2">
      <div>
        ${out?.mp4 ? `<div class="card"><video controls preload="metadata" class="${vertical ? 'tall' : ''}" src="${outp('mp4')}" ${out.captionsVtt ? '' : ''}></video></div><br>` : ''}
        ${job.storyboard ? `<div class="card"><h3>Storyboard <span class="opt" id="sb-note"></span></h3><div id="storyboard" class="storyboard ${vertical ? 'tall' : ''}"><p class="hint">Loading…</p></div>
          ${mayEdit ? `<div class="actions sb-actions"><button id="save-narration" disabled>Save narration changes</button><span class="hint" id="sb-hint">Edits rebuild the storyboard without the AI. If an edit removes a word an animation waits for, the AI fixes that.</span></div>` : ''}</div><br>` : ''}
        ${canChange ? `<div class="card"><h3>Change it</h3>
          <form id="revise" class="form"><textarea name="instruction" rows="3" placeholder="${job.screens?.length ? 'e.g. zoom in on the Values box in beat 4, number the steps, and add the Ctrl+T shortcut' : 'e.g. slow down beat 3, say “cluster IP” instead of “virtual IP”, and drop the last diagram'}"></textarea>
          <div class="actions"><button type="submit">Make this change</button><span class="hint">One AI call (plus fixes if a check fails). You'll see the new storyboard before it renders; earlier versions stay under Versions.</span></div></form></div><br>` : ''}
        ${job.screens?.length ? `<div class="card" id="shots-card"><h3>Screenshots <span class="opt">${job.screens.length}</span></h3>
          <div class="job-shots">${job.screens.map((sc, i) => `<a href="${sc.url}" target="_blank" title="${esc(sc.note || sc.image)}"><img src="${sc.url}" alt="Screenshot ${i + 1}" loading="lazy"><span>${i + 1}${sc.app ? ` · ${esc(sc.app)}` : ''}</span></a>`).join('')}</div>
          ${canChange ? `<div class="btns"><button id="edit-shots">Change screenshots…</button></div>` : ''}</div><br>` : ''}
        <div class="card">
          <div class="tabs"><button data-tab="events">Progress</button><button data-tab="versions">Versions${job.versions.length ? ` (${job.versions.length})` : ''}</button><button data-tab="spec">Spec</button><button data-tab="renderer">Renderer log</button></div>
          <div id="tab"></div>
        </div>
      </div>
      <div>
        ${job.summary ? `<div class="card"><h3>Summary</h3>${esc(job.summary)}</div><br>` : ''}
        ${out?.mp4 ? `<div class="card" id="publish"><h3>Ready to publish</h3><p class="hint">Loading…</p></div><br>` : ''}
        ${!vertical && !active && job.files.spec && job.source !== 'manual' ? `<div class="card"><h3>Vertical version</h3><p class="hint">Re-lays this video out for Shorts, Reels and TikTok (9:16) as a new video. One AI call.</p><div class="btns"><button id="make-vertical">Make a vertical version</button></div></div><br>` : ''}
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
          ${!active && mayEdit ? `<button class="danger" id="del">Delete</button>` : ''}</div></div>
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
      await versionsTab(job, tab, file, active || !mayEdit);
    } else {
      if (!job.files.spec) { tab.innerHTML = '<p class="hint">No spec yet.</p>'; return; }
      const yaml = await (await fetch(file('spec/video.yaml'))).text();
      const py = job.files.compute ? await (await fetch(file('spec/compute.py'))).text() : '';
      tab.innerHTML = `<form id="edit" class="form">
        <label>video.yaml<textarea name="yaml" rows="22" class="code">${esc(yaml)}</textarea></label>
        <label><span>compute.py <span class="opt">optional</span></span><textarea name="compute_py" rows="8" class="code">${esc(py)}</textarea></label>
        ${mayEdit ? `<div class="actions"><button type="submit" ${active ? 'disabled' : ''}>Rebuild from this spec</button><span class="hint">No AI is used for a rebuild.</span></div>` : ''}</form>`;
      $('#edit').onsubmit = async (e) => {
        e.preventDefault(); const f = Object.fromEntries(new FormData(e.target).entries());
        try { await post(`/api/jobs/${id}/rebuild`, f); jobTab = 'events'; route(); } catch (err) { toast(err.message, 'bad'); }
      };
    }
  };
  $$('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
  await show(jobTab === 'spec' && active ? 'events' : jobTab);

  // ---- storyboard ----
  if (job.storyboard) loadStoryboard(job, active || !mayEdit);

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
  if ($('#edit-shots')) $('#edit-shots').onclick = () => editScreens(job);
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
        <div class="shows">${b.shows.map(s => `<span title="happens when this word is said">“${esc(s.at)}”</span> → ${[
          s.show?.length ? s.show.map(esc).join(', ') : '', s.hide?.length ? `hide ${s.hide.map(esc).join(', ')}` : '', s.zoom ? esc(s.zoom) : '', s.move ? esc(s.move) : '',
        ].filter(Boolean).join(' · ')}`).join('<br>')}</div>
      </div>
    </div>`).join('');
  const save = $('#save-narration');
  if (!editable) { if (save) save.disabled = true; return; }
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

// ---------- people, themes, signing in ----------
const madeBy = (j) => ME?.local || !j.ownerName ? '' : ` · made by ${j.mine ? 'you' : esc(j.ownerName)}`;
const initials = (s) => String(s || '?').split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const lightMedia = matchMedia('(prefers-color-scheme: light)');
function applyTheme(pref) {
  pref = ['light', 'dark'].includes(pref) ? pref : 'system';
  try { localStorage.setItem('vdf-theme', pref); } catch { /* private mode */ }
  document.documentElement.dataset.theme = pref === 'system' ? (lightMedia.matches ? 'light' : 'dark') : pref;
  $$('input[name=theme]').forEach(r => { r.checked = r.value === pref; });
}
lightMedia.addEventListener('change', () => applyTheme(ME?.theme || localStorage.getItem('vdf-theme')));
async function chooseTheme(pref) {
  applyTheme(pref);
  if (ME && !ME.local) { ME.theme = pref; try { await api('/api/account', { method: 'PUT', body: JSON.stringify({ theme: pref }) }); } catch { /* kept on this device anyway */ } }
}
function showChrome() {
  $('#top').hidden = false;
  $$('[data-admin]').forEach(a => { a.hidden = !ME.admin; });
  $('#acct-initials').textContent = initials(ME.name || ME.email);
  $('#acct-name').textContent = ME.name || ME.email || ME.username;
  $('#acct-link').hidden = !!ME.local; $('#sign-out').hidden = !!ME.local;
  applyTheme(ME.theme);
}
$$('input[name=theme]').forEach(r => r.onchange = () => chooseTheme(r.value));
$('#sign-out').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); ME = null; location.hash = '#/'; signInView(); };
document.addEventListener('click', (e) => { const d = $('#acct'); if (d.open && !d.contains(e.target)) d.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#acct').open) { $('#acct').open = false; $('#acct summary').focus(); } });

async function boot() {
  try {
    const res = await fetch('/api/me');
    if (res.status === 401) return signInView();
    ME = (await res.json()).user;
  } catch { view.innerHTML = '<div class="card err"><b>Can\'t reach vidifier. Is it running?</b></div>'; return; }
  showChrome();
  route();
}

function authShell(inner) {
  $('#top').hidden = true; clearTimeout(timer);
  view.innerHTML = `<div class="auth"><div class="auth-head"><div class="brand big">vidifier</div>${inner}</div>`;
}
function signInView(note = '') {
  authShell(`<h1>Sign in to make videos</h1></div>
    <form class="card form" id="signin" novalidate>
      <label>Email or username<input name="login" autocomplete="username" required autofocus></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="notice err" id="signin-err" role="alert" ${note ? '' : 'hidden'}>${esc(note)}</div>
      <button type="submit" class="primary big">Sign in</button>
    </form>
    <p class="hint center">Forgot your password? Ask an admin for a new sign-in link.</p>`);
  $('#signin').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries()), btn = e.target.querySelector('button'), err = $('#signin-err');
    btn.disabled = true; err.hidden = true;
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      ME = d.user; showChrome(); route();
    } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; e.target.elements.password.select(); }
  };
}
async function welcomeView(tok) {
  const r = await fetch(`/api/welcome/${encodeURIComponent(tok)}`), d = await r.json().catch(() => ({}));
  if (!r.ok) { authShell(`<h1>This link doesn't work</h1></div><div class="card"><p>${esc(d.error || 'It may have expired.')}</p><p><a href="#/">Go to sign in</a></p></div>`); return; }
  authShell(`<h1>${d.reset ? 'Choose a new password' : `Welcome, ${esc(d.name)}`}</h1><p class="hint">You'll sign in as <b>${esc(d.email)}</b>.</p></div>
    <form class="card form" id="welcome">
      <label><span>New password <span class="opt">at least 12 characters</span></span><input name="password" type="password" autocomplete="new-password" minlength="12" required autofocus></label>
      <label>Type it again<input name="again" type="password" autocomplete="new-password" required></label>
      <div class="notice err" id="welcome-err" role="alert" hidden></div>
      <button type="submit" class="primary big">Save and sign in</button>
    </form>`);
  $('#welcome').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target.elements, err = $('#welcome-err'); err.hidden = true;
    if (f.password.value !== f.again.value) { err.textContent = 'The two passwords are different.'; err.hidden = false; return; }
    const r2 = await fetch(`/api/welcome/${encodeURIComponent(tok)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: f.password.value }) });
    const d2 = await r2.json().catch(() => ({}));
    if (!r2.ok) { err.textContent = d2.error; err.hidden = false; return; }
    ME = d2.user; history.replaceState(null, '', '#/'); showChrome(); route();
  };
}

const ROLE_NOTE = { admin: 'Admin', maker: 'Maker' };
const chipFor = (u) => u.disabled ? '<span class="chip">Turned off</span>' : u.role === 'admin' ? '<span class="chip active">Admin</span>' : '<span class="chip review">Maker</span>';
const linkBox = (link, who) => `<div class="linkbox"><p class="hint">Send this link to ${esc(who)}. They choose their own password. It works once, for 3 days.</p>
  <div class="linkrow"><code>${esc(link)}</code><button type="button" class="small" data-copy-link="${esc(link)}">Copy</button></div></div>`;
const wireCopy = (root) => $$('[data-copy-link]', root).forEach(b => b.onclick = () => copy(b.dataset.copyLink, b));
async function peopleView() {
  const { users, me } = await api('/api/users');
  view.innerHTML = `
    <div class="split">
      <section class="grow">
        <h1>People</h1><p class="lead">Everyone here has their own sign-in. Admins also manage people, AI keys and storage.</p>
        <div class="card flush"><div class="scrollx"><table class="tbl people">
          <thead><tr><th>Name</th><th>Role</th><th>Last signed in</th><th><span class="sr">Actions</span></th></tr></thead>
          <tbody>${users.map(u => `<tr class="${u.disabled ? 'off' : ''}">
            <td><b>${esc(u.name)}</b>${u.id === me ? ' <span class="hint">(you)</span>' : ''}<br><span class="hint">${esc(u.email || u.username)}</span></td>
            <td>${chipFor(u)}</td>
            <td class="hint">${u.lastSignIn ? when(u.lastSignIn) : u.hasPassword ? 'Not yet' : 'Hasn\'t set a password yet'}</td>
            <td class="right">${`<button type="button" class="small" data-edit="${u.id}">Edit</button>`}</td></tr>
            <tr class="editrow" id="edit-${u.id}" hidden><td colspan="4"></td></tr>`).join('')}</tbody></table></div></div>
        <dl class="roles"><dt>Maker</dt><dd>makes and edits their own videos, and changes voice and brand settings.</dd>
          <dt>Admin</dt><dd>everything a maker can do, for every video, plus people, AI keys and storage.</dd>
          <dt>Turned off</dt><dd>can't sign in. Their videos stay.</dd></dl>
      </section>
      <aside class="card side">
        <h2>Add a person</h2>
        <form class="form" id="add-person">
          <label>Name<input name="name" required maxlength="80"></label>
          <label>Email<input name="email" type="email" required></label>
          <fieldset class="radios"><legend>Role</legend><label><input type="radio" name="role" value="maker" checked> Maker</label><label><input type="radio" name="role" value="admin"> Admin</label></fieldset>
          <button type="submit" class="primary">Add and make a sign-in link</button>
        </form>
        <div id="new-link"></div>
      </aside>
    </div>`;
  $('#add-person').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    try {
      const r = await post('/api/users', f);
      e.target.reset();
      await peopleView();
      $('#new-link').innerHTML = linkBox(r.link, r.user.name); wireCopy($('#new-link'));
      toast(`${r.user.name} added`);
    } catch (err) { toast(err.message, 'bad'); }
  };
  $$('[data-edit]').forEach(b => b.onclick = () => {
    const u = users.find(x => x.id === b.dataset.edit), row = $(`#edit-${u.id}`), cell = row.firstElementChild;
    if (!row.hidden) { row.hidden = true; return; }
    $$('.editrow').forEach(r => { r.hidden = true; });
    row.hidden = false;
    cell.innerHTML = `<form class="form editform">
      <div class="row3"><label>Name<input name="name" value="${esc(u.name)}" required></label>
        <label>Email<input name="email" type="email" value="${esc(u.email)}" ${u.username ? '' : 'required'}></label>
        <label>Role<select name="role"><option value="maker" ${u.role === 'maker' ? 'selected' : ''}>Maker</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></label></div>
      ${u.username ? `<p class="hint">Signs in with the username <b>${esc(u.username)}</b>${u.email ? ' or the email' : ''}.</p>` : ''}
      <label class="check"><input type="checkbox" name="disabled" ${u.disabled ? 'checked' : ''} ${u.id === me ? 'disabled' : ''}> Turned off (can't sign in; their videos stay)</label>
      <div class="actions wrap"><button type="submit" class="primary">Save</button><button type="button" data-link>Make a new sign-in link</button><button type="button" data-cancel>Cancel</button></div>
      <div data-linkbox></div></form>`;
    const form = cell.querySelector('form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      try { await api(`/api/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ name: f.get('name'), email: f.get('email'), role: f.get('role'), disabled: f.has('disabled') }) }); toast('Saved'); peopleView(); }
      catch (err) { toast(err.message, 'bad'); }
    };
    form.querySelector('[data-cancel]').onclick = () => { row.hidden = true; };
    form.querySelector('[data-link]').onclick = async () => {
      if (u.hasPassword && !confirm(`Make a new sign-in link for ${u.name}? Their current password keeps working until they use it.`)) return;
      try { const r = await post(`/api/users/${u.id}/link`); const box = form.querySelector('[data-linkbox]'); box.innerHTML = linkBox(r.link, u.name); wireCopy(box); }
      catch (err) { toast(err.message, 'bad'); }
    };
    form.elements.name.focus();
  });
}

async function aiKeysView() {
  const st = await api('/api/ai-keys');
  const ago = (iso) => iso ? `Tested ${when(iso)}` : '';
  const card = (p) => {
    const isDefault = p.id === st.defaultProvider && p.source;
    const badge = !p.source ? '<span class="chip">No key</span>' : p.source === 'env' ? '<span class="chip review">From the server file</span>' : p.ok === false ? '<span class="chip failed">Not working</span>' : '<span class="chip done">Working</span>';
    return `<section class="card keycard" data-p="${p.id}">
      <div class="keyhead"><h2>${esc(p.label)}</h2>${badge}${isDefault ? '<span class="chip active">Default</span>' : ''}<span class="hint push">${esc(ago(p.testedAt))}</span></div>
      ${p.source ? `<div class="row2">
          <div class="fake-field"><span>Key</span><code>${p.id === 'openai' ? 'sk-' : ''}••••••••••••${esc(p.last4)}</code></div>
          <label>Model<input name="model" value="${esc(p.model)}" list="models-${p.id}" placeholder="${esc(p.envModel)}"><datalist id="models-${p.id}"></datalist></label></div>
        <div class="actions wrap"><button type="button" data-test>Test it</button><button type="button" data-replace>Replace key</button>${p.source === 'saved' ? '<button type="button" class="danger" data-remove>Remove</button>' : ''}<button type="button" data-save-model hidden>Save model</button></div>
        <form class="form" data-new hidden><label>Paste the new key<input name="key" type="password" autocomplete="off" required></label>
          <div class="actions"><button type="submit" class="primary">Save and test</button><button type="button" data-cancel>Cancel</button></div></form>`
      : `<form class="form" data-new><label>Paste your key<input name="key" type="password" autocomplete="off" placeholder="sk-…" required></label>
          <div class="actions wrap"><button type="submit" class="primary">Save and test</button><span class="hint">A key that doesn't work isn't saved.</span></div></form>`}
    </section>`;
  };
  const withKey = st.providers.filter(p => p.source);
  view.innerHTML = `<section class="narrow">
    <h1>AI keys</h1><p class="lead">Paste a key here and it works straight away, with no restart. After saving, only its last 4 characters are ever shown again.</p>
    ${st.providers.map(card).join('<br>')}<br>
    ${withKey.length > 1 ? `<section class="card"><label class="form">Use this AI unless a video says otherwise<select id="default-ai">${withKey.map(p => `<option value="${p.id}" ${p.id === st.defaultProvider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label></section><br>` : ''}
    <p class="hint">Only admins see this page. Keys are kept encrypted on your server and are never sent to anyone's browser. A key in the <code>.env</code> file keeps working, and shows here as "From the server file" until you replace it here.</p></section>`;
  const models = (id, list) => { const dl = $(`#models-${id}`); if (dl) dl.innerHTML = list.map(m => `<option value="${esc(m)}">`).join(''); };
  $$('.keycard').forEach(c => {
    const id = c.dataset.p, newForm = c.querySelector('[data-new]');
    newForm.onsubmit = async (e) => {
      e.preventDefault(); const btn = newForm.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Testing…';
      try { const r = await api(`/api/ai-keys/${id}`, { method: 'PUT', body: JSON.stringify({ key: newForm.elements.key.value }) }); toast('Key saved and working'); await aiKeysView(); models(id, r.models || []); }
      catch (err) { toast(err.message, 'bad'); btn.disabled = false; btn.textContent = 'Save and test'; }
    };
    c.querySelector('[data-replace]')?.addEventListener('click', () => { newForm.hidden = false; newForm.elements.key.focus(); });
    c.querySelector('[data-cancel]')?.addEventListener('click', () => { newForm.hidden = true; });
    c.querySelector('[data-remove]')?.addEventListener('click', async () => {
      if (!confirm('Remove this key? New videos can\'t use this AI until a key is added again.')) return;
      try { await api(`/api/ai-keys/${id}`, { method: 'DELETE' }); aiKeysView(); } catch (err) { toast(err.message, 'bad'); }
    });
    c.querySelector('[data-test]')?.addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Testing…';
      try { const r = await post(`/api/ai-keys/${id}/test`); toast('The key works'); await aiKeysView(); models(id, r.models || []); }
      catch (err) { toast(err.message, 'bad'); aiKeysView(); }
    });
    const model = c.querySelector('input[name=model]'), saveModel = c.querySelector('[data-save-model]');
    if (model) {
      model.oninput = () => { saveModel.hidden = false; };
      saveModel.onclick = async () => { try { await api(`/api/ai-keys/${id}/model`, { method: 'PUT', body: JSON.stringify({ model: model.value }) }); toast('Model saved'); aiKeysView(); } catch (err) { toast(err.message, 'bad'); } };
    }
  });
  $('#default-ai')?.addEventListener('change', async (e) => { try { await api('/api/ai-keys/default', { method: 'PUT', body: JSON.stringify({ provider: e.target.value }) }); toast('Saved'); aiKeysView(); } catch (err) { toast(err.message, 'bad'); } });
}

async function accountView() {
  if (ME.local) { view.innerHTML = '<h1>My account</h1><p class="lead">There are no accounts while ALLOW_NO_AUTH is on.</p>'; return; }
  const a = await api('/api/account');
  view.innerHTML = `<section class="narrow">
    <h1>My account</h1><p class="lead">${esc(ME.email || ME.username)} · ${ROLE_NOTE[ME.role]}</p>
    <section class="card"><h2>Name and theme</h2>
      <form class="form" id="profile"><div class="row2"><label>Name<input name="name" value="${esc(ME.name)}" required maxlength="80"></label>
        <fieldset class="radios inline"><legend>Theme</legend>${['system', 'light', 'dark'].map(t => `<label><input type="radio" name="t" value="${t}" ${ME.theme === t ? 'checked' : ''}> ${t[0].toUpperCase() + t.slice(1)}</label>`).join('')}</fieldset></div>
        <div class="actions"><button type="submit">Save name</button><span class="hint">System follows your device's light or dark setting.</span></div></form></section><br>
    <section class="card"><h2>Change password</h2>
      <form class="form" id="pw"><div class="row2"><label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
        <label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" placeholder="At least 12 characters" required></label></div>
        <div class="actions"><button type="submit">Change password</button><span class="hint">This signs you out on your other devices.</span></div></form></section><br>
    <section class="card"><h2>Script keys</h2>
      <p class="hint">For scripts such as the course video maker. A script key makes videos as you, but can't sign in to this website or change people, AI keys or storage.</p>
      <div id="newkey"></div>
      <div class="keys">${a.keys.length ? a.keys.map(k => `<div class="keyrow"><span><b>${esc(k.name)}</b><br><span class="hint"><code>vdf_••••${esc(k.last4)}</code> · ${k.lastUsed ? `last used ${when(k.lastUsed)}` : 'never used'}</span></span><button type="button" class="small danger" data-revoke="${k.id}">Revoke</button></div>`).join('') : '<p class="hint">No keys yet.</p>'}</div>
      <form class="form" id="mkkey"><div class="row-end"><label>Name for a new key<input name="name" placeholder="Course videos" maxlength="60"></label><button type="submit">Make a key</button></div></form></section><br>
    <section class="card"><div class="row-end"><div><h2>Signed in on ${a.sessions} device${a.sessions === 1 ? '' : 's'}</h2><p class="hint">You stay signed in for 30 days on each device.</p></div>
      <div class="actions wrap"><button type="button" id="everywhere">Sign out everywhere</button><button type="button" id="signout2">Sign out</button></div></div></section></section>`;
  $('#profile').onsubmit = async (e) => { e.preventDefault(); try { const r = await api('/api/account', { method: 'PUT', body: JSON.stringify({ name: e.target.elements.name.value }) }); ME = r.user; showChrome(); toast('Saved'); } catch (err) { toast(err.message, 'bad'); } };
  $$('input[name=t]').forEach(r => r.onchange = () => chooseTheme(r.value));
  $('#pw').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target.elements;
    try { await post('/api/account/password', { current: f.current.value, password: f.password.value }); e.target.reset(); toast('Password changed'); accountView(); } catch (err) { toast(err.message, 'bad'); }
  };
  $('#mkkey').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await post('/api/account/keys', { name: e.target.elements.name.value });
      await accountView();
      $('#newkey').innerHTML = `<div class="linkbox"><p class="hint"><b>Copy this key now.</b> It won't be shown again.</p><div class="linkrow"><code>${esc(r.secret)}</code><button type="button" class="small" data-copy-link="${esc(r.secret)}">Copy</button></div></div>`;
      wireCopy($('#newkey'));
    } catch (err) { toast(err.message, 'bad'); }
  };
  $$('[data-revoke]').forEach(b => b.onclick = async () => { if (!confirm('Revoke this key? Scripts using it stop working.')) return; await api(`/api/account/keys/${b.dataset.revoke}`, { method: 'DELETE' }); accountView(); });
  $('#everywhere').onclick = async () => { if (!confirm('Sign out on every device, including this one?')) return; await post('/api/account/sign-out-everywhere'); ME = null; signInView(); };
  $('#signout2').onclick = () => $('#sign-out').click();
}

// ---------- router ----------
async function route() {
  clearTimeout(timer);
  const h = location.hash || '#/';
  if (h.startsWith('#/welcome/')) return welcomeView(h.slice(10));
  if (!ME) return boot();
  $('#acct').open = false;
  const nav = h.startsWith('#/videos') || h.startsWith('#/job/') ? 'videos' : ['settings', 'storage', 'people', 'ai-keys', 'account'].find(k => h.startsWith(`#/${k}`)) || 'new';
  $$('[data-nav]').forEach(a => { a.classList.toggle('on', a.dataset.nav === nav); if (a.classList.contains('on')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  try {
    if (['#/people', '#/ai-keys', '#/storage'].some(x => h.startsWith(x)) && !ME.admin) throw new Error('Only an admin can open this page.');
    if (h.startsWith('#/job/')) await jobView(h.slice(6));
    else if (h.startsWith('#/people')) await peopleView();
    else if (h.startsWith('#/ai-keys')) await aiKeysView();
    else if (h.startsWith('#/account')) await accountView();
    else if (h.startsWith('#/videos')) await listView();
    else if (h.startsWith('#/settings')) await settingsView();
    else if (h.startsWith('#/storage')) await storageView();
    else await newView();
  } catch (e) { view.innerHTML = `<div class="card err"><b>${esc(e.message)}</b></div>`; }
}
window.addEventListener('hashchange', () => { jobTab = 'events'; route(); });
route();
