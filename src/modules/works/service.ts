import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined } from '@main/db/util';
import { qualityService, RULE_BY_ID } from '@modules/quality/api';
import { GATE_MIN_SCORE, USEME_DESC_MAX, USEME_TITLE_MAX, type CoverState, type GateResult, type UsemeSync, type Work, type WorkCreate, type WorkPatch } from './contract';
import { SEED } from './seed';

export const USEME_PROFILE = 'https://useme.com/pl/roles/contractor/madetobetouched,707343/';
export const HUB_FILE = 'D:/lab-showcase/hub/src/i18n.ts';
const FEED_UA = 'S3X-REVERSE/0.1 (personal desk; reads public feeds)';

interface Row {
  id: number;
  slug: string;
  name: string;
  url: string;
  niche: string;
  kind: Work['kind'];
  shows: string;
  folder: string;
  cover: string;
  useme_title: string;
  desc_pl: string;
  desc_en: string;
  notes: string;
  position: number;
  live_ok: number | null;
  live_status: number | null;
  live_ms: number | null;
  live_at: string | null;
  quality_score: number | null;
  quality_at: string | null;
  gate_ok: number | null;
  gate_score: number | null;
  gate_at: string | null;
  gate_problems: string;
  on_useme: number | null;
  useme_at: string | null;
}

/** Width and height of a JPEG or PNG from its first bytes; null for anything else. */
export function imageSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

