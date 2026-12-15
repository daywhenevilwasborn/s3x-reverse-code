import { isDayKey, type DayKey } from '@shared/dates';
import { csvRecords, parseCsv, toCsv } from '@shared/csv';
import { LANGUAGES, LEAD_STATUSES, type Language, type LeadChannel, type LeadStatus } from '@shared/domain';
import { bestChannel } from '@shared/reach';
import { isHttpUrl } from '@shared/text';
import { type ImportField, type ImportMapping, type Lead } from './contract';

export type { ImportField, ImportMapping };

/**
 * CSV import/export for leads. Headers are matched case-insensitively in English, Russian and
 * Polish; channel and status values accept common aliases. Export uses `;` + BOM (Excel PL/RU).
 */
export interface LeadImportRow {
  name: string;
  channel: LeadChannel;
  url: string;
  contact: string;
  niche: string;
  city: string;
  language: Language;
  status: LeadStatus;
  notes: string;
  lastContactOn: DayKey | null;
  nextFollowUpOn: DayKey | null;
}

type Field = keyof LeadImportRow;

const HEADER_ALIASES: Record<string, Field> = {
  name: 'name', имя: 'name', название: 'name', компания: 'name', company: 'name', nazwa: 'name', firma: 'name',
  channel: 'channel', канал: 'channel', kanał: 'channel', kanal: 'channel',
  url: 'url', link: 'url', ссылка: 'url', сайт: 'url', website: 'url', strona: 'url', page: 'url', страница: 'url',
  contact: 'contact', контакт: 'contact', email: 'contact', 'e-mail': 'contact', почта: 'contact', kontakt: 'contact',
  niche: 'niche', ниша: 'niche', branża: 'niche', branza: 'niche', industry: 'niche', сфера: 'niche',
  city: 'city', город: 'city', miasto: 'city', adres: 'city', address: 'city',
  language: 'language', lang: 'language', язык: 'language', język: 'language', jezyk: 'language',
  status: 'status', статус: 'status',
  notes: 'notes', note: 'notes', заметки: 'notes', примечания: 'notes', notatki: 'notes', comment: 'notes', комментарий: 'notes', obecnie: 'notes',
  last_contact: 'lastContactOn', 'last contact': 'lastContactOn', 'последний контакт': 'lastContactOn', 'ostatni kontakt': 'lastContactOn', 'data kontaktu': 'lastContactOn',
  next_followup: 'nextFollowUpOn', 'next follow-up': 'nextFollowUpOn', 'next_follow_up': 'nextFollowUpOn', 'follow-up': 'nextFollowUpOn',
  followup: 'nextFollowUpOn', 'следующий follow-up': 'nextFollowUpOn', 'następny follow-up': 'nextFollowUpOn', 'nastepny follow-up': 'nextFollowUpOn',
  phone: 'contact', telefon: 'contact', tel: 'contact', телефон: 'contact',
};

const CHANNEL_ALIASES: Record<string, LeadChannel> = {
  facebook: 'facebook', fb: 'facebook', 'facebook-dm': 'facebook', messenger: 'facebook',
  instagram: 'instagram', ig: 'instagram', insta: 'instagram',
  email: 'email', 'e-mail': 'email', mail: 'email', почта: 'email',
  useme: 'useme',
  other: 'other', другое: 'other', inne: 'other',
};

const STATUS_ALIASES: Record<string, LeadStatus> = {
  ...Object.fromEntries(LEAD_STATUSES.map((st) => [st, st])),
  новый: 'new', 'в очереди': 'queued', очередь: 'queued', отправлено: 'sent', отправлен: 'sent', ответил: 'replied',
  ответ: 'replied', созвон: 'call', сделка: 'won', выигран: 'won', отказ: 'lost', пауза: 'paused',
  nowy: 'new', kolejka: 'queued', wysłano: 'sent', wyslano: 'sent', odpowiedział: 'replied', odpowiedzial: 'replied',
  rozmowa: 'call', klient: 'won', odmowa: 'lost', 
};

/** Free-text statuses from a sheet ("wyslano FB 12.10; mail ...") fall back to a prefix match. */
function statusFromText(raw: string): LeadStatus | undefined {
  const exact = STATUS_ALIASES[raw];
  if (exact) return exact;
  if (/^wys[łl]ano\b/.test(raw)) return 'sent';
  if (raw.startsWith('odpowied')) return 'replied';
  return undefined;
}

/** "Grabiszyńska 9/III, 53-501 Wrocław " → "Wrocław"; anything else is kept as is. */
function cityFrom(value: string): string {
  const m = /\d{2}-\d{3}\s+([^,]+)/.exec(value);
  return (m ? m[1]! : value).trim();
}

/** Guesses the channel from the lead's URL or contact: e-mail, Instagram, Facebook in that order. */
export function detectChannel(url: string, contact = ''): LeadChannel {
  return bestChannel(url, contact);
}

/** Accepts YYYY-MM-DD and DD.MM.YYYY. */
export function parseLooseDate(value: string): DayKey | null {
  const v = value.trim();
  if (!v) return null;
  if (isDayKey(v)) return v;
  const m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(v);
  if (!m) return null;
  const key = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return isDayKey(key) ? key : null;
}

export interface ParsedLeads {
  rows: { line: number; lead: LeadImportRow }[];
  errors: { line: number; message: string }[];
  unknownColumns: string[];
}

export type ImportRecord = Record<string, string>;

