// Small helpers around the Cloudflare D1 database (env.DB).
export const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
export const get = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
export const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
export const stmt = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
// Runs several statements together: all succeed or none do.
export const batch = (env, stmts) => (stmts.length ? env.DB.batch(stmts) : Promise.resolve([]));

export async function getSettings(env) {
  const out = {};
  for (const r of await all(env, 'SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}

export const setSetting = (env, key, value) =>
  run(env, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value == null ? '' : String(value));