export class WorksService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  /** Fills an empty table with the works the hub shows today. */
  seedIfEmpty(): void {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM works').get() as { n: number }).n;
    if (count > 0) return;
    const now = nowIso(this.ctx.clock);
    const insert = this.db.prepare(
      'INSERT INTO works (slug, name, url, niche, folder, cover, useme_title, desc_pl, desc_en, position, created_at, updated_at) VALUES (@slug, @name, @url, @niche, @folder, @cover, @usemeTitle, @descPl, @descEn, @position, @now, @now)',
    );
    this.db.transaction(() => SEED.forEach((w, position) => insert.run({ ...w, position, now })))();
  }

  private async hubText(): Promise<string | null> {
    try {
      return (await fs.readFile(HUB_FILE, 'utf8')).toLowerCase();
    } catch {
      return null;
    }
  }

  private async coverState(file: string): Promise<CoverState> {
    if (!file) return 'none';
    try {
      const handle = await fs.open(file, 'r');
      try {
        const buf = Buffer.alloc(200_000);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        const size = imageSize(buf.subarray(0, bytesRead));
        if (!size) return 'ratio';
        return Math.abs(size.w / size.h - 16 / 9) < 0.02 ? 'ok' : 'ratio';
      } finally {
        await handle.close();
      }
    } catch {
      return 'missing';
    }
  }

  private async toWork(r: Row, hub: string | null): Promise<Work> {
    const limits: string[] = [];
    if (r.useme_title.length > USEME_TITLE_MAX) limits.push(`название ${r.useme_title.length}/${USEME_TITLE_MAX}`);
    if (r.desc_pl.length > USEME_DESC_MAX) limits.push(`описание PL ${r.desc_pl.length}/${USEME_DESC_MAX}`);
    if (r.desc_en.length > USEME_DESC_MAX) limits.push(`описание EN ${r.desc_en.length}/${USEME_DESC_MAX}`);
    const host = hostOf(r.url);
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      url: r.url,
      niche: r.niche,
      kind: r.kind,
      shows: r.shows,
      folder: r.folder,
      cover: r.cover,
      usemeTitle: r.useme_title,
      descPl: r.desc_pl,
      descEn: r.desc_en,
      notes: r.notes,
      coverState: await this.coverState(r.cover),
      inHub: hub === null || !host || r.slug === 'hub' ? null : hub.includes(host),
      onUseme: r.on_useme === null ? null : r.on_useme === 1,
      usemeAt: r.useme_at,
      live: r.live_at ? { ok: r.live_ok === 1, status: r.live_status ?? 0, ms: r.live_ms ?? 0, at: r.live_at } : null,
      quality: r.quality_at && r.quality_score !== null ? { score: r.quality_score, at: r.quality_at } : null,
      gate: r.gate_at && r.gate_score !== null ? { ok: r.gate_ok === 1, score: r.gate_score, at: r.gate_at, problems: JSON.parse(r.gate_problems) as string[] } : null,
      limits,
    };
  }

  private row(id: number): Row {
    const row = this.db.prepare('SELECT * FROM works WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `work #${id} not found`);
    return row;
  }

  async get(id: number): Promise<Work> {
    return this.toWork(this.row(id), await this.hubText());
  }

  async list(): Promise<Work[]> {
    const hub = await this.hubText();
    const rows = this.db.prepare('SELECT * FROM works ORDER BY position, id').all() as Row[];
    return Promise.all(rows.map((r) => this.toWork(r, hub)));
  }

  async create(input: WorkCreate): Promise<Work> {
    return this.get(this.insert(input));
  }

  private insert(input: WorkCreate): number {
    if (this.db.prepare('SELECT 1 FROM works WHERE slug = ?').get(input.slug)) throw new DeskError('CONFLICT', `Работа «${input.slug}» уже есть`);
    const now = nowIso(this.ctx.clock);
    const position = (this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM works').get() as { p: number }).p;
    const info = this.db
      .prepare('INSERT INTO works (slug, name, url, niche, kind, shows, folder, cover, useme_title, desc_pl, desc_en, notes, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.slug, input.name, input.url ?? '', input.niche ?? '', input.kind ?? 'site', input.shows ?? '', input.folder ?? '', input.cover ?? '', input.usemeTitle ?? '', input.descPl ?? '', input.descEn ?? '', input.notes ?? '', position, now, now);
    return Number(info.lastInsertRowid);
  }

  async update(id: number, rawPatch: WorkPatch): Promise<Work> {
    this.write(id, rawPatch);
    return this.get(id);
  }

  write(id: number, rawPatch: WorkPatch): void {
    const current = this.row(id);
    const p = defined(rawPatch);
    if (p.slug && p.slug !== current.slug && this.db.prepare('SELECT 1 FROM works WHERE slug = ? AND id <> ?').get(p.slug, id)) throw new DeskError('CONFLICT', `Работа «${p.slug}» уже есть`);
    this.db
      .prepare('UPDATE works SET slug = ?, name = ?, url = ?, niche = ?, kind = ?, shows = ?, folder = ?, cover = ?, useme_title = ?, desc_pl = ?, desc_en = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(p.slug ?? current.slug, p.name ?? current.name, p.url ?? current.url, p.niche ?? current.niche, p.kind ?? current.kind, p.shows ?? current.shows, p.folder ?? current.folder, p.cover ?? current.cover, p.usemeTitle ?? current.useme_title, p.descPl ?? current.desc_pl, p.descEn ?? current.desc_en, p.notes ?? current.notes, nowIso(this.ctx.clock), id);
  }

  /** From a terminal: a site by its short name, added or changed. */
  save(input: WorkCreate): { id: number; before: WorkPatch | null } {
    const r = this.db.prepare('SELECT * FROM works WHERE slug = ?').get(input.slug) as Row | undefined;
    if (!r) return { id: this.insert(input), before: null };
    this.write(r.id, input);
    const before = { slug: r.slug, name: r.name, url: r.url, niche: r.niche, kind: r.kind, shows: r.shows, folder: r.folder, cover: r.cover, usemeTitle: r.useme_title, descPl: r.desc_pl, descEn: r.desc_en, notes: r.notes };
    return { id: r.id, before };
  }

  remove(id: number): void {
    this.row(id);
    this.db.prepare('DELETE FROM works WHERE id = ?').run(id);
  }

  /** Opens the address of one work or of all of them (one by one, so a slow site does not stall the rest). */
  async checkLive(id?: number): Promise<Work[]> {
    const rows = (id === undefined ? this.db.prepare('SELECT * FROM works ORDER BY position, id').all() : [this.row(id)]) as Row[];
    for (const row of rows) {
      if (!row.url) continue;
      const started = Date.now();
      let status = 0;
      try {
        const r = await this.ctx.http(row.url, { headers: { 'user-agent': FEED_UA }, signal: AbortSignal.timeout(15_000), redirect: 'follow' });
        status = r.status;
        await r.arrayBuffer().catch(() => undefined);
      } catch (error) {
        this.ctx.log.warn(`works: ${row.url} did not answer`, error);
      }
      this.db.prepare('UPDATE works SET live_ok = ?, live_status = ?, live_ms = ?, live_at = ? WHERE id = ?').run(status >= 200 && status < 400 ? 1 : 0, status, Date.now() - started, nowIso(this.ctx.clock), row.id);
    }
    const hub = await this.hubText();
    return Promise.all((id === undefined ? (this.db.prepare('SELECT * FROM works ORDER BY position, id').all() as Row[]) : [this.row(id)]).map((r) => this.toWork(r, hub)));
  }

  async audit(id: number): Promise<Work> {
    const row = this.row(id);
    if (!row.url) throw new DeskError('VALIDATION', 'У работы нет адреса');
    const report = await qualityService(this.ctx).run(row.url);
    this.db.prepare('UPDATE works SET quality_score = ?, quality_at = ? WHERE id = ?').run(report.score, nowIso(this.ctx.clock), id);
    return this.get(id);
  }

  /** The check before a deploy: the project folder, not the live site. */
  async gate(id: number): Promise<GateResult> {
    const row = this.row(id);
    if (!row.folder) throw new DeskError('VALIDATION', 'Не указана папка проекта');
    const report = await qualityService(this.ctx).run(row.folder);
    const seriousRules = [...new Set(report.findings.map((f) => f.ruleId))].map((rid) => RULE_BY_ID.get(rid)).filter((r) => r?.severity === 'high');
    const problems = seriousRules.map((r) => r!.title).slice(0, 6);
    const ok = problems.length === 0 && report.score >= GATE_MIN_SCORE;
    if (!ok && report.score < GATE_MIN_SCORE) problems.push(`оценка ${report.score} ниже порога ${GATE_MIN_SCORE}`);
    this.db.prepare('UPDATE works SET gate_ok = ?, gate_score = ?, gate_at = ?, gate_problems = ? WHERE id = ?').run(ok ? 1 : 0, report.score, nowIso(this.ctx.clock), JSON.stringify(problems), id);
    return { ok, score: report.score, problems, reportId: report.id };
  }

  async syncUseme(): Promise<UsemeSync> {
    let html: string;
    try {
      const r = await this.ctx.http(USEME_PROFILE, { headers: { 'user-agent': FEED_UA }, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
      if (r.status >= 400) throw new Error(`ответ ${r.status}`);
      html = (await r.text()).slice(0, 2_000_000);
    } catch (error) {
      throw new DeskError('UNAVAILABLE', `Не удалось открыть профиль Useme: ${error instanceof Error ? error.message : String(error)}`);
    }
    const onProfile = new Set<string>();
    for (const m of html.matchAll(/https?:\/\/[a-z0-9.-]+\.pages\.dev/gi)) onProfile.add(hostOf(m[0]));
    const rows = this.db.prepare('SELECT id, slug, url, kind FROM works ORDER BY position, id').all() as { id: number; slug: string; url: string; kind: string }[];
    const at = nowIso(this.ctx.clock);
    const listed: string[] = [];
    const missing: string[] = [];
    const known = new Set<string>();
    for (const row of rows) {
      const host = hostOf(row.url);
      known.add(host);
      const yes = !!host && onProfile.has(host);
      if (yes) listed.push(row.slug);
      else if (row.kind === 'site') missing.push(row.slug);
      this.db.prepare('UPDATE works SET on_useme = ?, useme_at = ? WHERE id = ?').run(yes ? 1 : 0, at, row.id);
    }
    return { at, listed, missing, extra: [...onProfile].filter((h) => !known.has(h)).sort() };
  }

  /** Covers and texts for a platform form, in one folder on the Desktop. */
  async exportPack(): Promise<{ dir: string; count: number }> {
    // what a client may be shown: not the samples of other clients' orders and not our own service pages
    const works = (await this.list()).filter((w) => w.kind === 'site' || w.kind === 'tool');
    const dir = path.join(homedir(), 'Desktop', 'portfolio_pack');
    await fs.mkdir(dir, { recursive: true });
    const lines = ['# Портфолио: тексты и обложки для площадок', '', `Пределы Useme: название ${USEME_TITLE_MAX}, описание ${USEME_DESC_MAX} знаков. Обложки 16:9.`, ''];
    let n = 0;
    for (const w of works) {
      n += 1;
      let file = 'нет обложки';
      if (w.coverState === 'ok' || w.coverState === 'ratio') {
        file = `${String(n).padStart(2, '0')}_${w.slug}${path.extname(w.cover) || '.jpg'}`;
        await fs.copyFile(w.cover, path.join(dir, file));
      }
      lines.push(`## ${n}. ${w.name}`, '', `- Название: ${w.usemeTitle || w.name}${w.usemeTitle.length > USEME_TITLE_MAX ? `  ⚠ ${w.usemeTitle.length} знаков` : ''}`, `- Ссылка: ${w.url}`, `- Обложка: ${file}${w.coverState === 'ratio' ? '  ⚠ не 16:9' : ''}`, `- Описание PL: ${w.descPl}${w.descPl.length > USEME_DESC_MAX ? `  ⚠ ${w.descPl.length} знаков` : ''}`, `- Описание EN: ${w.descEn}${w.descEn.length > USEME_DESC_MAX ? `  ⚠ ${w.descEn.length} знаков` : ''}`, '');
    }
    await fs.writeFile(path.join(dir, 'pack.md'), lines.join('\n'), 'utf8');
    return { dir, count: works.length };
  }
}
