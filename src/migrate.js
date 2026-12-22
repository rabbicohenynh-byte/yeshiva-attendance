// The app updates its own database tables: any file in /migrations that hasn't been applied yet is run
// the first time the app starts after an upload (same "d1_migrations" record `wrangler d1 migrations apply` uses).
// When adding a new migration file, also add it to this list.
import m0001 from '../migrations/0001_init.sql';
import m0002 from '../migrations/0002_home_phone.sql';
import m0003 from '../migrations/0003_principal.sql';

const MIGRATIONS = [
  ['0001_init.sql', m0001],
  ['0002_home_phone.sql', m0002],
  ['0003_principal.sql', m0003],
];

function statements(sql) {
  return sql.split('\n').map(l => l.replace(/^\s*--.*$/, '')).join('\n')
    .split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean);
}

async function applyAll(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`).run();
  const done = new Set((await env.DB.prepare('SELECT name FROM d1_migrations').all()).results.map(r => r.name));
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    await env.DB.batch([
      ...statements(sql).map(s => env.DB.prepare(s)),
      env.DB.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name),
    ]);
  }
}

let ready = null;
export function ensureMigrated(env) {
  ready ??= applyAll(env).catch(e => {
    ready = null;
    if (/already exists|duplicate column|UNIQUE constraint failed: d1_migrations/i.test(e.message)) return;
    throw e;
  });
  return ready;
}
