import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import type { PendingActionDto } from '@shared/types';

export interface SiteStatus {
  url: string;
  /** the site answers at `url` */
  up: boolean;
  /** this app started the site and it is still running */
  running: boolean;
  /** a project folder is set and looks like the site */
  canStart: boolean;
  /** the operator secret is stored */
  hasSecret: boolean;
}

export interface SiteUser {
  nickname: string;
  designation: string;
  createdAt: string;
}

export interface SiteProfile {
  designation: string;
  nickname: string;
  /** a path on the site (`/avatars/x.jpg`) or a full URL */
  avatarUrl: string | null;
  /** the avatar fetched by the app itself as a data URL (the window may not load pictures from the site) */
  avatarData?: string | null;
  bio: string | null;
  createdAt: string;
  reserved: boolean;
  signature: string | null;
  background: string | null;
  passPublic: boolean;
  fragments: { type: string; value: string }[];
}

export interface SiteCoupon {
  number: string;
  holder: string;
  nickname: string;
  stock: 'thermal' | 'carbon' | 'kraft';
  title: string;
  detail: string | null;
  code: string;
  validUntil: string;
  usedAt: string | null;
  createdAt: string;
}

export interface SiteTicket {
  number: string;
  kind: string;
  collection: string;
  entry: string;
  code: string;
  /** current owner (null while a gift waits for its recipient) */
  holder: string | null;
  nickname: string | null;
  purchaser: string;
  giftPending: boolean;
  createdAt: string;
  tornAt: string | null;
  deliveredAt: string | null;
  confirmedAt: string | null;
}

export const TICKET_KINDS = ['ORDER TICKET', 'ACCESS TICKET', 'DROP TICKET'] as const;

/** `S3X-000023` */
const zHolder = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^S3X-\d{6}$/, { message: 'S3X-000000' });

export const TicketProposalSchema = z.object({
  designation: zHolder,
  collection: z.string().trim().min(1).max(60),
  entry: z.string().trim().min(1).max(120),
  kind: z.enum(TICKET_KINDS).default('ORDER TICKET'),
});
export const CouponProposalSchema = z.object({
  designation: zHolder,
  title: z.string().trim().min(1).max(80),
  detail: z.string().trim().max(200).optional(),
  stock: z.enum(['thermal', 'carbon', 'kraft']).default('thermal'),
  days: z.number().int().min(1).max(365).default(90),
});
export const DeliverProposalSchema = z.object({ number: z.number().int().min(1).max(10_000_000) });

export const siteContract = defineContract('site', {
  status: query(NoInput).returns<SiteStatus>(),
  /** Runs `npm run dev` in the site folder (settings → Глаз → Сайт). */
  start: mutation(NoInput).returns<SiteStatus>(),
  stop: mutation(NoInput).returns<SiteStatus>(),
  /** Folder dialog; saves the choice into the settings and returns it. */
  chooseDir: mutation(NoInput).returns<string | null>(),
  newUsers: query(z.object({ sinceHours: z.number().int().min(1).max(720).default(72) }).prefault({})).returns<{ users: SiteUser[] }>(),
  /** A holder's public profile, for drawing the pass card. */
  profile: query(z.object({ designation: zHolder })).returns<SiteProfile>(),
  /** Issued coupons with their one-time codes (all holders, or one). */
  coupons: query(z.object({ designation: zHolder.optional() }).prefault({})).returns<{ coupons: SiteCoupon[] }>(),
  /** Issued tickets with their state (all holders, or one). */
  tickets: query(z.object({ designation: zHolder.optional() }).prefault({})).returns<{ tickets: SiteTicket[] }>(),
  /** Each of these only queues a proposal: nothing reaches the site before a click. */
  proposeTicket: mutation(TicketProposalSchema).returns<PendingActionDto>(),
  proposeCoupon: mutation(CouponProposalSchema).returns<PendingActionDto>(),
  proposeDeliver: mutation(DeliverProposalSchema).returns<PendingActionDto>(),
});
