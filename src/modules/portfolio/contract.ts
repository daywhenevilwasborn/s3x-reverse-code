import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';

/** Where the portfolio lives and where its counter answers (lab-showcase/portfolio-v2/functions). */
export const PORTFOLIO_URL = 'https://madetobetouched.pages.dev';

export interface PortfolioVisit {
  id: number;
  at: string;
  ref: string;
  src: string;
  lang: string;
  country: string;
  city: string;
  org: string;
  device: string;
  os: string;
  browser: string;
  sec: number;
  scroll: number;
  seen: string[];
  clicks: string[];
  /** a company we wrote to ('' when none) */
  matchName: string;
  matchKind: '' | 'watch' | 'lead';
}

export interface PortfolioCount {
  label: string;
  count: number;
}

export interface PortfolioWatch {
  id: number;
  name: string;
  note: string;
  /** visits from this company's network so far */
  visits: number;
  lastAt: string;
}

export interface PortfolioSync {
  configured: boolean;
  lastAt: string;
  lastError: string;
  took: number;
}

export interface PortfolioBoard {
  url: string;
  /** the owner's own visits («это был я»), kept out of every count */
  mine: number;
  sync: PortfolioSync;
  totals: {
    today: { views: number; visitors: number };
    week: { views: number; visitors: number };
    month: { views: number; visitors: number };
    all: number;
    /** median seconds on the page of the last 30 days */
    medianSec: number;
    /** share of the last 30 days' visits that reached the contact section, % */
    contactPct: number;
  };
  /** the last 30 days, oldest first */
  days: { day: string; views: number; visitors: number }[];
  refs: PortfolioCount[];
  srcs: PortfolioCount[];
  places: PortfolioCount[];
  orgs: PortfolioCount[];
  devices: PortfolioCount[];
  clicks: PortfolioCount[];
  recent: PortfolioVisit[];
  watch: PortfolioWatch[];
}

export const portfolioContract = defineContract('portfolio', {
  board: query(NoInput).returns<PortfolioBoard>(),
  /** collect the new visits from the site now */
  sync: mutation(NoInput).returns<PortfolioSync>(),
  watchAdd: mutation(z.object({ name: z.string().trim().min(2).max(80), note: z.string().trim().max(200).prefault('') })).returns<{ id: number }>(),
  watchRemove: mutation(z.object({ id: zId })).returns<{ ok: true }>(),
  /** «это был я»: the visit (and that browser's other visits of the day) leave the counts; mine = false brings them back */
  markMine: mutation(z.object({ id: zId, mine: z.boolean().prefault(true) })).returns<{ changed: number }>(),
  /** every visit marked as the owner's comes back into the counts */
  unmarkAll: mutation(NoInput).returns<{ changed: number }>(),
});