/** First column (in file order) whose header is a known alias, per field. */
export function guessMapping(columns: readonly string[]): ImportMapping {
  const mapping: ImportMapping = {};
  for (const column of columns) {
    const field = HEADER_ALIASES[column.trim().toLowerCase()];
    if (field && !(field in mapping)) mapping[field] = column;
  }
  return mapping;
}

/** Turns records (CSV rows or flattened JSON objects) into leads using an explicit column mapping. */
export function leadsFromRecords(records: readonly ImportRecord[], columns: readonly string[], mapping: ImportMapping): ParsedLeads {
  const used = new Set(Object.values(mapping));
  const unknownColumns = columns.filter((c) => c && !used.has(c) && !(c.trim().toLowerCase() in HEADER_ALIASES));
  const rows: ParsedLeads['rows'] = [];
  const errors: ParsedLeads['errors'] = [];

  records.forEach((record, idx) => {
    const line = idx + 2; // 1-based, header is line 1
    const get = (field: ImportField): string => {
      const column = mapping[field];
      return column ? (record[column] ?? '').trim() : '';
    };
    const name = get('name').slice(0, 200);
    if (!name) {
      errors.push({ line, message: 'нет имени' });
      return;
    }
    const url = get('url');
    if (url && !isHttpUrl(url)) {
      errors.push({ line, message: `неверная ссылка: ${url.slice(0, 80)}` });
      return;
    }
    const contact = get('contact').slice(0, 200);
    const rawChannel = get('channel').toLowerCase();
    const channel = rawChannel ? CHANNEL_ALIASES[rawChannel] : detectChannel(url, contact);
    if (!channel) {
      errors.push({ line, message: `неизвестный канал: ${rawChannel}` });
      return;
    }
    const rawStatus = get('status').toLowerCase();
    // an unrecognised status is not an error: the lead starts as new and the text is kept in the notes
    const status = rawStatus ? (statusFromText(rawStatus) ?? 'new') : 'new';
    const statusNote = rawStatus && !STATUS_ALIASES[rawStatus] ? `status: ${get('status')}` : '';
    const rawLanguage = get('language').toLowerCase();
    const language = (LANGUAGES as readonly string[]).includes(rawLanguage) ? (rawLanguage as Language) : 'pl';
    rows.push({
      line,
      lead: {
        name,
        channel,
        url,
        contact,
        niche: get('niche').slice(0, 120),
        city: cityFrom(get('city')).slice(0, 120),
        language,
        status,
        notes: [get('notes'), statusNote].filter(Boolean).join('\n').slice(0, 5000),
        lastContactOn: parseLooseDate(get('lastContactOn')),
        nextFollowUpOn: parseLooseDate(get('nextFollowUpOn')),
      },
    });
  });
  return { rows, errors, unknownColumns };
}

export function leadsFromCsv(text: string): ParsedLeads {
  const { header, records } = csvRecords(parseCsv(text));
  return leadsFromRecords(records, header, guessMapping(header));
}

/** A file prepared for the mapping step: its columns and flat string records. */
export interface ImportSource {
  columns: string[];
  records: ImportRecord[];
}

const scalar = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

/** Flattens one JSON object: nested objects become `parent.child`, arrays of scalars are joined. */
function flatten(value: Record<string, unknown>, prefix = '', out: ImportRecord = {}, depth = 0): ImportRecord {
  for (const [key, v] of Object.entries(value)) {
    const name = `${prefix}${key.trim().toLowerCase()}`;
    if (Array.isArray(v)) out[name] = v.map(scalar).filter(Boolean).join(', ');
    else if (v && typeof v === 'object') {
      if (depth < 2) flatten(v as Record<string, unknown>, `${name}.`, out, depth + 1);
    } else out[name] = scalar(v);
  }
  return out;
}

/** Array of objects, or an object holding one array of objects (`{ "contacts": [...] }`). */
export function sourceFromJson(text: string): ImportSource {
  const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? (Object.values(data).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object')) as unknown[] | undefined)
      : undefined;
  if (!list) throw new Error('JSON: ожидался массив объектов');
  const records = list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)).map((x) => flatten(x));
  const columns: string[] = [];
  for (const r of records) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  return { columns, records };
}

export function sourceFromCsv(text: string): ImportSource {
  const { header, records } = csvRecords(parseCsv(text));
  return { columns: header.filter(Boolean), records };
}

export function sourceFromText(text: string, fileName: string): ImportSource {
  return /\.json$/i.test(fileName) || /^\s*[[{]/.test(text) ? sourceFromJson(text) : sourceFromCsv(text);
}

export const EXPORT_HEADER = ['name', 'channel', 'url', 'contact', 'niche', 'city', 'language', 'status', 'notes', 'last_contact', 'next_followup'];

export function leadsToCsv(leads: readonly Lead[]): string {
  const rows = leads.map((l) => [l.name, l.channel, l.url, l.contact, l.niche, l.city, l.language, l.status, l.notes, l.lastContactOn, l.nextFollowUpOn]);
  return `﻿${toCsv([EXPORT_HEADER, ...rows], ';')}`;
}

/** Normalised identity used to skip duplicates on import: the url, else name + city. */
export function leadIdentity(lead: { name: string; city: string; url: string }): string {
  const url = lead.url.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  return url ? `url:${url}` : `name:${lead.name.trim().toLowerCase()}:${lead.city.trim().toLowerCase()}`;
}
