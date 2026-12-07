// vidifier web UI: three views (#/ new, #/videos, #/job/<id>), polling while a job runs.
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ACTIVE = ['queued', 'writing', 'checking', 'repairing', 'preflight', 'rendering'];
const LABEL = { queued: 'Queued', writing: 'Writing spec', checking: 'Checking', repairing: 'AI fixing problems', preflight: 'Preflight', rendering: 'Rendering', done: 'Done', failed: 'Failed' };
let timer = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const chip = (status) => `<span class="chip ${status === 'done' ? 'done' : status === 'failed' ? 'failed' : 'active'}">${esc(LABEL[status] || status)}</span>`;
const when = (iso) => new Date(iso).toLocaleString();

function showRenderer(r) {
  const el = $('#renderer'); if (!r) return;
  el.className = `renderer ${r.state}`;
  el.querySelector('span').textContent = r.state === 'busy' ? `renderer: ${r.mode} (${r.stage})` : `renderer: ${r.state}`;
}

// ---------- new ----------
async function newView() {
  view.replaceChildren($('#tpl-new').content.cloneNode(true));
  const cfg = await api('/api/config');
  showRenderer(cfg.renderer);
  const sel = $('#provider');
  sel.innerHTML = cfg.providers.map(p => `<option value="${p.id}" ${p.id === cfg.defaultProvider ? 'selected' : ''}>${esc(p.label)} · ${esc(p.model)}</option>`).join('');
  if (!cfg.providers.length) { $('#new-hint').textContent = 'No API key is configured, so only hand-written specs can be built.'; $('#new-form button').disabled = true; }

  $('#new-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), b = Object.fromEntries(f.entries());
    b.captions = f.has('captions');
    const btn = e.target.querySelector('button'); btn.disabled = true; $('#new-hint').textContent = 'Starting…';
    try { const job = await api('/api/jobs', { method: 'POST', body: JSON.stringify(b) }); location.hash = `#/job/${job.id}`; }
    catch (err) { $('#new-hint').textContent = err.message; btn.disabled = false; }
  };
  $('#manual-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target), b = Object.fromEntries(f.entries());
    b.captions = f.has('captions');
    try { const job = await api('/api/jobs/manual', { method: 'POST', body: JSON.stringify(b) }); location.hash = `#/job/${job.id}`; }
    catch (err) { alert(err.message); }
  };
}

// ---------- list ----------
async function listView() {
  const { jobs, renderer } = await api('/api/jobs');
  showRenderer(renderer);
  view.innerHTML = `<h1>Videos</h1><p class="lead">${jobs.length} video${jobs.length === 1 ? '' : 's'}</p>` + (jobs.length
    ? `<div class="list">${jobs.map(j => `
        <a class="item" href="#/job/${j.id}">
          <span><span class="t">${esc(j.title)}</span><br><span class="d">${when(j.createdAt)}${j.error ? ' · ' + esc(j.error.slice(0, 90)) : ''}</span></span>
          <span class="d">${j.outputs?.duration ? Math.round(j.outputs.duration) + ' s' : ''}</span>
          ${chip(j.status)}
        </a>`).join('')}</div>`
    : `<p class="empty">No videos yet. <a href="#/">Make one</a>.</p>`);
  if (jobs.some(j => ACTIVE.includes(j.status))) timer = setTimeout(route, 3000);
}

// ---------- job ----------
const STEPS = [['writing', 'Write spec'], ['checking', 'Check'], ['preflight', 'Preflight'], ['rendering', 'Render'], ['done', 'Done']];
function stepState(job, key, i) {
  const order = { queued: -1, writing: 0, checking: 1, repairing: 1, preflight: 2, rendering: 3, done: 4 };
  const cur = job.status === 'failed' ? (order[job.failedStage] ?? { validate: 1, tex: 1, ai: 0, compute: 2, bind: 2, timeline: 2, compile: 2, qa: 2, tts: 2, render: 3, verify: 3 }[job.failedStage] ?? 1) : order[job.status];
  if (job.status === 'failed' && i === cur) return 'bad';
  if (i < cur || job.status === 'done') return 'ok';
  return i === cur ? 'now' : '';
}

