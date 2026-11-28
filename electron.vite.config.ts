import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { resolve } from 'node:path';

/**
 * Strict Content-Security-Policy for the production bundle.
 * The dev server needs inline scripts/styles (React refresh preamble, HMR style injection)
 * and a websocket, so a relaxed policy is used only under `electron-vite dev`.
 */
const PROD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // the session terminal (xterm) writes its own <style> elements at run time; scripts stay strictly 'self'
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://assets.geckoterminal.com https://cdn.dexscreener.com https://coin-images.coingecko.com",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  // the session bridge: Claude Code terminals on a loopback WebSocket (token-checked), see bridge/host.mjs
  "connect-src 'self' ws://127.0.0.1:*",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://assets.geckoterminal.com https://cdn.dexscreener.com https://coin-images.coingecko.com",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws://localhost:* http://localhost:* ws://127.0.0.1:*",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

// keep in sync with tsconfig.base.json "paths" and vitest.config.mts
const aliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@main': resolve(__dirname, 'src/main'),
  '@renderer': resolve(__dirname, 'src/renderer'),
  '@modules': resolve(__dirname, 'src/modules'),
};

function cspPlugin(): Plugin {
  let isDev = false;
  return {
    name: 's3x:csp',
    configResolved(config) {
      isDev = config.command === 'serve';
    },
    transformIndexHtml(html) {
      return html.replace('%DESK_CSP%', isDev ? DEV_CSP : PROD_CSP);
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias: aliases },
    build: {
      rolldownOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } },
    },
  },
  preload: {
    resolve: { alias: aliases },
    build: {
      rolldownOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts'), toast: resolve(__dirname, 'src/preload/toast.ts') },
        // sandboxed preloads must be a single CommonJS file
        output: { format: 'cjs' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: aliases },
    plugins: [react(), cspPlugin()],
    build: {
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          toast: resolve(__dirname, 'src/renderer/toast/toast.html'),
        },
      },
    },
  },
});
