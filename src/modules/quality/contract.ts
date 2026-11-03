import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';

export type Severity = 'high' | 'medium' | 'low';
export type RuleArea = 'seo' | 'security' | 'a11y' | 'perf' | 'code';

/** One entry of the knowledge base: what the problem is, why it matters and how to fix it. */
export interface Rule {
  id: string;
  area: RuleArea;
  severity: Severity;
  title: string;
  /** why it matters (plain words) */
  why: string;
  /** how to fix it */
  fix: string;
  /** a short correct example, when there is one */
  example?: string;
  /** public documentation to read more */
  source: string;
}

export interface Finding {
  ruleId: string;
  /** the page address or the file path */
  where: string;
  /** how many times it occurs there */
  count: number;
  /** a short piece of the offending text, when there is one */
  snippet?: string;
}

/** How a check differs from the previous check of the same address. */
export interface QualityChange {
  previousId: number;
  previousScore: number;
  previousAt: string;
  /** rules that were reported before and are gone now */
  fixed: string[];
  /** rules that are reported now and were not before */
  added: string[];
}

export interface QualityReport {
  id: number;
  target: string;
  kind: 'url' | 'folder';
  startedAt: string;
  finishedAt: string;
  /** 0-100 */
  score: number;
  pages: number;
  files: number;
  /** the main page was also opened in a real browser (measurements, drawn HTML) */
  rendered: boolean;
  counts: Record<Severity, number>;
  findings: Finding[];
  /** the previous check of the same address, when there was one */
  change: QualityChange | null;
}

export const QualityRunSchema = z.object({
  /** a web address (https://…) or a folder with a built site or source code */
  target: z.string().min(3).max(500),
  /** the whole site: sitemap + links of every page (up to 40), duplicates across pages, Google PageSpeed */
  deep: z.boolean().default(false),
});
export type QualityRun = z.output<typeof QualityRunSchema>;

export const PitchSchema = z.object({ id: z.number().int().positive(), language: z.enum(['pl', 'en']) });
export interface QualityPitch {
  score: number;
  host: string;
  items: { ruleId: string; text: string }[];
  text: string;
}

export const qualityContract = defineContract('quality', {
  run: mutation(QualityRunSchema).returns<QualityReport>(),
  history: query(NoInput).returns<QualityReport[]>(),
  rules: query(NoInput).returns<Rule[]>(),
  /** Writes the report as a Markdown file on the Desktop and returns its path. */
  /** A short paragraph for the first letter to the owner of the site, from what this check found (empty when the site is in good shape). */
  pitch: query(PitchSchema).returns<QualityPitch>(),
  exportReport: mutation(z.object({ id: z.number().int().positive() })).returns<{ path: string }>(),
});
