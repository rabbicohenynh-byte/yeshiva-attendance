// One-time setup + deploy to Cloudflare:  npm run cloudflare:setup
// 1. creates the D1 database (or reuses it), 2. writes its id into wrangler.jsonc, 3. deploys the site.
// Run `npx wrangler login` first. The site creates its own tables the first time it runs.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const cfgPath = path.join(root, 'wrangler.jsonc');
const sh = (cmd, opts = {}) => execSync(cmd, { cwd: root, stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8' });
const DB = 'attendance-db';

function findDb() {
  try { return JSON.parse(sh('npx wrangler d1 list --json', { capture: true })).find(d => d.name === DB); } catch { return null; }
}

let db = findDb();
if (!db) { console.log(`Creating database "${DB}"...`); sh(`npx wrangler d1 create ${DB}`, { capture: true }); db = findDb(); }
if (!db) { console.error('Could not create or find the database. Did you run "npx wrangler login"?'); process.exit(1); }
const id = db.uuid || db.database_id || db.id;

let cfg = fs.readFileSync(cfgPath, 'utf8');
cfg = cfg.replace(/"database_id":\s*"[^"]*"/, `"database_id": "${id}"`);
fs.writeFileSync(cfgPath, cfg);
console.log(`Database id ${id} saved in wrangler.jsonc`);

console.log('Deploying...');
sh('npx wrangler deploy');
console.log('\nDone! Open the workers.dev address shown above (https://attendance.yeshivanh.workers.dev) and sign in as admin / admin123. You will be asked to choose a new password.');
