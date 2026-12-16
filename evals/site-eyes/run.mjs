// `npm run eval:eyes [-- part of a trap's name]` — bundles the exam (exam.ts) and runs it in Electron, in hidden windows
// with a throw-away profile: the installed REVERSE and its data are not touched.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'reverse-eyes-'));
try {
  await build({
    root,
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@main': join(root, 'src/main'), '@modules': join(root, 'src/modules'), '@shared': join(root, 'src/shared') } },
    build: { ssr: join(root, 'evals/site-eyes/exam.ts'), outDir: dir, emptyOutDir: true, rollupOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'exam.cjs' } } },
  });
  const electron = createRequire(import.meta.url)('electron');
  const run = spawnSync(electron, [join(dir, 'exam.cjs'), `--user-data-dir=${join(dir, 'profile')}`], { stdio: 'inherit', env: { ...process.env, ONLY: process.argv[2] ?? '', NODE_PATH: join(root, 'node_modules') } });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
