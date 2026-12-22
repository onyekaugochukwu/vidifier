// AI provider keys pasted on the AI keys page. They are encrypted on disk (AES-256-GCM) with a secret that is
// made on first use and kept beside them (or VIDIFIER_SECRET, if set), and are never sent back to a browser:
// only their last 4 characters. A key saved here wins over one in .env; with neither, the provider is off.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { config, overrides } from './config.mjs';
import { writeAtomic, readJsonFile } from './jobs.mjs';
import { AUTH_DIR, AuthError } from './accounts.mjs';

const FILE = join(AUTH_DIR, 'ai-keys.json');
const SECRET_FILE = join(AUTH_DIR, 'secret.key');

function secret() {
  if (process.env.VIDIFIER_SECRET) return createHash('sha256').update(process.env.VIDIFIER_SECRET).digest();
  if (!existsSync(SECRET_FILE)) writeFileSync(SECRET_FILE, randomBytes(32).toString('base64'), { mode: 0o600 });
  return Buffer.from(readFileSync(SECRET_FILE, 'utf8').trim(), 'base64');
}
const encrypt = (text) => {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', secret(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), enc: enc.toString('base64'), tag: c.getAuthTag().toString('base64') };
};
const decrypt = (e) => {
  const d = createDecipheriv('aes-256-gcm', secret(), Buffer.from(e.iv, 'base64'));
  d.setAuthTag(Buffer.from(e.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(e.enc, 'base64')), d.final()]).toString('utf8');
};

let store = readJsonFile(FILE, null) || { providers: {}, defaultProvider: null };
const save = () => writeAtomic(FILE, JSON.stringify(store, null, 2));

/** Puts the saved keys and choices into config, where the AI client reads them. */
function apply() {
  for (const id of Object.keys(config.providers)) {
    const s = store.providers[id];
    let key = null;
    if (s?.key) { try { key = decrypt(s.key); } catch { console.error(`the saved ${id} key could not be decrypted (was the secret changed?); it is ignored`); } }
    overrides.keys[id] = key;
    overrides.models[id] = s?.model || null;
  }
  overrides.defaultProvider = store.defaultProvider && config.providers[store.defaultProvider] ? store.defaultProvider : null;
}
apply();

export function status() {
  return {
    providers: Object.entries(config.providers).map(([id, p]) => {
      const s = store.providers[id] || {};
      const source = overrides.keys[id] ? 'saved' : p.envKey ? 'env' : null;
      const key = overrides.keys[id] || p.envKey || '';
      return { id, label: p.label, source, last4: key ? key.slice(-4) : null, model: p.model, envModel: p.envModel,
        testedAt: source === 'saved' ? s.testedAt || null : null, ok: source === 'saved' ? s.ok ?? null : null };
    }),
    defaultProvider: config.defaultProvider,
  };
}

/** Asks the provider whether a key works. Returns the models it offers. */
export async function testKey(id, key) {
  const p = config.providers[id]; if (!p) throw new AuthError('unknown AI', 404);
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(`${p.baseUrl}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: ctl.signal });
    if (res.status === 401 || res.status === 403) throw new AuthError(`${p.label} didn't accept that key`, 400);
    if (!res.ok) throw new AuthError(`${p.label} answered HTTP ${res.status}; try again in a minute`, 502);
    const data = await res.json().catch(() => ({}));
    return (data.data || []).map(m => m.id).filter(x => typeof x === 'string').sort();
  } catch (e) {
    if (e instanceof AuthError) throw e;
    throw new AuthError(e.name === 'AbortError' ? `${p.label} didn't answer within 15 seconds` : `couldn't reach ${p.label}: ${e.message}`, 502);
  } finally { clearTimeout(timer); }
}

export async function saveKey(id, key, model) {
  const p = config.providers[id]; if (!p) throw new AuthError('unknown AI', 404);
  key = String(key ?? '').trim();
  if (key.length < 8 || key.length > 400 || /\s/.test(key)) throw new AuthError('paste the whole key, with no spaces');
  const models = await testKey(id, key);
  store.providers[id] = { ...(store.providers[id] || {}), key: encrypt(key), testedAt: new Date().toISOString(), ok: true };
  if (model !== undefined) setModelIn(id, model);
  save(); apply();
  return models;
}

export async function retest(id) {
  const p = config.providers[id]; if (!p) throw new AuthError('unknown AI', 404);
  if (!p.apiKey) throw new AuthError(`${p.label} has no key`);
  try {
    const models = await testKey(id, p.apiKey);
    if (store.providers[id]?.key) { store.providers[id].testedAt = new Date().toISOString(); store.providers[id].ok = true; save(); }
    return models;
  } catch (e) {
    if (store.providers[id]?.key) { store.providers[id].testedAt = new Date().toISOString(); store.providers[id].ok = false; save(); }
    throw e;
  }
}

function setModelIn(id, model) {
  model = String(model ?? '').trim();
  if (model && !/^[\w.:/-]{1,80}$/.test(model)) throw new AuthError('that model name doesn\'t look right');
  store.providers[id] = { ...(store.providers[id] || {}), model: model || null };
}
export function setModel(id, model) {
  if (!config.providers[id]) throw new AuthError('unknown AI', 404);
  setModelIn(id, model); save(); apply();
}

export function removeKey(id) {
  if (!config.providers[id]) throw new AuthError('unknown AI', 404);
  if (store.providers[id]) { delete store.providers[id].key; delete store.providers[id].testedAt; delete store.providers[id].ok; }
  save(); apply();
}

export function setDefault(id) {
  if (!config.providers[id]) throw new AuthError('unknown AI', 404);
  store.defaultProvider = id; save(); apply();
}
