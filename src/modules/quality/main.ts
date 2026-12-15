import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { qualityContract } from './contract';
import { RULES } from './rules';
import { QualityService, runNpmAudit } from './service';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const qualityService = perContext((ctx: AppContext) => new QualityService(ctx));

export default defineModule({
  id: 'quality',
  migrations,

  // npm audit is a child process on the network: only the running app connects it
  start: (ctx) => qualityService(ctx).auditWith(runNpmAudit),

  ipc: (ctx) => {
    const svc = qualityService(ctx);
    return [
      implement(qualityContract, {
        run: ({ target, deep }) => svc.run(target, deep),
        history: () => svc.history(),
        rules: () => RULES,
        pitch: ({ id, language }) => svc.pitch(id, language),
        exportReport: ({ id }) => svc.exportReport(id),
      }),
    ];
  },
});
