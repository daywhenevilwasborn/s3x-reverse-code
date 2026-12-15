import { addDays, type DayKey } from '@shared/dates';
import type { LeadStatus } from '@shared/domain';
import type { Lead } from './contract';

/**
 * Follow-up scheduler — pure functions over a lead's outreach state.
 *
 *   initial message sent ─(+offsets[0] days)→ follow-up 1 due
 *   follow-up 1 sent      ─(+offsets[1] days)→ follow-up 2 due
 *   last follow-up sent   ─(+replyWindowDays, no reply)→ cooled down: status `paused` until cooldownUntil
 *
 * Offsets count from the previous contact. Any reply-like status stops the sequence.
 */
export interface FollowUpPolicy {
  offsets: readonly number[];
  replyWindowDays: number;
  cooldownDays: number;
}

export const DEFAULT_FOLLOW_UP_POLICY: FollowUpPolicy = { offsets: [4, 9], replyWindowDays: 7, cooldownDays: 30 };

export interface OutreachState {
  status: LeadStatus;
  /** Follow-ups already sent after the initial message. */
  followUpsSent: number;
  lastContactOn: DayKey | null;
  nextFollowUpOn: DayKey | null;
  cooldownUntil: DayKey | null;
}

export type SendKind = 'initial' | 'followup';

/** State after a message was marked as sent on `today`. */
export function afterSend(state: OutreachState, kind: SendKind, today: DayKey, policy: FollowUpPolicy): OutreachState {
  const followUpsSent = kind === 'initial' ? 0 : state.followUpsSent + 1;
  const offset = policy.offsets[followUpsSent];
  return {
    status: 'sent',
    followUpsSent,
    lastContactOn: today,
    nextFollowUpOn: offset === undefined ? null : addDays(today, offset),
    cooldownUntil: null,
  };
}

/** State after the status was changed by hand (or by an accepted proposal). */
export function afterStatusChange(state: OutreachState, status: LeadStatus, today: DayKey, policy: FollowUpPolicy): OutreachState {
  switch (status) {
    case 'new':
    case 'queued':
      // a fresh start: the sequence begins again with the next initial message
      return { status, followUpsSent: 0, lastContactOn: state.lastContactOn, nextFollowUpOn: null, cooldownUntil: null };
    case 'sent':
      return state.status === 'sent' ? state : afterSend(state, 'initial', state.lastContactOn ?? today, policy);
    case 'paused':
      return { ...state, status, nextFollowUpOn: null };
    case 'replied':
    case 'call':
    case 'won':
    case 'lost':
      return { ...state, status, nextFollowUpOn: null, cooldownUntil: null };
  }
}

/** Number (1-based) of the follow-up that would be sent next, or null if the sequence is over. */
export function nextFollowUpNumber(state: OutreachState, policy: FollowUpPolicy): number | null {
  return state.status === 'sent' && state.followUpsSent < policy.offsets.length ? state.followUpsSent + 1 : null;
}

export function isFollowUpDue(state: OutreachState, today: DayKey, policy: FollowUpPolicy): boolean {
  return nextFollowUpNumber(state, policy) !== null && state.nextFollowUpOn !== null && state.nextFollowUpOn <= today;
}

/** Day on which a lead that got every follow-up without replying is cooled down. */
export function coolDownOn(state: OutreachState, policy: FollowUpPolicy): DayKey | null {
  if (state.status !== 'sent' || state.followUpsSent < policy.offsets.length || !state.lastContactOn) return null;
  return addDays(state.lastContactOn, policy.replyWindowDays);
}

/** Time-based transition: cools a lead down when the reply window after the last follow-up passed. */
export function evaluate(state: OutreachState, today: DayKey, policy: FollowUpPolicy): OutreachState {
  const due = coolDownOn(state, policy);
  if (due !== null && today >= due) {
    return { ...state, status: 'paused', nextFollowUpOn: null, cooldownUntil: addDays(today, policy.cooldownDays) };
  }
  return state;
}

export function isCooldownOver(state: OutreachState, today: DayKey): boolean {
  return state.status === 'paused' && state.cooldownUntil !== null && state.cooldownUntil <= today;
}

/** A lead's outreach state, as the scheduler reads it. */
export const stateOf = (l: Lead): OutreachState => ({
  status: l.status,
  followUpsSent: l.followUpsSent,
  lastContactOn: l.lastContactOn,
  nextFollowUpOn: l.nextFollowUpOn,
  cooldownUntil: l.cooldownUntil,
});
