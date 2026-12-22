// Emergency: set a login's password directly in the live database.
//   npm run reset-password -- admin NewPassword123
// If there is no "admin" login yet, it is created. Add --local to change your computer's test database instead.
// It also unlocks the login and signs it out everywhere.
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const local = args.includes('--local');
const [username, password] = args.filter(a => a !== '--local');
if (!username || !password || password.length < 8) {
  console.log('Usage: npm run reset-password -- <username> <new password (8+ characters)>');
  process.exit(1);
}
if (!/^[\w.@-]+$/.test(username)) { console.log('Username has unexpected characters.'); process.exit(1); }

const run = cmd => execSync(`npx wrangler d1 execute attendance-db ${local ? '--local' : '--remote'} --json --yes ${cmd}`,
  { cwd: path.join(__dirname, '..'), encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });

const found = JSON.parse(run(`--command "SELECT id FROM users WHERE username = '${username}' COLLATE NOCASE"`)).some(r => (r.results || []).length > 0);
if (!found && username.toLowerCase() !== 'admin') { console.log(`No login named "${username}" was found.`); process.exit(1); }

// Same format the site uses: pbkdf2$iterations$salt$hash
const salt = crypto.randomBytes(16);
const hash = `pbkdf2$10000$${salt.toString('base64')}$${crypto.pbkdf2Sync(password, salt, 10000, 32, 'sha256').toString('base64')}`;
const sql = found
  ? `UPDATE users SET password_hash = '${hash}', must_change_password = 0, failed_logins = 0, locked_until = NULL, active = 1, token_version = token_version + 1 WHERE username = '${username}' COLLATE NOCASE;`
  : `INSERT INTO users (name, username, password_hash, role) VALUES ('Administrator', 'admin', '${hash}', 'admin');`;

// The SQL goes through a temporary file so no shell can alter the "$" signs in it.
const file = path.join(os.tmpdir(), `reset-password-${process.pid}.sql`);
fs.writeFileSync(file, sql);
try { run(`--file "${file}"`); } finally { fs.unlinkSync(file); }
console.log(found ? `Password for "${username}" has been changed.` : 'Admin login created with that password.');
