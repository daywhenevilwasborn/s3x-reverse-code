// `npm run preview:web` — the renderer in a browser, wired to the real main-process modules.
//
// Dev-only tool for checking visuals without the Electron GUI (e.g. Playwright screenshots):
// one Vite dev server serves the renderer (React + HMR) and, through its SSR module runner, boots
// the core + modules from scripts/preview-backend.ts against an in-memory SQLite database with the
// demo data. A tiny `window.desk` shim (src/renderer/dev/web-bridge.ts) is injected into the page
// and forwards `invoke` to POST /__desk/invoke; main-process events arrive over GET /__desk/events
// (server-sent events). Binds to 127.0.0.1 only. Nothing here is part of `npm run build`.
//
//   npm run preview:web               http://127.0.0.1:5199/src/renderer/index.html
//   npm run preview:web -- --empty    same, without demo data
//   PREVIEW_DB=<copy.db> npm run preview:web   on a COPY of a real database (never the live one; no network either)
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { createServer, createServerModuleRunner } from 'vite';
import { makeSampleMemory } from './make-sample-memory.mjs';

const dir = (path) => fileURLToPath(new URL(path, import.meta.url));
const port = Number(process.env.PREVIEW_PORT ?? 5199);
const demo = !process.argv.includes('--empty') && !process.env.PREVIEW_DB;

// what the preview shows ends up in screenshots: a made-up memory instead of the one on this computer
process.env.REVERSE_MEMORY = join(tmpdir(), 'reverse-sample-memory');
makeSampleMemory(process.env.REVERSE_MEMORY);
// nor the clip workers of this computer (modules/agents/twitch.ts): a folder that is not there hides their column
process.env.TWITCH_CLIPS_DIR = join(tmpdir(), 'reverse-no-clips');

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://assets.geckoterminal.com https://cdn.dexscreener.com https://coin-images.coingecko.com",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  `connect-src 'self' ws://127.0.0.1:${port} http://127.0.0.1:${port}`,
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

/** Serves the IPC bridge and injects the window.desk shim into every renderer page. */
function deskPreview(getBackend) {
  const clients = new Set();
  return {
    name: 's3x:preview',
    transformIndexHtml(html) {
      return html
        .replace('%DESK_CSP%', CSP)
        .replace('<script type="module"', '<script type="module" src="/src/renderer/dev/web-bridge.ts"></script>\n    <script type="module"');
    },
    configureServer(server) {
      server.middlewares.use('/__desk/invoke', (req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', async () => {
          let envelope;
          try {
            const { channel, input } = JSON.parse(body || '{}');
            envelope = await getBackend().dispatch(channel, input);
          } catch (error) {
            envelope = { ok: false, error: { code: 'INTERNAL', message: String(error) } };
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(envelope));
        });
      });
      server.middlewares.use('/__desk/events', (req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': ok\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
      });
      server.middlewares.use('/__desk/tick', (_req, res) => {
        getBackend().tick();
        res.end('ok');
      });
    },
    broadcast(event) {
      const line = `data: ${JSON.stringify(event)}\n\n`;
      for (const res of clients) res.write(line);
    },
  };
}

let backend = null;
const plugin = deskPreview(() => backend);

const server = await createServer({
  root: dir('..'),
  configFile: false,
  appType: 'mpa',
  logLevel: 'info',
  resolve: {
    alias: {
      '@shared': dir('../src/shared'),
      '@main': dir('../src/main'),
      '@renderer': dir('../src/renderer'),
      '@modules': dir('../src/modules'),
    },
  },
  plugins: [react(), plugin],
  server: { host: '127.0.0.1', port, strictPort: true },
});

const runner = createServerModuleRunner(server.environments.ssr, { hmr: false });
const { startPreviewBackend } = await runner.import('/scripts/preview-backend.ts');
backend = startPreviewBackend({ demo });
backend.onEvent((event) => plugin.broadcast(event));

await server.listen();
console.log(`> preview: http://127.0.0.1:${port}/src/renderer/index.html${demo ? ' (demo data)' : process.env.PREVIEW_DB ? ' (copy of a real database)' : ''}`);

const stop = async () => {
  backend?.close();
  await runner.close();
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
