// npm test: starts a fresh local copy of the site, runs the browser test, then stops it.
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
fs.rmSync(path.join(root, '.wrangler', 'state'), { recursive: true, force: true });
const dev = spawn('npx', ['wrangler', 'dev', '--port', '8787'], { cwd: root, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-dev.pid); } catch (e) {} };
(async () => {
  for (let i = 0; i < 60; i++) { try { if ((await fetch('http://localhost:8787/api/me')).status) break; } catch (e) {} await new Promise(r => setTimeout(r, 1000)); }
  try { execSync('node tests/e2e.js', { cwd: root, stdio: 'inherit' }); stop(); } catch (e) { stop(); process.exit(1); }
})();
