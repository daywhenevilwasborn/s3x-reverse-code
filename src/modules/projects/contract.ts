import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import {
  PAYMENT_STATUSES,
  PROJECT_KINDS,
  PROJECT_STAGES,
  type PaymentStatus,
  type ProjectKind,
  type ProjectStage,
} from '@shared/domain';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zDayKey, zHttpUrl, zId, zSearch, zTitle } from '@shared/schemas';

export interface Client {
  id: number;
  name: string;
  contact: string;
  email: string;
  notes: string;
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Money per currency: what has arrived, what is delivered but unpaid, what is still in work. */
export interface IncomeTotal {
  currency: string;
  paid: number;
  waiting: number;
  inWork: number;
  count: number;
}

export interface ProjectIncome {
  totals: IncomeTotal[];
  /** paid amounts by calendar month of the payment, newest first */
  months: { month: string; currency: string; paid: number; count: number }[];
  /** the latest payments */
  recent: { id: number; title: string; client: string | null; price: number; currency: string; paidAt: string }[];
}

export interface ProjectLink {
  label: string;
  url: string;
}

export interface Project {
  id: number;
  clientId: number | null;
  clientName: string | null;
  title: string;
  kind: ProjectKind;
  stage: ProjectStage;
  /** Major units (e.g. 2500.5); stored as integer minor units. */
  price: number | null;
  currency: string;
  deadline: DayKey | null;
  links: ProjectLink[];
  paymentStatus: PaymentStatus;
  invoiceNote: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export const PROJECT_EVENT_KINDS = ['created', 'stage', 'payment', 'deadline', 'note'] as const;
export type ProjectEventKind = (typeof PROJECT_EVENT_KINDS)[number];

export interface ProjectEvent {
  id: number;
  projectId: number;
  at: string;
  kind: ProjectEventKind;
  params: Record<string, string | null>;
  text: string;
}

const zMoney = z
  .number()
  .min(0)
  .max(100_000_000)
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, { message: 'money' });

const projectFields = z.object({
  clientId: zId.nullable(),
  title: zTitle,
  kind: z.enum(PROJECT_KINDS),
  stage: z.enum(PROJECT_STAGES),
  price: zMoney.nullable(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, { message: 'currency' }),
  deadline: zDayKey.nullable(),
  links: z.array(z.object({ label: z.string().trim().max(60), url: zHttpUrl })).max(20),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  invoiceNote: z.string().max(4000),
  notes: z.string().max(10000),
});
export const ProjectPatchSchema = projectFields.partial();
export const ProjectCreateSchema = projectFields.partial().required({ title: true });
export type ProjectPatch = z.output<typeof ProjectPatchSchema>;
export type ProjectCreate = z.output<typeof ProjectCreateSchema>;

const clientFields = z.object({
  name: zTitle,
  contact: z.string().trim().max(200),
  email: z.union([z.literal(''), z.email()]),
  notes: z.string().max(5000),
});
export const ClientSaveSchema = clientFields.partial().required({ name: true }).extend({ id: zId.optional() });
export type ClientSave = z.output<typeof ClientSaveSchema>;

export const ProjectQuerySchema = z
  .object({
    q: zSearch.optional(),
    stages: z.array(z.enum(PROJECT_STAGES)).max(6).optional(),
    clientId: zId.optional(),
    activeOnly: z.boolean().optional(),
  })
  .prefault({});
export type ProjectQuery = z.output<typeof ProjectQuerySchema>;

export const projectsContract = defineContract('projects', {
  list: query(ProjectQuerySchema).returns<Project[]>(),
  get: query(z.object({ id: zId })).returns<{ project: Project; events: ProjectEvent[] }>(),
  create: mutation(ProjectCreateSchema).returns<Project>(),
  update: mutation(z.object({ id: zId, patch: ProjectPatchSchema })).returns<Project>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  addNote: mutation(z.object({ id: zId, text: z.string().trim().min(1).max(2000) })).returns<ProjectEvent>(),
  removeEvent: mutation(z.object({ id: zId })).returns<void>(),
  /** id + title of active projects for pickers in other modules (tasks). */
  options: query(NoInput).returns<{ id: number; title: string }[]>(),
  /** The earnings report: totals per currency, by month, latest payments. */
  income: query(NoInput).returns<ProjectIncome>(),
  clients: query(NoInput).returns<Client[]>(),
  saveClient: mutation(ClientSaveSchema).returns<Client>(),
  removeClient: mutation(z.object({ id: zId })).returns<void>(),
});
