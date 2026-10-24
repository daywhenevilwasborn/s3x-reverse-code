import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    // keep in sync with tsconfig.base.json "paths" and electron.vite.config.ts
    alias: {
      '@shared': dir('./src/shared'),
      '@main': dir('./src/main'),
      '@renderer': dir('./src/renderer'),
      '@modules': dir('./src/modules'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'evals/**/*.test.ts'],
    restoreMocks: true,
    // the persistent transform cache keys on file content only: an import.meta.glob result
    // (module registry, SQL migrations) would go stale when a module folder or .sql file is added
    fsModuleCache: false,
  },
});
