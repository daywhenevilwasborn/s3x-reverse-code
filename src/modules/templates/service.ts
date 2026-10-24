import type { Language, LeadChannel, TemplatePurpose } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso, type Clock } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import type { Template, TemplateInput, TemplateVariant } from './contract';
import type { TemplateCandidate } from './render';

interface TemplateRow {
  id: number;
  name: string;
  purpose: TemplatePurpose;
  language: Language;
  channel: LeadChannel | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface VariantRow {
  id: number;
  template_id: number;
  label: string;
  body: string;
  sort: number;
}

const toVariant = (r: VariantRow): TemplateVariant => ({ id: r.id, templateId: r.template_id, label: r.label, body: r.body, sort: r.sort });

export class TemplatesService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  private variantsOf(templateIds: number[]): Map<number, TemplateVariant[]> {
    const out = new Map<number, TemplateVariant[]>();
    if (templateIds.length === 0) return out;
    const rows = this.db
      .prepare(`SELECT * FROM template_variants WHERE template_id IN (${templateIds.map(() => '?').join(',')}) ORDER BY sort, id`)
      .all(...templateIds) as VariantRow[];
    for (const row of rows) {
      const list = out.get(row.template_id) ?? [];
      list.push(toVariant(row));
      out.set(row.template_id, list);
    }
    return out;
  }

  private assemble(rows: TemplateRow[]): Template[] {
    const variants = this.variantsOf(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      purpose: r.purpose,
      language: r.language,
      channel: r.channel,
      notes: r.notes,
      variants: variants.get(r.id) ?? [],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  list(filter: { language?: Language | undefined; purpose?: TemplatePurpose | undefined } = {}): Template[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.language) {
      where.push('language = ?');
      params.push(filter.language);
    }
    if (filter.purpose) {
      where.push('purpose = ?');
      params.push(filter.purpose);
    }
    const rows = this.db
      .prepare(`SELECT * FROM templates ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY purpose, language, name, id`)
      .all(...params) as TemplateRow[];
    return this.assemble(rows);
  }

  get(id: number): Template {
    const row = this.db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as TemplateRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `template #${id} not found`);
    return this.assemble([row])[0]!;
  }

  /** Lightweight list used by the outreach workflow. */
  candidates(purpose: TemplatePurpose): (TemplateCandidate & { name: string })[] {
    return this.db
      .prepare(
        `SELECT t.id, t.name, t.purpose, t.language, t.channel, COUNT(v.id) AS variantCount
         FROM templates t LEFT JOIN template_variants v ON v.template_id = t.id
         WHERE t.purpose = ? GROUP BY t.id ORDER BY t.id`,
      )
      .all(purpose) as (TemplateCandidate & { name: string })[];
  }

  variants(templateId: number): TemplateVariant[] {
    return this.variantsOf([templateId]).get(templateId) ?? [];
  }

  save(input: TemplateInput): Template {
    const now = nowIso(this.clock);
    const id = this.db.transaction(() => {
      let templateId = input.id;
      if (templateId) {
        const info = this.db
          .prepare('UPDATE templates SET name = ?, purpose = ?, language = ?, channel = ?, notes = ?, updated_at = ? WHERE id = ?')
          .run(input.name, input.purpose, input.language, input.channel, input.notes, now, templateId);
        if (info.changes === 0) throw new DeskError('NOT_FOUND', `template #${templateId} not found`);
      } else {
        templateId = Number(
          this.db
            .prepare('INSERT INTO templates (name, purpose, language, channel, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(input.name, input.purpose, input.language, input.channel, input.notes, now, now).lastInsertRowid,
        );
      }
      const existing = new Set(this.variants(templateId).map((v) => v.id));
      const kept = new Set<number>();
      input.variants.forEach((variant, sort) => {
        if (variant.id && existing.has(variant.id)) {
          this.db.prepare('UPDATE template_variants SET label = ?, body = ?, sort = ? WHERE id = ?').run(variant.label, variant.body, sort, variant.id);
          kept.add(variant.id);
        } else {
          this.db
            .prepare('INSERT INTO template_variants (template_id, label, body, sort) VALUES (?, ?, ?, ?)')
            .run(templateId, variant.label, variant.body, sort);
        }
      });
      for (const old of existing) {
        if (!kept.has(old)) this.db.prepare('DELETE FROM template_variants WHERE id = ?').run(old);
      }
      return templateId;
    })();
    return this.get(id);
  }

  duplicate(id: number, copySuffix: string): Template {
    const source = this.get(id);
    return this.save({
      name: `${source.name} ${copySuffix}`.slice(0, 200),
      purpose: source.purpose,
      language: source.language,
      channel: source.channel,
      notes: source.notes,
      variants: source.variants.map((v) => ({ label: v.label, body: v.body })),
    });
  }

  remove(id: number): void {
    const info = this.db.prepare('DELETE FROM templates WHERE id = ?').run(id);
    if (info.changes === 0) throw new DeskError('NOT_FOUND', `template #${id} not found`);
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM templates').get() as { n: number }).n;
  }
}