let jobTab = 'events';
async function jobView(id) {
  const { job, renderer } = await api(`/api/jobs/${id}`);
  showRenderer(renderer);
  const active = ACTIVE.includes(job.status);
  const out = job.outputs, a = job.attempts, u = job.usage;
  const file = (p) => `/api/jobs/${id}/file?p=${encodeURIComponent(p)}`;
  const outp = (w, dl) => `/api/jobs/${id}/output?w=${w}${dl ? '&download' : ''}`;

  view.innerHTML = `
    <div class="jobhead">
      <div><h1>${esc(job.title)}</h1>
        <div class="meta">${when(job.createdAt)} · ${job.source === 'manual' ? 'hand-written spec' : `${esc(job.provider)} · ${esc(job.model || '')}`}</div></div>
      <div>${chip(job.status)}</div>
    </div>
    <div class="steps">${STEPS.map(([k, l], i) => `<div class="step ${stepState(job, k, i)}"><b>${l}</b>${
      k === 'writing' ? `${a.llmCalls} AI call${a.llmCalls === 1 ? '' : 's'}` : k === 'checking' ? `${a.specRepairs} fix${a.specRepairs === 1 ? '' : 'es'}` :
      k === 'preflight' ? `${a.preflightRounds} round${a.preflightRounds === 1 ? '' : 's'}` : k === 'rendering' ? `${a.renders} run${a.renders === 1 ? '' : 's'}` :
      out?.duration ? `${Math.round(out.duration)} s video` : ''}</div>`).join('')}</div>
    ${job.status === 'failed' ? `<div class="card err"><b>${esc(job.error)}</b>${job.problems?.length ? `<ul>${job.problems.slice(0, 30).map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      <div class="btns"><button id="retry">Retry</button></div></div><br>` : ''}
    <div class="grid2">
      <div>
        ${out?.mp4 ? `<div class="card"><video controls preload="metadata" src="${outp('mp4')}"></video>
          <div class="btns"><a href="${outp('mp4', 1)}">Download MP4</a><a href="${outp('contactSheet', 1)}">Contact sheet</a><a href="${outp('verifyReport', 1)}">Verify report</a></div></div><br>` : ''}
        <div class="card">
          <div class="tabs"><button data-tab="events">Progress</button><button data-tab="renderer">Renderer log</button><button data-tab="spec">Spec</button></div>
          <div id="tab"></div>
        </div>
      </div>
      <div>
        ${job.summary ? `<div class="card"><h3>Summary</h3>${esc(job.summary)}</div><br>` : ''}
        ${out?.contactSheet ? `<div class="card"><h3>Key frames</h3><img class="sheet" src="${outp('contactSheet')}" alt="contact sheet"></div><br>` : ''}
        <div class="card"><h3>Details</h3><dl class="stats">
          <dt>AI calls</dt><dd>${a.llmCalls} (${a.specRepairs} validation fixes)</dd>
          <dt>Tokens</dt><dd>${(u.total_tokens || 0).toLocaleString()} (${(u.prompt_tokens || 0).toLocaleString()} in / ${(u.completion_tokens || 0).toLocaleString()} out)</dd>
          <dt>Preflight</dt><dd>${a.preflightRounds} round(s)</dd>
          ${out?.seconds ? `<dt>Render time</dt><dd>${out.seconds} s</dd>` : ''}
        </dl>
        <div class="btns">${job.files.spec ? `<a href="${file('spec/video.yaml')}" download>video.yaml</a>` : ''}${job.files.compute ? `<a href="${file('spec/compute.py')}" download>compute.py</a>` : ''}
          ${!active ? `<button class="danger" id="del">Delete</button>` : ''}</div></div>
      </div>
    </div>`;

  const tab = $('#tab');
  const show = async (name) => {
    jobTab = name;
    view.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    if (name === 'events') {
      tab.innerHTML = `<pre class="log">${job.events.map(e => `<span class="tm">${e.t.slice(11, 19)}</span> <span class="${e.kind}">${esc(e.msg)}</span>`).join('\n')}</pre>`;
      const pre = tab.querySelector('pre'); pre.scrollTop = pre.scrollHeight;
    } else if (name === 'renderer') {
      const txt = job.files.rendererLog ? await (await fetch(file('renderer.log'))).text() : 'Nothing yet.';
      tab.innerHTML = `<pre class="log">${esc(txt)}</pre>`; const pre = tab.querySelector('pre'); pre.scrollTop = pre.scrollHeight;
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
        try { await api(`/api/jobs/${id}/rebuild`, { method: 'POST', body: JSON.stringify(f) }); jobTab = 'events'; route(); } catch (err) { alert(err.message); }
      };
    }
  };
  view.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
  await show(jobTab === 'spec' && active ? 'events' : jobTab);
  $('#retry')?.addEventListener('click', async () => { await api(`/api/jobs/${id}/retry`, { method: 'POST' }); route(); });
  $('#del')?.addEventListener('click', async () => { if (confirm('Delete this video and all its files?')) { await api(`/api/jobs/${id}`, { method: 'DELETE' }); location.hash = '#/videos'; } });
  if (active && jobTab !== 'spec') timer = setTimeout(route, 2000);
}

// ---------- router ----------
async function route() {
  clearTimeout(timer);
  const h = location.hash || '#/';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', (h === '#/' && a.dataset.nav === 'new') || (h.startsWith('#/videos') && a.dataset.nav === 'videos')));
  try {
    if (h.startsWith('#/job/')) await jobView(h.slice(6));
    else if (h.startsWith('#/videos')) await listView();
    else await newView();
  } catch (e) { view.innerHTML = `<div class="card err"><b>${esc(e.message)}</b></div>`; }
}
window.addEventListener('hashchange', () => { jobTab = 'events'; route(); });
route();
