import { defineContract, NoInput, query } from '@shared/ipc';
import type { LensData } from './lenses';

export type { LensData } from './lenses';

/** The journal screen: the list comes from the core activity feed, the lenses from here. */
export const journalContract = defineContract('journal', {
  /** The journal folded for the lenses (lenses.ts): time, part, kind and state only. */
  lenses: query(NoInput).returns<LensData>(),
});
