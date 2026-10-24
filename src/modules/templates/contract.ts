import { z } from 'zod';
import { LANGUAGES, LEAD_CHANNELS, TEMPLATE_PURPOSES, type Language, type LeadChannel, type TemplatePurpose } from '@shared/domain';
import { defineContract, mutation, query } from '@shared/ipc';
import { zId, zTitle } from '@shared/schemas';

export interface TemplateVariant {
  id: number;
  templateId: number;
  label: string;
  body: string;
  sort: number;
}

export interface Template {
  id: number;
  name: string;
  purpose: TemplatePurpose;
  language: Language;
  /** null = any channel */
  channel: LeadChannel | null;
  notes: string;
  variants: TemplateVariant[];
  createdAt: string;
  updatedAt: string;
}

export const VariantInputSchema = z.object({
  id: zId.optional(),
  label: z.string().trim().min(1, { message: 'required' }).max(60),
  body: z.string().trim().min(1, { message: 'required' }).max(4000),
});

export const TemplateInputSchema = z.object({
  id: zId.optional(),
  name: zTitle,
  purpose: z.enum(TEMPLATE_PURPOSES),
  language: z.enum(LANGUAGES),
  channel: z.enum(LEAD_CHANNELS).nullable(),
  notes: z.string().max(2000).prefault(''),
  variants: z.array(VariantInputSchema).min(1, { message: 'variantsRequired' }).max(12),
});
export type TemplateInput = z.output<typeof TemplateInputSchema>;

export const templatesContract = defineContract('templates', {
  list: query(z.object({ language: z.enum(LANGUAGES).optional(), purpose: z.enum(TEMPLATE_PURPOSES).optional() }).prefault({})).returns<Template[]>(),
  get: query(z.object({ id: zId })).returns<Template>(),
  /** Creates (no id) or replaces a template together with its full list of variants. */
  save: mutation(TemplateInputSchema).returns<Template>(),
  duplicate: mutation(z.object({ id: zId })).returns<Template>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
});
