// Every helper runs with windowsHide: started by the Repairer at night, no console window may pop up on the desktop.
// `npm run install:local [-- --no-build] [-- --before <script.py>]` — the build goes into the installed REVERSE in one
// step, in the order we kept doing by hand: build → wait for the agents' running task (a killed one starts over and pays
// again) → copy of the database → close → copy the files → compare → start.
//   --no-build   install what stands in release/ already
//   --before X   run X (python) while REVERSE is closed: a one-off change of the database, after its copy was made
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const WAIT_MIN = 12;
const KEEP = 6;
const BACKUPS = 'D:/S3X_Backups';

const root = fileURLToPath(new URL('../..', import.meta.url));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const from = join(root, 'release', version, 'win-unpacked');
const to = join(process.env.LOCALAPPDATA, 'Programs', 'S3X REVERSE');
const exe = join(to, 'S3X REVERSE.exe');
const dbFile = join(process.env.APPDATA, 'S3X DESK', 'desk.db');
const args = process.argv.slice(2);
const before = args.includes('--before') ? args[args.indexOf('--before') + 1] : null;
const say = (text) => console.log(`${new Date().toTimeString().slice(0, 8)} ${text}`);
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim();
// by the program's own folder: the bridge with our sessions is another process and stays
const ours = `Get-Process | Where-Object { $_.Path -like '${to}\\*' }`;

if (before && !existsSync(before)) throw new Error(`no such file: ${before}`);
if (!args.includes('--no-build')) {
  say('building');
  const built = spawnSync('npm run -s dist:dir', { cwd: root, shell: true, encoding: 'utf8', windowsHide: true });
  if (built.status !== 0) {
    console.error(`${built.stdout}\n${built.stderr}`.slice(-4000));
    process.exit(1);
  }
}

const db = new DatabaseSync(dbFile, { readOnly: true });
const running = () => db.prepare("SELECT id, title FROM agent_tasks WHERE status = 'running'").all();
for (let i = 0; running().length && i < WAIT_MIN * 6; i += 1) {
  if (i === 0) say(`waiting for ${running().map((t) => `#${t.id} ${t.title}`).join('; ')}`);
  await new Promise((r) => setTimeout(r, 10_000));
}
mkdirSync(BACKUPS, { recursive: true });
const copy = join(BACKUPS, `${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}-pre-install.db`);
await backup(db, copy);
db.close();
const old = readdirSync(BACKUPS).filter((f) => f.endsWith('-pre-install.db')).sort().slice(0, -KEEP);
for (const f of old) rmSync(join(BACKUPS, f));
say(`database copied to ${copy}`);

ps(`${ours} | Stop-Process -Force; Start-Sleep 2`);
if (ps(`(${ours} | Measure-Object).Count`) !== '0') throw new Error('REVERSE did not close');
if (before) {
  const out = spawnSync('python', ['-X', 'utf8', before], { encoding: 'utf8', windowsHide: true });
  say(`${before}: ${(out.stdout + out.stderr).trim().slice(-600)}`);
  if (out.status !== 0) say('it FAILED; the install goes on, the database copy is above');
}
// robocopy: 0–7 = done, 8 and more = something was not copied
const copied = spawnSync('robocopy', [from, to, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:5', '/W:2'], { windowsHide: true });
const same = hash(join(from, 'resources', 'app.asar')) === hash(join(to, 'resources', 'app.asar'));
if (copied.status >= 8 || !same) {
  console.error(`the copy is not whole (robocopy ${copied.status}, same asar: ${same}); REVERSE is not started`);
  process.exit(1);
}
const commit = execFileSync('git', ['log', '--oneline', '-1'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
say(`installed and started: ${commit}`);
// the public copy is updated by a separate tool with its own leak gate (AGENTS.md); here only a reminder
const synced = join(process.env.REVERSE_PUBLIC_TOOLS ?? 'D:/reverse-public-tools', 'state.json');
if (existsSync(synced)) {
  const since = spawnSync('git', ['rev-list', '--count', `${JSON.parse(readFileSync(synced, 'utf8')).synced}..HEAD`], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (Number(since.stdout) > 0) say(`the public copy is ${since.stdout.trim()} commits behind: if the work is settled, update it now (AGENTS.md, «The public copy»)`);
}
