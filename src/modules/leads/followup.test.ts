import { describe, expect, it } from 'vitest';
import {
  afterSend,
  afterStatusChange,
  coolDownOn,
  DEFAULT_FOLLOW_UP_POLICY as policy,
  evaluate,
  isCooldownOver,
  isFollowUpDue,
  nextFollowUpNumber,
  type OutreachState,
} from './followup';

const fresh: OutreachState = { status: 'queued', followUpsSent: 0, lastContactOn: null, nextFollowUpOn: null, cooldownUntil: null };

describe('follow-up scheduler', () => {
  it('with no offsets sends once, never schedules a reminder and cools the lead down', () => {
    const none = { ...policy, offsets: [] as number[] };
    const s = afterSend(fresh, 'initial', '2026-10-22', none);
    expect(s.nextFollowUpOn).toBeNull();
    expect(nextFollowUpNumber(s, none)).toBeNull();
    expect(isFollowUpDue(s, '2026-12-31', none)).toBe(false);
    expect(evaluate(s, '2026-10-29', none).status).toBe('paused');
  });

  it('schedules follow-up 1 four days after the initial message', () => {
    const s = afterSend(fresh, 'initial', '2026-10-15', policy);
    expect(s).toEqual({ status: 'sent', followUpsSent: 0, lastContactOn: '2026-10-15', nextFollowUpOn: '2026-10-19', cooldownUntil: null });
    expect(nextFollowUpNumber(s, policy)).toBe(1);
  });

  it('schedules follow-up 2 nine days after follow-up 1, across a month boundary', () => {
    const s1 = afterSend(fresh, 'initial', '2026-10-25', policy);
    expect(s1.nextFollowUpOn).toBe('2026-10-29');
    const s2 = afterSend(s1, 'followup', '2026-10-29', policy);
    expect(s2.followUpsSent).toBe(1);
    expect(s2.nextFollowUpOn).toBe('2026-11-07');
  });

  it('stops after two follow-ups and cools the lead down when no reply comes', () => {
    let s = afterSend(fresh, 'initial', '2026-10-01', policy);
    s = afterSend(s, 'followup', '2026-10-05', policy);
    s = afterSend(s, 'followup', '2026-10-14', policy);
    expect(s.followUpsSent).toBe(2);
    expect(s.nextFollowUpOn).toBeNull();
    expect(nextFollowUpNumber(s, policy)).toBeNull();
    expect(coolDownOn(s, policy)).toBe('2026-10-21');
    expect(evaluate(s, '2026-10-20', policy)).toBe(s);
    const cooled = evaluate(s, '2026-10-21', policy);
    expect(cooled.status).toBe('paused');
    expect(cooled.cooldownUntil).toBe('2026-11-20');
    expect(isCooldownOver(cooled, '2026-11-19')).toBe(false);
    expect(isCooldownOver(cooled, '2026-11-20')).toBe(true);
  });

  it('knows when a follow-up is due (including overdue)', () => {
    const s = afterSend(fresh, 'initial', '2026-10-10', policy);
    expect(isFollowUpDue(s, '2026-10-13', policy)).toBe(false);
    expect(isFollowUpDue(s, '2026-10-14', policy)).toBe(true);
    expect(isFollowUpDue(s, '2026-10-20', policy)).toBe(true);
  });

  it('a reply stops the sequence; re-queueing resets it', () => {
    const sent = afterSend(fresh, 'initial', '2026-10-10', policy);
    const replied = afterStatusChange(sent, 'replied', '2026-10-11', policy);
    expect(replied.nextFollowUpOn).toBeNull();
    expect(isFollowUpDue(replied, '2026-10-30', policy)).toBe(false);
    expect(evaluate(replied, '2026-12-30', policy).status).toBe('replied');
    const requeued = afterStatusChange(replied, 'queued', '2026-10-12', policy);
    expect(requeued).toMatchObject({ status: 'queued', followUpsSent: 0, nextFollowUpOn: null });
  });

  it('respects a custom policy (three follow-ups, other offsets)', () => {
    const custom = { offsets: [2, 3, 5], replyWindowDays: 3, cooldownDays: 10 };
    let s = afterSend(fresh, 'initial', '2026-01-01', custom);
    expect(s.nextFollowUpOn).toBe('2026-01-03');
    s = afterSend(s, 'followup', '2026-01-03', custom);
    s = afterSend(s, 'followup', '2026-01-06', custom);
    expect(s.nextFollowUpOn).toBe('2026-01-11');
    s = afterSend(s, 'followup', '2026-01-11', custom);
    expect(evaluate(s, '2026-01-14', custom).status).toBe('paused');
  });
});
