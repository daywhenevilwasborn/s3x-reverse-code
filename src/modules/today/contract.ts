import type { DayKey } from '@shared/dates';
import type { LeadChannel, LeadStatus } from '@shared/domain';
import { defineContract, NoInput, query } from '@shared/ipc';
import type { OutreachMeter } from '@shared/types';
import type { AltarEntry } from '@modules/altar/contract';

export interface TodayData {
  date: DayKey;
  /** what may still go out today within the limits, per channel */
  meters: OutreachMeter[];
  contactable: number;
  /** e-mail rests over the holidays: when it goes again (ISO) */
  mailRestsTill: string | null;
  queued: number;
  followUps: { id: number; name: string; channel: LeadChannel; dueOn: DayKey; overdueDays: number }[];
  /** follow-ups exist at all (no reminders when the policy has no offsets) */
  followUpsOn: boolean;
  /** what the site check found among the leads still to write to */
  screening: { strong: number; checkAlive: number; pending: number; nosite: number; top: { id: number; name: string; city: string; score: number; checkAlive: boolean }[] };
  /** leads that answered: the ball is on our side */
  replies: { id: number; name: string; status: LeadStatus; lastContactOn: DayKey | null }[];
  /** our letter got an automatic reply: write once on the channel it named, the text is ready (sent by hand) */
  secondChannel: { id: number; name: string; channel: 'facebook' | 'instagram' | 'email'; contact: string; text: string }[];
  /** offers on freelance platforms that have been waiting too long */
  silentBids: { id: number; title: string; platform: string; price: number; currency: string; waitingDays: number }[];
  /** orders a terminal read in full that suit us and wait for the owner's yes or no */
  orders: { total: number; top: { id: number; title: string; price: number | null; judgedAt: string }[] };
  gigs: { fresh: number; top: { id: number; title: string; source: string; budget: string; score: number; url: string }[] };
  tasks: { id: number; title: string; dueOn: DayKey | null }[];
  /** what waits for the owner's decision on the Altar, newest first: letters, ideas, finished work, the Eye's actions */
  altar: { total: number; top: { key: string; kind: AltarEntry['kind']; title: string; from: string; createdAt: string }[] };
  /** actions of the Eye waiting for a yes */
  pending: number;
}

export const todayContract = defineContract('today', {
  get: query(NoInput).returns<TodayData>(),
});
