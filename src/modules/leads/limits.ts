import type { DayKey } from '@shared/dates';
import { LEAD_CHANNELS, type LeadChannel, type LeadStatus } from '@shared/domain';
import type { OutreachMeter } from '@shared/types';
import { isFollowUpDue, type FollowUpPolicy, type OutreachState } from './followup';

/**
 * Daily outreach limits per channel and the "Next lead" pick — pure functions.
 * A send of any kind (initial or follow-up) counts against the channel's limit for the local day.
 */
export type ChannelLimits = Record<LeadChannel, number>;
export type ChannelCounts = Partial<Record<LeadChannel, number>>;

export function remainingToday(limits: ChannelLimits, sent: ChannelCounts): Record<LeadChannel, number> {
  return Object.fromEntries(LEAD_CHANNELS.map((ch) => [ch, Math.max(0, limits[ch] - (sent[ch] ?? 0))])) as Record<LeadChannel, number>;
}

export function canSend(channel: LeadChannel, limits: ChannelLimits, sent: ChannelCounts): boolean {
  return (sent[channel] ?? 0) < limits[channel];
}

export function outreachMeters(limits: ChannelLimits, sent: ChannelCounts): OutreachMeter[] {
  return LEAD_CHANNELS.map((channel) => ({ channel, sent: sent[channel] ?? 0, limit: limits[channel] }));
}

export interface LeadCandidate extends OutreachState {
  id: number;
  channel: LeadChannel;
  status: LeadStatus;
  /** how strong the reason to write is (screening score); the queue is worked best first */
  priority?: number;
}

export type NextPick =
  | { ok: true; leadId: number; kind: 'initial' }
  | { ok: true; leadId: number; kind: 'followup'; followUpNumber: number }
  | { ok: false; reason: 'empty' | 'limit'; blockedChannels: LeadChannel[] };

export interface PickOptions {
  today: DayKey;
  limits: ChannelLimits;
  sentToday: ChannelCounts;
  policy: FollowUpPolicy;
  /** Lead ids the user skipped in this session. */
  skip?: readonly number[];
}

/**
 * Next lead to contact: due follow-ups first (oldest due date first), then queued leads by the strength of the reason
 * to write (screening score, highest first), then queue order (lowest id first). Channels that reached today's limit are skipped. When nothing can be
 * sent, `reason` says whether the queue is empty or only blocked by limits.
 */
export function pickNextLead(candidates: readonly LeadCandidate[], options: PickOptions): NextPick {
  const skip = new Set(options.skip ?? []);
  const due = candidates
    .filter((c) => !skip.has(c.id) && isFollowUpDue(c, options.today, options.policy))
    .sort((a, b) => (a.nextFollowUpOn ?? '').localeCompare(b.nextFollowUpOn ?? '') || a.id - b.id);
  // the strongest reason first (the screening score), then queue order
  const queued = candidates.filter((c) => !skip.has(c.id) && c.status === 'queued').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id - b.id);

  const blocked = new Set<LeadChannel>();
  for (const lead of due) {
    if (canSend(lead.channel, options.limits, options.sentToday)) {
      return { ok: true, leadId: lead.id, kind: 'followup', followUpNumber: lead.followUpsSent + 1 };
    }
    blocked.add(lead.channel);
  }
  for (const lead of queued) {
    if (canSend(lead.channel, options.limits, options.sentToday)) return { ok: true, leadId: lead.id, kind: 'initial' };
    blocked.add(lead.channel);
  }
  return { ok: false, reason: blocked.size > 0 ? 'limit' : 'empty', blockedChannels: [...blocked] };
}

/** How many contacts the queue can still produce today, respecting per-channel limits. */
export function contactableToday(candidates: readonly LeadCandidate[], options: Omit<PickOptions, 'skip'>): number {
  const remaining = remainingToday(options.limits, options.sentToday);
  const waiting: ChannelCounts = {};
  for (const c of candidates) {
    if (c.status === 'queued' || isFollowUpDue(c, options.today, options.policy)) waiting[c.channel] = (waiting[c.channel] ?? 0) + 1;
  }
  return LEAD_CHANNELS.reduce((sum, ch) => sum + Math.min(remaining[ch], waiting[ch] ?? 0), 0);
}
