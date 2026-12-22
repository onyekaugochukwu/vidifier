// People who can use vidifier, how they prove who they are, and what each may do.
//   users      name, email or username, role (admin | maker), turned off or not, password hash (scrypt)
//   sessions   browser sign-ins: a random token in an HttpOnly cookie, stored here only as a hash
//   invites    one-time links to set a password (new people and resets), stored as a hash, 3 days
//   keys       script keys for API clients ("vdf_…"), stored as a hash; they act as their owner, as a maker
// Everything lives in one file on the data volume, outside settings/, so backups never carry it.
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.mjs';
import { writeAtomic, readJsonFile } from './jobs.mjs';

export const AUTH_DIR = join(config.dataDir, 'auth');
mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
const FILE = join(AUTH_DIR, 'accounts.json');

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 << 20 };
const DAY = 86400000;
export const SESSION_DAYS = 30, INVITE_DAYS = 3, MIN_PASSWORD = 12;
const LOCK_AFTER = 5, LOCK_MS = 15 * 60000;
export const ROLES = ['admin', 'maker'];

const now = () => Date.now();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const norm = (s) => String(s ?? '').trim().toLowerCase();
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

let db = readJsonFile(FILE, null) || { users: [], sessions: [], invites: [], keys: [] };
const save = () => writeAtomic(FILE, JSON.stringify(db, null, 2));

export class AuthError extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }

// ---- passwords ----
async function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pw, salt, 64, SCRYPT);
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), N: SCRYPT.N };
}
async function checkPassword(pw, rec) {
  if (!rec) { await scryptAsync(pw, 'no-user-salt', 64, SCRYPT); return false; }   // same time either way
  const got = await scryptAsync(pw, Buffer.from(rec.salt, 'base64'), 64, { ...SCRYPT, N: rec.N });
  const want = Buffer.from(rec.hash, 'base64');
  return got.length === want.length && timingSafeEqual(got, want);
}
export function passwordProblem(pw) {
  pw = String(pw ?? '');
  if (pw.length < MIN_PASSWORD) return `a password needs at least ${MIN_PASSWORD} characters`;
  if (pw.length > 200) return 'that password is too long';
  return null;
}

// ---- people ----
export const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, username: u.username || null, role: u.role, disabled: !!u.disabled,
  createdAt: u.createdAt, lastSignIn: u.lastSignIn || null, theme: u.theme || 'system', hasPassword: !!u.pass });
export const listUsers = () => db.users.map(publicUser);
export const getUser = (id) => db.users.find(u => u.id === id) || null;
export const nameOf = (id) => { const u = getUser(id); return u ? (u.name || u.email || u.username) : null; };
const findByLogin = (login) => { const l = norm(login); return l ? db.users.find(u => norm(u.email) === l || (u.username && norm(u.username) === l)) : null; };
const activeAdmins = () => db.users.filter(u => u.role === 'admin' && !u.disabled);

/** The first admin comes from APP_USER / APP_PASSWORD, once, so an upgrade never locks anyone out. */
export async function bootstrap() {
  if (db.users.length) return { created: false };
  if (!config.auth.password) return { created: false, empty: true };
  const login = config.auth.user || 'admin';
  db.users.push({ id: randomBytes(6).toString('hex'), name: 'Admin', email: EMAIL.test(login) ? login : '', username: EMAIL.test(login) ? null : login,
    role: 'admin', disabled: false, pass: await hashPassword(config.auth.password), createdAt: new Date().toISOString() });
  save();
  return { created: true, login };
}

function cleanPerson(input, existing = null) {
  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 80);
  const email = String(input.email ?? existing?.email ?? '').trim().slice(0, 200);
  const role = String(input.role ?? existing?.role ?? 'maker');
  if (!name) throw new AuthError('a name is required');
  if (email && !EMAIL.test(email)) throw new AuthError('that email address doesn\'t look right');
  if (!email && !existing?.username) throw new AuthError('an email address is required');
  if (!ROLES.includes(role)) throw new AuthError('the role must be admin or maker');
  const clash = email && db.users.find(u => u !== existing && (norm(u.email) === norm(email) || norm(u.username) === norm(email)));
  if (clash) throw new AuthError('someone already uses that email address', 409);
  return { name, email, role };
}

export function addUser(input) {
  const u = { id: randomBytes(6).toString('hex'), ...cleanPerson(input), username: null, disabled: false, pass: null, createdAt: new Date().toISOString() };
  db.users.push(u); save();
  return u;
}

export function updateUser(id, input, actor) {
  const u = getUser(id); if (!u) throw new AuthError('no such person', 404);
  const next = cleanPerson(input, u);
  const disabled = input.disabled === undefined ? !!u.disabled : !!input.disabled;
  const losesAdmin = u.role === 'admin' && !u.disabled && (next.role !== 'admin' || disabled);
  if (losesAdmin && activeAdmins().length === 1) throw new AuthError('there must always be at least one admin who can sign in', 409);
  if (id === actor?.id && disabled) throw new AuthError('you can\'t turn yourself off', 409);
  Object.assign(u, next, { disabled });
  if (disabled) endSessions(u.id);
  save();
  return u;
}

export function setTheme(id, theme) {
  const u = getUser(id); if (!u) return;
  if (!['system', 'light', 'dark'].includes(theme)) throw new AuthError('the theme must be system, light or dark');
  u.theme = theme; save();
}
export function setName(id, name) {
  const u = getUser(id); if (!u) return;
  name = String(name ?? '').trim().slice(0, 80);
  if (!name) throw new AuthError('a name is required');
  u.name = name; save();
}

