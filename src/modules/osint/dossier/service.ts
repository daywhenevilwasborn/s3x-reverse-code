import { bidsService } from '@modules/bids/api';
import { gigsService } from '@modules/gigs/api';
import { GigQuerySchema } from '@modules/gigs/contract';
import { leadsService } from '@modules/leads/api';
import { LeadQuerySchema } from '@modules/leads/contract';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import type { Resolve } from '@main/web/public-address';
import { DeskError } from '@shared/ipc';
import type { CaseFact, CaseFlag, CaseFull, CaseKind, CaseRow } from '../contract';
import type { Places } from '../places';
import { collect, type Collected, type OwnLook } from './collect';
import { judge, judgePerson } from './judge';
import { collectPerson, personSubject, recognisePerson } from './person';
import { recognise, subjectOf, type Asked } from './recognise';

interface Row {
  id: number;
  kind: CaseKind;
  subject: string;
  title: string;
  lon: number | null;
  lat: number | null;
  note: string;
  facts: string;
  flags: string;
  silent: string;
  created_at: string;
  checked_at: string;
}

const LIST_MAX = 500;
const ADS_MAX = 20;

const toRow = (r: Row): CaseRow => ({
  id: r.id,
  query: r.subject,
  kind: r.kind,
  title: r.title,
  lon: r.lon,
  lat: r.lat,
  note: r.note,
  flags: JSON.parse(r.flags) as CaseFlag[],
  createdAt: r.created_at,
  checkedAt: r.checked_at,
});
const toFull = (r: Row, ads: CaseFull['ads']): CaseFull => ({ ...toRow(r), facts: JSON.parse(r.facts) as CaseFact[], ads, silent: JSON.parse(r.silent) as string[] });

export class DossierService {
  private readonly busy = new Map<string, Promise<CaseFull>>();

  constructor(
    private readonly ctx: AppContext,
    private readonly places: Places,
    private readonly resolve?: Resolve,
  ) {}

  list(): CaseRow[] {
    return (this.ctx.db.prepare('SELECT * FROM osint_cases ORDER BY checked_at DESC, id DESC LIMIT ?').all(LIST_MAX) as Row[]).map(toRow);
  }

  get(id: number): CaseFull {
    const row = this.ctx.db.prepare('SELECT * FROM osint_cases WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `osint case ${id}`);
    return toFull(row, this.ctx.db.prepare('SELECT url, title FROM osint_checks WHERE case_id = ? ORDER BY checked_at DESC, url LIMIT ?').all(id, ADS_MAX) as CaseFull['ads']);
  }

  /** `ad` = the address of the order or the vacancy it is made for. */
  investigate(query: string, ad = ''): Promise<CaseFull> {
    return this.look(recognise(query), ad);
  }

  /** Our own base is not searched here: a person's dossier holds only what is open to everybody. */
  async person(query: string): Promise<CaseFull> {
    const asked = recognisePerson(query);
    return this.once('person', personSubject(asked), async () => ({ ...(await collectPerson(this.ctx, asked)), lon: null, lat: null }));
  }

  recheck(id: number): Promise<CaseFull> {
    const { kind, query } = this.get(id);
    return kind === 'person' ? this.person(query) : this.look(recognise(query));
  }

  note(id: number, note: string): void {
    this.get(id);
    this.ctx.db.prepare('UPDATE osint_cases SET note = ? WHERE id = ?').run(note, id);
  }

  remove(id: number): void {
    this.ctx.db.prepare('DELETE FROM osint_cases WHERE id = ?').run(id);
  }

  private look(asked: Asked, ad = ''): Promise<CaseFull> {
    const { kind, subject } = subjectOf(asked);
    return this.once(kind, subject, () =>
      collect({ http: this.ctx, places: this.places, own: (words) => this.own(words, ad), ...(this.resolve ? { resolve: this.resolve } : {}), ...(this.ctx.platform.lookAtSite ? { sight: (url, look) => this.ctx.platform.lookAtSite!(url, look) } : {}) }, asked),
    );
  }

  /** Two askings of one subject at the same time wait for one answer. */
  private once(kind: CaseKind, subject: string, find: () => Promise<Collected>): Promise<CaseFull> {
    const key = `${kind} ${subject}`;
    const running = this.busy.get(key);
    if (running) return running;
    const job = this.write(kind, subject, find).finally(() => this.busy.delete(key));
    this.busy.set(key, job);
    return job;
  }

  private async write(kind: CaseKind, subject: string, find: () => Promise<Collected>): Promise<CaseFull> {
    const found = await find();
    const flags = kind === 'person' ? judgePerson(subject, found.facts) : judge(found.facts, found.silent, this.ctx.clock.now());
    const now = nowIso(this.ctx.clock);
    this.ctx.db
      .prepare(
        `INSERT INTO osint_cases (kind, subject, title, lon, lat, facts, flags, silent, created_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, subject) DO UPDATE SET title = excluded.title, lon = excluded.lon, lat = excluded.lat, facts = excluded.facts, flags = excluded.flags, silent = excluded.silent, checked_at = excluded.checked_at`,
      )
      .run(kind, subject, found.title.slice(0, 300), found.lon, found.lat, JSON.stringify(found.facts), JSON.stringify(flags), JSON.stringify(found.silent), now, now);
    const { id } = this.ctx.db.prepare('SELECT id FROM osint_cases WHERE kind = ? AND subject = ?').get(kind, subject) as { id: number };
    return this.get(id);
  }

  /** Whether we have met this firm: among the leads, the orders and the offers. The ad a dossier is made for is no earlier meeting. */
  private own(words: Parameters<OwnLook>[0], ad: string): CaseFact[] {
    const out = new Map<string, CaseFact>();
    const asked = this.ctx.db.prepare('SELECT 1 FROM osint_checks WHERE url = ?');
    const add = (key: string, id: number, value: string) => out.set(`${key}${id}`, { key, value: value.slice(0, 300), source: 'S3X REVERSE', url: '' });
    for (const word of words) {
      for (const l of leadsService(this.ctx).list(LeadQuerySchema.parse({ q: word, limit: 3 })).items) add('own.lead', l.id, [l.name, l.city].filter(Boolean).join(' · '));
      for (const g of gigsService(this.ctx).list(GigQuerySchema.parse({ q: word, status: 'all', everything: true, maxAgeDays: 365, limit: 3 }))) if (g.url !== ad && !asked.get(g.url)) add('own.gig', g.id, g.title);
      const low = word.toLowerCase();
      for (const b of bidsService(this.ctx).list().filter((x) => `${x.title} ${x.client} ${x.url}`.toLowerCase().includes(low)).slice(0, 3)) add('own.bid', b.id, [b.title, b.client].filter(Boolean).join(' · '));
    }
    return [...out.values()];
  }
}
