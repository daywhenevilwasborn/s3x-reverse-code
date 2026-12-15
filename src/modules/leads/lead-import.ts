import type { LeadStatus } from '@shared/domain';
import { type DayKey } from '@shared/dates';
import { nowIso } from '@main/core/clock';
import { searchText } from '@main/db/util';
import type { ImportPreview, ImportReport, Lead, LeadPatch } from './contract';
import { leadIdentity, type LeadImportRow, type ParsedLeads } from './csv';
import { afterSend, afterStatusChange, stateOf, type FollowUpPolicy, type OutreachState } from './followup';
import type { LeadsService, LeadsServiceDeps } from './service';

/** Re-import only moves a lead forward; paused/lost are decisions made by hand and are never overwritten. */
const STATUS_RANK: Record<LeadStatus, number> = { new: 0, queued: 1, sent: 2, replied: 3, call: 4, won: 5, paused: 9, lost: 9 };

/**
 * Importing a list of leads, part of the leads service: the preview of what an import would add, merge or skip, and
 * the import itself (a re-import only moves a lead forward, never over a decision made by hand).
 */
export class LeadImport {
  constructor(
    private readonly svc: LeadsService,
    private readonly deps: LeadsServiceDeps,
  ) {}

  /** Dry run: what an import would do, without writing anything. */
  previewParsed(parsed: ParsedLeads): ImportPreview {
    const existing = this.existingByIdentity();
    const seen = new Set<string>();
    let fresh = 0;
    let duplicates = 0;
    let updates = 0;
    const sample: ImportPreview['sample'] = [];
    for (const { lead } of parsed.rows) {
      const identity = leadIdentity(lead);
      const current = existing.get(identity);
      const duplicate = current !== undefined || seen.has(identity);
      seen.add(identity);
      if (!duplicate) fresh += 1;
      else {
        duplicates += 1;
        if (current && this.mergePlan(current, lead)) updates += 1;
      }
      if (sample.length < 6) sample.push({ name: lead.name, channel: lead.channel, city: lead.city, url: lead.url, duplicate });
    }
    return { total: parsed.rows.length + parsed.errors.length, fresh, duplicates, updates, errors: parsed.errors.slice(0, 50), errorCount: parsed.errors.length, sample };
  }

  private existingByIdentity(): Map<string, Lead> {
    const rows = this.deps.db.prepare('SELECT id FROM leads').all() as { id: number }[];
    const map = new Map<string, Lead>();
    for (const { id } of rows) {
      const lead = this.svc.get(id);
      map.set(leadIdentity(lead), lead);
    }
    return map;
  }

  /**
   * What a re-imported row adds to a lead that already exists: empty fields get filled, the status only moves
   * forward (never back from "replied" to "sent"), a newer last contact wins, unseen note lines are appended.
   * Returns null when the row brings nothing new.
   */
  private mergePlan(current: Lead, row: LeadImportRow): { patch: LeadPatch; lastContactOn: DayKey | null } | null {
    const patch: LeadPatch = {};
    if (!current.url && row.url) patch.url = row.url;
    if (!current.contact && row.contact) patch.contact = row.contact;
    if (!current.niche && row.niche) patch.niche = row.niche;
    if (!current.city && row.city) patch.city = row.city;
    const lines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const have = new Set(lines(current.notes));
    const extra = lines(row.notes).filter((l) => !have.has(l));
    if (extra.length > 0) patch.notes = [...lines(current.notes), ...extra].join('\n');
    if (STATUS_RANK[row.status] > STATUS_RANK[current.status]) patch.status = row.status;
    const newerContact = row.lastContactOn !== null && (current.lastContactOn === null || row.lastContactOn > current.lastContactOn);
    if (Object.keys(patch).length === 0 && !newerContact) return null;
    return { patch, lastContactOn: newerContact ? row.lastContactOn : null };
  }

  importParsed(parsed: ParsedLeads, file: string): ImportReport {
    const existing = this.existingByIdentity();
    const policy = this.svc.policy();
    const today = this.svc.today();
    let imported = 0;
    let duplicates = 0;
    let updated = 0;
    this.deps.db.transaction(() => {
      for (const { lead } of parsed.rows) {
        const identity = leadIdentity(lead);
        const current = existing.get(identity);
        if (current) {
          duplicates += 1;
          const plan = this.mergePlan(current, lead);
          if (plan && this.applyMerge(current, plan, policy, today)) updated += 1;
          continue;
        }
        const base: OutreachState = { status: 'new', followUpsSent: 0, lastContactOn: lead.lastContactOn, nextFollowUpOn: null, cooldownUntil: null };
        let state =
          lead.status === 'sent' ? afterSend(base, 'initial', lead.lastContactOn ?? today, policy) : afterStatusChange(base, lead.status, today, policy);
        if (lead.nextFollowUpOn) state = { ...state, nextFollowUpOn: lead.nextFollowUpOn };
        const id = this.svc.insert(lead, state, null);
        if (this.svc.addresses.isSuppressed(lead.contact)) {
          this.deps.db.prepare("UPDATE leads SET do_not_contact = 1, status = 'paused', next_followup_on = NULL WHERE id = ?").run(id);
        }
        existing.set(identity, this.svc.get(id));
        imported += 1;
      }
    })();
    if (imported > 0) this.deps.activity.add('leads', 'lead.imported', { count: imported });
    if (updated > 0) this.deps.activity.add('leads', 'lead.import_updated', { count: updated });
    return { file, imported, duplicates, updated, errors: parsed.errors, unknownColumns: parsed.unknownColumns };
  }

  private applyMerge(current: Lead, plan: { patch: LeadPatch; lastContactOn: DayKey | null }, policy: FollowUpPolicy, today: DayKey): boolean {
    let state = stateOf(current);
    if (plan.lastContactOn) state = { ...state, lastContactOn: plan.lastContactOn };
    if (plan.patch.status) state = afterStatusChange(state, plan.patch.status, today, policy);
    // a newer contact on a lead already in a sequence moves its next follow-up too
    else if (plan.lastContactOn && state.status === 'sent') state = afterSend({ ...state, followUpsSent: 0 }, 'initial', plan.lastContactOn, policy);
    const next = { ...current, ...plan.patch };
    this.deps.db
      .prepare(
        `UPDATE leads SET url = @url, contact = @contact, niche = @niche, city = @city, notes = @notes, status = @status,
           last_contact_on = @lastContactOn, next_followup_on = @nextFollowUpOn, followups_sent = @followUpsSent,
           cooldown_until = @cooldownUntil, search_text = @searchText, updated_at = @now
         WHERE id = @id`,
      )
      .run({
        id: current.id,
        url: next.url,
        contact: next.contact,
        niche: next.niche,
        city: next.city,
        notes: next.notes,
        status: state.status,
        lastContactOn: state.lastContactOn,
        nextFollowUpOn: state.nextFollowUpOn,
        followUpsSent: state.followUpsSent,
        cooldownUntil: state.cooldownUntil,
        searchText: searchText(next.name, next.url, next.contact, next.niche, next.city, next.notes),
        now: nowIso(this.deps.clock),
      });
    if (state.status !== current.status) this.deps.activity.add('leads', 'lead.status', { name: current.name, status: state.status }, current.id);
    return true;
  }
}
