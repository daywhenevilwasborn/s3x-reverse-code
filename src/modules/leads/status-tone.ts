import type { LeadStatus } from '@shared/domain';

/** The colour of a lead's status badge. */
export const statusTone = (status: LeadStatus): 'ok' | 'warn' | 'accent' | 'default' =>
  status === 'won' ? 'ok' : status === 'replied' || status === 'call' ? 'accent' : status === 'queued' ? 'accent' : 'default';
