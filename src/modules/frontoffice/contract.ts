import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { FoOffer, SiteSignals } from './logic';
import type { DeskState } from './desk-sync';

export const FO_STATUSES = ['new', 'call', 'callback', 'interested', 'demo', 'won', 'no'] as const;
export type FoStatus = (typeof FO_STATUSES)[number];
export type FoBriefState = '' | 'draft' | 'ok' | 'bad';
/** who marked the status: the owner, the caller at his workplace, an agent, or the leads list mirrored here */
export type FoActor = 'owner' | 'caller' | 'agent' | 'leads';

export interface FoAnswer {
  prompt: string;
  engine: string;
  names: string[];
  sources: { title: string; url: string }[];
  at: string;
}

export interface FoProspect {
  id: number;
  niche: string;
  city: string;
  name: string;
  website: string;
  phone: string;
  email: string;
  signals: SiteSignals;
  /** what to sell first and what to fall back to (from the gaps) */
  offer: FoOffer;
  aiAsked: number;
  aiMentioned: number;
  competitors: string[];
  need: number;
  pitch: string;
  gapsRu: string;
  status: FoStatus;
  statusBy: string;
  note: string;
  /** the coach's three lines for the call (English) */
  brief: string;
  briefState: FoBriefState;
  briefBy: string;
  /** an agent's remark: not a company to call, and why */
  flag: string;
  /** the same company in the general leads list, if it is there */
  leadId: number | null;
  updatedAt: string;
}

export interface FoCoachTrust {
  /** reviewed briefs of the last window */
  ok: number;
  bad: number;
  /** briefs go to the caller without a look */
  trusted: boolean;
  waiting: number;
}

export interface FoBoard {
  prospects: FoProspect[];
  /** the latest answers per market (niche + city) */
  markets: { niche: string; city: string; at: string; answers: FoAnswer[] }[];
  hasEngine: boolean;
  counts: Record<FoStatus, number>;
  coach: FoCoachTrust;
}

export interface FoRunResult {
  asked: number;
  recommended: string[];
  found: number;
  added: number;
  skipped: number;
  errors: string[];
}

export const frontofficeContract = defineContract('frontoffice', {
  board: query(NoInput).returns<FoBoard>(),
  /** ask the AI assistant about one market, find the local companies, compare: the whole round for one niche in one city */
  run: mutation(z.object({ niche: z.string().min(2).max(30), city: z.string().trim().min(2).max(60), limit: z.number().int().min(3).max(40).prefault(15) })).returns<FoRunResult>(),
  /** ask the assistant again only (the answers change from week to week) */
  ask: mutation(z.object({ niche: z.string().min(2).max(30), city: z.string().trim().min(2).max(60) })).returns<{ asked: number; recommended: string[] }>(),
  /** compare every company again with the answers already kept (no new questions to the assistant) */
  refresh: mutation(NoInput).returns<{ markets: number }>(),
  setStatus: mutation(z.object({ id: zId, status: z.enum(FO_STATUSES), note: z.string().max(2000).optional(), by: z.enum(['owner', 'caller']).prefault('owner') })).returns<FoProspect>(),
  /** the owner's look at a coach's brief: ok teaches trust, bad (with what was wrong) teaches the coach */
  judgeBrief: mutation(z.object({ id: zId, ok: z.boolean(), why: z.string().max(500).prefault('') })).returns<FoProspect>(),
  /** take an agent's «not a company to call» back */
  unflag: mutation(z.object({ id: zId })).returns<FoProspect>(),
  remove: mutation(z.object({ id: zId })).returns<{ ok: true }>(),
  /** the online caller's desk: is it set up, the friend's link, the last exchange */
  deskState: query(NoInput).returns<DeskState>(),
  /** exchange with the online desk now (take his marks, push the list) */
  deskSync: mutation(NoInput).returns<DeskState>(),
});
