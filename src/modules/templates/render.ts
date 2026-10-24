import type { Language, LeadChannel, TemplatePurpose } from '@shared/domain';

/**
 * Pure template logic: placeholder rendering, variant rotation and template choice.
 * Used by the Templates screen (preview) and by the Leads "Next lead" workflow.
 */
export const PLACEHOLDERS = ['name', 'niche', 'city', 'portfolio_url', 'finding', 'footer'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type TemplateVars = Record<Placeholder, string>;

export interface RenderResult {
  text: string;
  /** Known placeholders whose value is empty (left in the text so they are noticed). */
  missing: Placeholder[];
  /** `{something}` tokens that are not placeholders (typos). */
  unknown: string[];
}

const TOKEN = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

const isPlaceholder = (name: string): name is Placeholder => (PLACEHOLDERS as readonly string[]).includes(name);

export function renderTemplate(body: string, vars: Partial<TemplateVars>): RenderResult {
  const missing = new Set<Placeholder>();
  const unknown = new Set<string>();
  const text = body.replace(TOKEN, (token, rawName: string) => {
    const name = rawName.toLowerCase();
    if (!isPlaceholder(name)) {
      unknown.add(rawName);
      return token;
    }
    const value = (vars[name] ?? '').trim();
    if (!value) {
      missing.add(name);
      return `{${name}}`;
    }
    return value;
  });
  return { text, missing: [...missing], unknown: [...unknown] };
}

export interface VariantUsage {
  id: number;
  sort: number;
  /** ISO time this variant was last sent, null if never. */
  lastUsedAt: string | null;
}

/**
 * Picks the least recently used variant, never the one used for the previous message
 * (no back-to-back repeats) unless it is the only variant.
 */
export function pickVariant(variants: readonly VariantUsage[], previousVariantId: number | null): number | null {
  if (variants.length === 0) return null;
  const pool = variants.length > 1 ? variants.filter((v) => v.id !== previousVariantId) : [...variants];
  const sorted = [...pool].sort(
    (a, b) => (a.lastUsedAt ?? '').localeCompare(b.lastUsedAt ?? '') || a.sort - b.sort || a.id - b.id,
  );
  return sorted[0]?.id ?? null;
}

export interface TemplateCandidate {
  id: number;
  purpose: TemplatePurpose;
  language: Language;
  channel: LeadChannel | null;
  variantCount: number;
}

export interface TemplateChoice {
  templateId: number;
  /** True when no template exists in the lead's language and another language was used. */
  languageFallback: boolean;
}

/**
 * Best template for a message: same purpose; then same language (fallback: any language);
 * then a channel-specific template before a generic one. Templates without variants are ignored.
 */
export function chooseTemplate(
  templates: readonly TemplateCandidate[],
  want: { purpose: TemplatePurpose; language: Language; channel: LeadChannel },
): TemplateChoice | null {
  const usable = templates.filter(
    (t) => t.purpose === want.purpose && t.variantCount > 0 && (t.channel === null || t.channel === want.channel),
  );
  if (usable.length === 0) return null;
  const score = (t: TemplateCandidate) => (t.language === want.language ? 10 : 0) + (t.channel === want.channel ? 2 : 0);
  const best = [...usable].sort((a, b) => score(b) - score(a) || a.id - b.id)[0]!;
  return { templateId: best.id, languageFallback: best.language !== want.language };
}
