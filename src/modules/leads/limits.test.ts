import { describe, expect, it } from 'vitest';
import { DEFAULT_FOLLOW_UP_POLICY as policy } from './followup';
import { canSend, contactableToday, outreachMeters, pickNextLead, remainingToday, type LeadCandidate } from './limits';

const limits = { facebook: 3, instagram: 3, email: 6, useme: 5, other: 5 };
const today = '2026-10-15';

const queued = (id: number, channel: LeadCandidate['channel']): LeadCandidate => ({
  id,
  channel,
  status: 'queued',
  followUpsSent: 0,
  lastContactOn: null,
  nextFollowUpOn: null,
  cooldownUntil: null,
});

const sent = (id: number, channel: LeadCandidate['channel'], nextFollowUpOn: string, followUpsSent = 0): LeadCandidate => ({
  id,
  channel,
  status: 'sent',
  followUpsSent,
  lastContactOn: '2026-10-01',
  nextFollowUpOn,
  cooldownUntil: null,
});

describe('daily limits', () => {
  it('computes remaining capacity and meters per channel', () => {
    const sentToday = { facebook: 3, email: 2 };
    expect(remainingToday(limits, sentToday)).toMatchObject({ facebook: 0, email: 4, instagram: 3 });
    expect(canSend('facebook', limits, sentToday)).toBe(false);
    expect(canSend('email', limits, sentToday)).toBe(true);
    expect(outreachMeters(limits, sentToday).find((m) => m.channel === 'email')).toEqual({ channel: 'email', sent: 2, limit: 6 });
  });

  it('a limit of 0 disables a channel', () => {
    expect(canSend('useme', { ...limits, useme: 0 }, {})).toBe(false);
  });
});

describe('next lead pick', () => {
  it('prefers due follow-ups (oldest first) over queued leads', () => {
    const pick = pickNextLead([queued(1, 'email'), sent(7, 'email', '2026-10-15'), sent(5, 'email', '2026-10-12', 1)], {
      today,
      limits,
      sentToday: {},
      policy,
    });
    expect(pick).toEqual({ ok: true, leadId: 5, kind: 'followup', followUpNumber: 2 });
  });

  it('skips channels that reached the daily limit', () => {
    const pick = pickNextLead([queued(1, 'facebook'), queued(2, 'email')], { today, limits, sentToday: { facebook: 3 }, policy });
    expect(pick).toEqual({ ok: true, leadId: 2, kind: 'initial' });
  });

  it('reports "limit" when only blocked channels have work, "empty" otherwise', () => {
    expect(pickNextLead([queued(1, 'facebook')], { today, limits, sentToday: { facebook: 3 }, policy })).toEqual({
      ok: false,
      reason: 'limit',
      blockedChannels: ['facebook'],
    });
    expect(pickNextLead([sent(1, 'email', '2026-10-20')], { today, limits, sentToday: {}, policy })).toEqual({
      ok: false,
      reason: 'empty',
      blockedChannels: [],
    });
  });

  it('honours skipped leads and ignores finished sequences', () => {
    const candidates = [queued(1, 'email'), queued(2, 'email'), sent(3, 'email', '2026-10-01', 2)];
    expect(pickNextLead(candidates, { today, limits, sentToday: {}, policy, skip: [1] })).toEqual({ ok: true, leadId: 2, kind: 'initial' });
  });

  it('counts how many contacts are still possible today', () => {
    const candidates = [queued(1, 'facebook'), queued(2, 'facebook'), queued(3, 'facebook'), sent(4, 'email', '2026-10-14')];
    expect(contactableToday(candidates, { today, limits, sentToday: { facebook: 2 }, policy })).toBe(2);
  });
});
