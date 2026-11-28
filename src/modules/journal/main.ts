import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { journalContract } from './contract';
import { lensData } from './lenses';

/** The journal (28.11, Lelouch): everything REVERSE did, as a list or through the five lenses. Reads only. */
export default defineModule({
  id: 'journal',
  migrations: [],

  ipc: (ctx) => [
    implement(journalContract, {
      lenses: () => lensData(ctx.db),
    }),
  ],
});
