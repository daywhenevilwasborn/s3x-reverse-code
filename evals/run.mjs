// `npm run evals` — runs evals/cli.ts through Vite's module runner, i.e. with the same transforms
// as the app and the tests (path aliases, import.meta.glob of the module registry, ?raw SQL).
import { fileURLToPath } from 'node:url';
import { createServer, createServerModuleRunner } from 'vite';

const dir = (path) => fileURLToPath(new URL(path, import.meta.url));

const server = await createServer({
  root: dir('..'),
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  resolve: {
    alias: {
      '@shared': dir('../src/shared'),
      '@main': dir('../src/main'),
      '@renderer': dir('../src/renderer'),
      '@modules': dir('../src/modules'),
    },
  },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const runner = createServerModuleRunner(server.environments.ssr, { hmr: false });
try {
  const { main } = await runner.import('/evals/cli.ts');
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await runner.close();
  await server.close();
}
