// `npm run eval:eyes [-- part of a trap's name]` — bundles the exam (exam.ts) and runs it in Electron, in hidden windows
// with a throw-away profile: the installed REVERSE and its data are not touched.
// `npm run look -- https://site.example [niche]` runs look.ts the same way: one real site, with a picture.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const look = process.argv[2] === '--look';
const [address = '', niche = ''] = process.argv.slice(look ? 3 : 2);
const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'reverse-eyes-'));
try {
  await build({
    root,
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@main': join(root, 'src/main'), '@modules': join(root, 'src/modules'), '@shared': join(root, 'src/shared') } },
    // the bundle runs from a temp folder, where no package can be found: everything goes inside it
    ssr: { noExternal: true },
    build: { ssr: join(root, 'evals/site-eyes', look ? 'look.ts' : 'exam.ts'), outDir: dir, emptyOutDir: true, rollupOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'exam.cjs' } } },
  });
  // Electron answers a crash with a window on the owner's screen and then waits for his OK; here it is a line in the
  // console and the end of the run. The listener has to stand before the bundle is even read: that is where it crashed
  writeFileSync(
    join(dir, 'boot.cjs'),
    `const { app } = require('electron');
const end = (e) => { console.error(e); app.exit(1); };
process.on('uncaughtException', end);
process.on('unhandledRejection', end);
require('./exam.cjs');
`,
  );
  const electron = createRequire(import.meta.url)('electron');
  const env = { ...process.env, ...(look ? { LOOK: `${address}\n${niche}`, LOOK_OUT: process.env.LOOK_OUT || join(tmpdir(), 'reverse-look') } : { ONLY: address }), NODE_PATH: join(root, 'node_modules') };
  // the whole exam took six minutes one page after another: five programs side by side, each with its share and profile
  const parts = look || address ? [''] : ['0/5', '1/5', '2/5', '3/5', '4/5'];
  const codes = await Promise.all(
    parts.map(
      (part, i) =>
        new Promise((done) => {
          const run = spawn(electron, [join(dir, 'boot.cjs'), `--user-data-dir=${join(dir, `profile${i}`)}`], { stdio: 'inherit', timeout: 40 * 60_000, env: { ...env, PART: part } });
          run.on('error', () => done(1));
          run.on('exit', (code) => done(code ?? 1));
        }),
    ),
  );
  process.exitCode = codes.find((c) => c !== 0) ?? 0;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