export async function changePassword(id, current, next) {
  const u = getUser(id); if (!u) throw new AuthError('no such person', 404);
  if (!(await checkPassword(String(current ?? ''), u.pass))) throw new AuthError('your current password is not right', 403);
  const p = passwordProblem(next); if (p) throw new AuthError(p);
  u.pass = await hashPassword(String(next)); save();
}

// ---- sign-in, with a pause after repeated mistakes ----
const fails = new Map();   // login -> { n, until }
export function lockedFor(login) {
  const f = fails.get(norm(login));
  return f && f.until > now() ? Math.ceil((f.until - now()) / 60000) : 0;
}
function noteFailure(login) {
  const k = norm(login), f = fails.get(k) || { n: 0, until: 0 };
  if (f.until && f.until <= now()) { f.n = 0; f.until = 0; }
  f.n++;
  if (f.n >= LOCK_AFTER) { f.until = now() + LOCK_MS; f.n = 0; }
  fails.set(k, f);
}

/** Checks a login and password. Throws AuthError with a message fit to show on the sign-in page. */
export async function verifyLogin(login, password) {
  const mins = lockedFor(login);
  if (mins) throw new AuthError(`Too many wrong tries. Sign-in for this account is paused for ${mins} more minute${mins === 1 ? '' : 's'}.`, 429);
  const u = findByLogin(login);
  const ok = await checkPassword(String(password ?? ''), u?.pass || null);
  if (!ok || u.disabled) {
    noteFailure(login);
    if (lockedFor(login)) throw new AuthError(`Too many wrong tries. Sign-in for this account is paused for ${LOCK_MS / 60000} minutes.`, 429);
    throw new AuthError(u?.disabled && ok ? 'This account is turned off. Ask an admin.' : 'That email and password don\'t match.', 401);
  }
  fails.delete(norm(login));
  return u;
}

// ---- sessions ----
export function startSession(u) {
  const t = token();
  db.sessions = db.sessions.filter(s => s.expires > now());
  db.sessions.push({ hash: sha(t), userId: u.id, created: now(), lastSeen: now(), expires: now() + SESSION_DAYS * DAY });
  u.lastSignIn = new Date().toISOString();
  save();
  return t;
}
export function sessionUser(t) {
  if (!t) return null;
  const s = db.sessions.find(x => x.hash === sha(t));
  if (!s || s.expires < now()) return null;
  const u = getUser(s.userId);
  if (!u || u.disabled) return null;
  if (now() - s.lastSeen > 10 * 60000) { s.lastSeen = now(); s.expires = now() + SESSION_DAYS * DAY; u.lastSignIn = new Date().toISOString(); save(); }
  return u;
}
export function endSession(t) { const h = sha(String(t || '')); const n = db.sessions.length; db.sessions = db.sessions.filter(s => s.hash !== h); if (db.sessions.length !== n) save(); }
export function endSessions(userId) { db.sessions = db.sessions.filter(s => s.userId !== userId); save(); }
export const sessionCount = (userId) => db.sessions.filter(s => s.userId === userId && s.expires > now()).length;

// ---- one-time links to set a password ----
export function makeInvite(userId) {
  const u = getUser(userId); if (!u) throw new AuthError('no such person', 404);
  const t = token();
  db.invites = db.invites.filter(i => i.userId !== userId && i.expires > now());
  db.invites.push({ hash: sha(t), userId, expires: now() + INVITE_DAYS * DAY });
  save();
  return { token: t, expires: new Date(now() + INVITE_DAYS * DAY).toISOString() };
}
export function inviteFor(t) {
  const i = db.invites.find(x => x.hash === sha(String(t || '')) && x.expires > now());
  const u = i && getUser(i.userId);
  return u && !u.disabled ? { invite: i, user: u } : null;
}
export async function acceptInvite(t, password) {
  const found = inviteFor(t);
  if (!found) throw new AuthError('This link has expired or was already used. Ask an admin for a new one.', 410);
  const p = passwordProblem(password); if (p) throw new AuthError(p);
  found.user.pass = await hashPassword(String(password));
  db.invites = db.invites.filter(x => x !== found.invite);
  endSessions(found.user.id);
  save();
  return found.user;
}

// ---- script keys ----
export const KEY_PREFIX = 'vdf_';
export function makeKey(userId, name) {
  name = String(name ?? '').trim().slice(0, 60) || 'Script';
  if (db.keys.filter(k => k.userId === userId).length >= 20) throw new AuthError('you have 20 keys already; revoke one first', 409);
  const secret = KEY_PREFIX + token();
  const k = { id: randomBytes(6).toString('hex'), userId, name, hash: sha(secret), last4: secret.slice(-4), createdAt: new Date().toISOString(), lastUsed: null };
  db.keys.push(k); save();
  return { key: publicKey(k), secret };
}
const publicKey = (k) => ({ id: k.id, name: k.name, last4: k.last4, createdAt: k.createdAt, lastUsed: k.lastUsed });
export const listKeys = (userId) => db.keys.filter(k => k.userId === userId).map(publicKey);
export function revokeKey(userId, id) {
  const n = db.keys.length; db.keys = db.keys.filter(k => !(k.userId === userId && k.id === id));
  if (n === db.keys.length) throw new AuthError('no such key', 404);
  save();
}
export function keyUser(secret) {
  if (!String(secret).startsWith(KEY_PREFIX)) return null;
  const k = db.keys.find(x => x.hash === sha(secret));
  const u = k && getUser(k.userId);
  if (!u || u.disabled) return null;
  const today = new Date().toISOString();
  if (!k.lastUsed || Date.parse(today) - Date.parse(k.lastUsed) > 60000) { k.lastUsed = today; save(); }
  return u;
}

export const hasUsers = () => db.users.length > 0;
export const accountsFileExists = () => existsSync(FILE);
