// Passwords, sign-in cookies and who may see what.
import { sign, verify } from 'hono/jwt';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { get, run, getSettings, setSetting } from './db.js';

// ---------- Password hashing (PBKDF2 via Web Crypto; same format as the inventory site) ----------
// 10,000 rounds keeps each check to about 1-2 ms, so sign-in fits in the free plan's CPU limit
// (wrong guesses are already limited by the 5-tries lockout). Older hashes keep their own round count.
const ITER = 10000;
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function derive(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(await derive(String(password), salt, ITER))}`;
}
export async function checkPassword(password, stored) {
  const [kind, iter, salt, hash] = String(stored || '').split('$');
  if (kind !== 'pbkdf2' || !hash) return false;
  const got = b64(await derive(String(password ?? ''), unb64(salt), Number(iter)));
  if (got.length !== hash.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ hash.charCodeAt(i);
  return diff === 0;
}
// Easy-to-read temporary password (no 0/O, 1/l/I).
export function tempPassword(len = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(len))].map(n => chars[n % chars.length]).join('');
}
export function passwordProblem(p) {
  p = String(p || '');
  if (p.length < 8) return 'Use at least 8 characters.';
  if (/^(.)\1+$/.test(p) || /^(password|12345678|attendance|yeshiva)/i.test(p)) return 'Pick a harder password.';
  return null;
}

// ---------- Sign-in cookie ----------
const DAYS = 30;
async function secret(env) {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  let s = (await getSettings(env)).jwt_secret;
  if (!s) { s = b64(crypto.getRandomValues(new Uint8Array(32))); await setSetting(env, 'jwt_secret', s); }
  return s;
}
export async function issue(c, u) {
  const token = await sign({ uid: u.id, tv: u.token_version, exp: Math.floor(Date.now() / 1000) + DAYS * 86400 }, await secret(c.env));
  setCookie(c, 'att_token', token, { httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', path: '/', maxAge: DAYS * 86400 });
}
export const clearSession = c => deleteCookie(c, 'att_token', { path: '/' });

export function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username, role: u.role, teacher_id: u.teacher_id, active: !!u.active,
    must_change_password: !!u.must_change_password, last_login: u.last_login, created_at: u.created_at, grades: gradeIds(u) };
}

export async function requireAuth(c, next) {
  let u;
  try {
    const { uid, tv } = await verify(getCookie(c, 'att_token') || '', await secret(c.env), 'HS256');
    u = await get(c.env, 'SELECT * FROM users WHERE id = ? AND active = 1', uid);
    if (!u || u.token_version !== tv) throw new Error();
  } catch { return c.json({ error: 'Please sign in' }, 401); }
  c.set('user', publicUser(u));
  // Until a temporary password is changed, only the change-password call works.
  if (u.must_change_password && !['/api/password', '/api/me', '/api/logout'].includes(new URL(c.req.url).pathname))
    return c.json({ error: 'Choose a new password first', must_change_password: true }, 403);
  await next();
}

export const staff = u => u.role === 'admin' || u.role === 'office';
// Grades a principal oversees (list of class ids); empty = the whole school.
export function gradeIds(u) { try { const g = typeof u.grades === 'string' ? JSON.parse(u.grades || '[]') : u.grades; return Array.isArray(g) ? g.map(Number).filter(Boolean) : []; } catch { return []; } }
export const onlyStaffOrPrincipal = async (c, next) => (staff(c.get('user')) || c.get('user').role === 'principal' ? next() : c.json({ error: 'Only the office or a principal can do that' }, 403));
export const onlyAdmin = async (c, next) => (c.get('user').role === 'admin' ? next() : c.json({ error: 'Only the administrator can do that' }, 403));
export const onlyStaff = async (c, next) => (staff(c.get('user')) ? next() : c.json({ error: 'Only the office can do that' }, 403));

// First start: create the "admin" account. It must choose a new password at the first sign-in.
let adminChecked = false;
export async function ensureAdmin(env) {
  if (adminChecked) return;
  const n = (await get(env, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")).n;
  if (n === 0) {
    // Ready-made hash of "admin123", so the first page load does no password work.
    const hash = env.ADMIN_PASSWORD ? await hashPassword(env.ADMIN_PASSWORD) : 'pbkdf2$10000$v/yTTFcqqd4yoi+Z/PeqLA==$1QwWCLHAtJjEqc0pt96mFQuCcEzmgWFphJkD5noN+K0=';
    await run(env, "INSERT OR IGNORE INTO users (name, username, password_hash, role, must_change_password) VALUES ('Administrator','admin',?,'admin',1)", hash);
  }
  adminChecked = true;
}
