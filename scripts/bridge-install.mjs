// npm run bridge:install — copies the session bridge (bridge/host.mjs + its node_modules) into
// %APPDATA%\S3X DESK\bridge, where REVERSE starts it from. The bridge runs outside the app on purpose: installing a
// new REVERSE build restarts the app, never the conversations. If the bridge is running, it keeps running the old
// host.mjs until «перезапустить мост» (or a reboot); its node_modules stay as they are while they are in use.
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const src = new URL('../bridge/', import.meta.url);
const srcDir = decodeURIComponent(src.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const appData = process.env.APPDATA;
if (!appData) throw new Error('APPDATA is not set');
const dest = join(appData, 'S3X DESK', 'bridge');
mkdirSync(dest, { recursive: true });

if (!existsSync(join(srcDir, 'node_modules', '@lydell', 'node-pty'))) {
  console.log('installing bridge dependencies…');
  execSync('npm install --no-audit --no-fund', { cwd: srcDir, stdio: 'inherit' });
}

let running = false;
try {
  const st = JSON.parse(readFileSync(join(dest, 'bridge.json'), 'utf8'));
  const r = await fetch(`http://127.0.0.1:${st.port}/ping`, { headers: { 'x-bridge-token': st.token }, signal: AbortSignal.timeout(1500) });
  running = r.ok;
} catch {
  running = false;
}

cpSync(join(srcDir, 'host.mjs'), join(dest, 'host.mjs'));
// the MCP door for Claude Code (22.11): reads <userData>/mcp.json written by the running REVERSE
cpSync(join(srcDir, 'reverse-mcp.mjs'), join(dest, 'reverse-mcp.mjs'));
cpSync(join(srcDir, 'package.json'), join(dest, 'package.json'));
try {
  cpSync(join(srcDir, 'node_modules'), join(dest, 'node_modules'), { recursive: true, force: !running });
} catch (e) {
  console.log(`node_modules not replaced (in use by the running bridge): ${e.message}`);
}
console.log(`bridge installed in ${dest}${running ? ' — the running bridge keeps the old host until it is restarted' : ''}`);
