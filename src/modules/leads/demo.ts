import { addDays, type DayKey } from '@shared/dates';
import type { Language, LeadChannel, LeadStatus } from '@shared/domain';
import type { AppContext } from '@main/core/context';
import type { LeadsService } from './service';

interface DemoLead {
  name: string;
  channel: LeadChannel;
  url: string;
  contact?: string;
  niche: string;
  city: string;
  language: Language;
  status: LeadStatus;
  notes?: string;
  /** days before today of the initial message (only for contacted leads) */
  contactedDaysAgo?: number;
  followUpsSent?: number;
  /** follow-up due in N days (negative = overdue) */
  followUpInDays?: number;
}

const LEADS: DemoLead[] = [
  { name: 'Kawiarnia Ziarno', channel: 'facebook', url: 'https://www.facebook.com/demo.kawiarnia.ziarno', niche: 'kawiarnia', city: 'Kraków', language: 'pl', status: 'queued', notes: 'Сайт на конструкторе, нет меню онлайн.' },
  { name: 'Barber Kłos', channel: 'instagram', url: 'https://www.instagram.com/demo.barber.klos', niche: 'barber', city: 'Wrocław', language: 'pl', status: 'queued', notes: 'Только Instagram, запись через директ.' },
  { name: 'Studio Tatuażu Czerń', channel: 'facebook', url: 'https://www.facebook.com/demo.studio.czern', niche: 'studio tatuażu', city: 'Gdańsk', language: 'pl', status: 'queued' },
  { name: 'Pracownia Ceramiki Glina', channel: 'email', url: 'https://glina-pracownia.example', contact: 'kontakt@glina-pracownia.example', niche: 'pracownia ceramiki', city: 'Poznań', language: 'pl', status: 'queued', notes: 'Есть сайт 2016 года, мобильная версия ломается.' },
  { name: 'Kwiaciarnia Mech', channel: 'email', url: 'https://kwiaciarnia-mech.example', contact: 'biuro@kwiaciarnia-mech.example', niche: 'kwiaciarnia', city: 'Łódź', language: 'pl', status: 'sent', contactedDaysAgo: 5, followUpInDays: -1 },
  { name: 'Fotograf Nowak', channel: 'facebook', url: 'https://www.facebook.com/demo.fotograf.nowak', niche: 'fotograf ślubny', city: 'Warszawa', language: 'pl', status: 'sent', contactedDaysAgo: 4, followUpInDays: 0 },
  { name: 'Joga Oddech', channel: 'instagram', url: 'https://www.instagram.com/demo.joga.oddech', niche: 'studio jogi', city: 'Kraków', language: 'pl', status: 'sent', contactedDaysAgo: 13, followUpsSent: 1, followUpInDays: 0 },
  { name: 'Northside Coffee Roasters', channel: 'email', url: 'https://northside-roasters.example', contact: 'hello@northside-roasters.example', niche: 'coffee roastery', city: 'Berlin', language: 'en', status: 'sent', contactedDaysAgo: 2, followUpInDays: 2 },
  { name: 'Piekarnia Zakwas', channel: 'useme', url: 'https://useme.com/pl/jobs/demo-piekarnia-zakwas', niche: 'piekarnia rzemieślnicza', city: 'Wrocław', language: 'pl', status: 'replied', contactedDaysAgo: 6, notes: 'Ответили: просят смету на одностраничник до конца месяца.' },
  { name: 'Szkoła Tańca Puls', channel: 'facebook', url: 'https://www.facebook.com/demo.szkola.puls', niche: 'szkoła tańca', city: 'Gdańsk', language: 'pl', status: 'call', contactedDaysAgo: 9, notes: 'Созвон в четверг 18:00.' },
  { name: 'Студия маникюра «Линия»', channel: 'instagram', url: 'https://www.instagram.com/demo.studio.liniya', niche: 'маникюр', city: 'Warszawa', language: 'ru', status: 'won', contactedDaysAgo: 20, notes: 'Договор подписан, проект создан.' },
  { name: 'Warsztat Rowerowy Szprycha', channel: 'other', url: 'https://szprycha.example', niche: 'serwis rowerowy', city: 'Poznań', language: 'pl', status: 'lost', contactedDaysAgo: 25, notes: 'Не актуально: делают сайт сами.' },
  { name: 'Salon Kosmetyczny Mgła', channel: 'facebook', url: 'https://www.facebook.com/demo.salon.mgla', niche: 'salon kosmetyczny', city: 'Łódź', language: 'pl', status: 'paused', contactedDaysAgo: 30, followUpsSent: 2, notes: 'Два follow-up без ответа — пауза.' },
  { name: 'Antykwariat Pod Lipą', channel: 'email', url: 'https://podlipa.example', contact: 'antykwariat@podlipa.example', niche: 'antykwariat', city: 'Kraków', language: 'pl', status: 'new' },
];

export function seedLeadsDemo(ctx: AppContext, svc: LeadsService): number {
  const today: DayKey = svc.today();
  let inserted = 0;
  const log = ctx.db.prepare(
    'INSERT INTO outreach_log (lead_id, channel, kind, followup_number, template_id, variant_id, sent_at, day) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)',
  );
  for (const demo of LEADS) {
    const lead = svc.create({
      name: demo.name,
      channel: demo.channel,
      url: demo.url,
      contact: demo.contact ?? '',
      niche: demo.niche,
      city: demo.city,
      language: demo.language,
      notes: demo.notes ?? '',
      status: demo.status === 'queued' || demo.status === 'new' ? demo.status : 'new',
    });
    ctx.demo.track('leads', lead.id);
    inserted += 1;
    if (demo.contactedDaysAgo === undefined) continue;

    const contactedOn = addDays(today, -demo.contactedDaysAgo);
    const followUps = demo.followUpsSent ?? 0;
    const lastContactOn = followUps > 0 ? addDays(today, -Math.max(1, demo.contactedDaysAgo - 4 * followUps)) : contactedOn;
    const ids: number[] = [];
    ids.push(Number(log.run(lead.id, demo.channel, 'initial', null, `${contactedOn}T10:00:00.000Z`, contactedOn).lastInsertRowid));
    for (let n = 1; n <= followUps; n += 1) {
      ids.push(Number(log.run(lead.id, demo.channel, 'followup', n, `${lastContactOn}T10:00:00.000Z`, lastContactOn).lastInsertRowid));
    }
    for (const id of ids) ctx.demo.track('outreach_log', id);
    ctx.db
      .prepare(
        `UPDATE leads SET status = ?, followups_sent = ?, last_contact_at = ?, last_contact_on = ?, next_followup_on = ?, cooldown_until = ? WHERE id = ?`,
      )
      .run(
        demo.status,
        followUps,
        `${lastContactOn}T10:00:00.000Z`,
        lastContactOn,
        demo.status === 'sent' && demo.followUpInDays !== undefined ? addDays(today, demo.followUpInDays) : null,
        demo.status === 'paused' ? addDays(today, 20) : null,
        lead.id,
      );
  }
  // two messages already went out today: the limit meters are not empty
  for (const channel of ['facebook', 'email'] as const) {
    ctx.demo.track('outreach_log', Number(log.run(null, channel, 'initial', null, `${today}T08:30:00.000Z`, today).lastInsertRowid));
  }
  return inserted;
}
