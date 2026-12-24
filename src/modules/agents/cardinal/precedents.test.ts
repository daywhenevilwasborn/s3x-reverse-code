import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { leadsContract } from '../../leads/contract';
import { leadsService } from '../../leads/main';
import { agentsService } from '../services';
import { setMailerFactory } from '../mail/mailer';
import { decidedLetters, openingOf, pickPrecedents, precedentsEffect, type Precedent } from './precedents';
import { dayReflection, reflectionText } from './reflection';

let app: TestApp;
afterEach(() => {
  app?.close();
  setMailerFactory(null);
  vi.restoreAllMocks();
});

const NOW = '2026-12-11T14:00:00Z';
const FOOT = '\n\nLulu, madetobetouched\nul. Przykładowa 1, 00-001 Wrocław, Poland\n\nIf you\'d rather not hear from me, reply "no" and I won\'t write again.';

async function setup() {
  app = createTestApp({ now: NOW, modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  setMailerFactory(() => ({ verify: async () => {}, sendMail: async () => {} }));
  await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
  await api.mailboxVerify({ region: 'us' });
  let n = 0;
  /** a letter already decided: its own lead (one letter per lead), status and reason as a reviewer left them */
  const decided = async (niche: string, body: string, status: 'sent' | 'skipped', error = '', issues = '') => {
    n += 1;
    const l = await leads.create({ name: `Past ${n}`, channel: 'email', contact: `past${n}@past${n}.example`, city: 'Austin, TX', niche, language: 'en', url: `https://past${n}.example` });
    return Number(
      app.ctx.db
        .prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at, sent_at) VALUES ('us', 'us', ?, ?, 's', ?, ?, ?, ?, ?, ?)")
        .run(l.id, `past${n}@past${n}.example`, `Hi,\n\n${body}${FOOT}`, status, issues, error, NOW, status === 'sent' ? NOW : null).lastInsertRowid,
    );
  };
  return { api, leads, decided, svc: agentsService(app.ctx) };
}

describe('decided letters become cases for the next letter of the same kind (11.12)', () => {
  it('reads the sentence that states the letter’s fact, past the greeting', () => {
    expect(openingOf('Hi,\n\nThe "Blog" link on kids.example opens a "Page not found" error.\n\nA parent hits a dead end.')).toEqual({ claim: 'broken_links', sentence: 'The "Blog" link on kids.example opens a "Page not found" error.' });
    expect(openingOf('Hi,\n\nandochiro.example runs on "WordPress 6.5", older versions with publicly known security holes.')?.claim).toBe('outdated_cms');
    expect(openingOf('Hi,\n\nrevision.example doesn\'t fit a phone screen.')?.claim).toBe('no_mobile');
    expect(openingOf('Hi,\n\nI hope you are well.')).toBeNull();
  });

  it('keeps the reviewers’ reasons, not the system’s notes, practice runs or a remark the check no longer makes', async () => {
    const { decided } = await setup();
    const lie = await decided('chiropractor', 'chiro.example runs on "WordPress 6.5", older versions with publicly known security holes.', 'skipped', 'снято Лливель 11.12: страшилка про «известные дыры» главным доводом (WordPress 6.5 получает исправления)');
    const eye = await decided('barbershop', "I couldn't find a way to book or order online on barber.example.", 'skipped', '[правка Глаза] неправда в письме: на barber.example есть онлайн-запись (Book now, Square)');
    await decided('dentist', 'The "Blog" link on smiles.example opens a "Page not found" error.', 'skipped', 'лид просил не писать');
    await decided('dentist', 'The "Team" link on teeth.example opens a "Page not found" error.', 'skipped', 'снято Лливель 11.12: учебное', '[учебный]');
    await decided('beauty studio', 'An image on the brows.example homepage doesn\'t load: "dummy.png".', 'skipped', 'снято Лливель 11.12: ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла');
    const sent = await decided('dentist', 'The "Blog" link on smile.example opens a "Page not found" error.', 'sent');
    const all = decidedLetters(app.ctx.db, 'us');
    expect(all.map((p) => p.id).sort((a, b) => a - b)).toEqual([lie, eye, sent]);
    const byId = (id: number) => all.find((p) => p.id === id)!;
    // the reviewer's line without its «снято Лливель DD.MM:» head; no other lead's address in it or in the opening
    expect(byId(lie).reason).toBe('страшилка про «известные дыры» главным доводом (WordPress 6.5 получает исправления)');
    expect(byId(lie).opening).toBe('<их сайт> runs on "WordPress 6.5", older versions with publicly known security holes.');
    expect(byId(eye).reason).toBe('[правка Глаза] неправда в письме: на <их сайт> есть онлайн-запись (Book now, Square)');
    expect(byId(sent)).toMatchObject({ verdict: 'sent', trade: 'dentist', claim: 'broken_links', reason: '' });
  });

  it('picks two taken off and one sent about the same problem, the same trade first', () => {
    const p = (id: number, verdict: 'sent' | 'skipped', trade: string, claim: Precedent['claim']): Precedent => ({ id, verdict, trade, claim, opening: '…', reason: verdict === 'skipped' ? 'r' : '' });
    const all = [p(9, 'skipped', 'cafe', 'no_booking'), p(8, 'skipped', 'martial', 'no_booking'), p(7, 'skipped', 'tattoo', 'no_booking'), p(6, 'sent', 'tattoo', 'no_booking'), p(5, 'skipped', 'martial', 'slow'), p(4, 'sent', 'martial', 'no_booking')];
    expect(pickPrecedents(all, 'no_booking', 'martial arts school').map((x) => x.id)).toEqual([8, 9, 4]);
    expect(pickPrecedents(all, 'slow', 'dentist').map((x) => x.id)).toEqual([5]);
    expect(pickPrecedents(all, 'legacy', 'dentist')).toEqual([]); // no letter about phones yet
    expect(pickPrecedents(all, 'chain', 'dentist')).toEqual([]); // not a problem a letter is about
  });

  it('the writer gets them with the lead, and the office log says which', async () => {
    const { leads, decided, svc } = await setup();
    const off = await decided('fitness studio', 'The "Jobs" link on gymold.example opens a "Page not found" error.', 'skipped', 'снято Лливель 11.12: ссылка «Jobs» ведёт на внешний сайт вакансий, не их страница');
    const went = await decided('fitness studio', 'The "Get Directions" link on gymwent.example goes to a broken address and shows "Page not found".', 'sent');
    const l = await leads.create({ name: 'Gym Now', channel: 'email', contact: 'hello@gymnow.example', city: 'Austin, TX', niche: 'fitness studio', language: 'en', url: 'https://gymnow.example' });
    await leads.enqueue({ ids: [l.id] });
    app.ctx.db
      .prepare("UPDATE leads SET screen_state = 'strong', screen_detail = ? WHERE id = ?")
      .run(JSON.stringify({ problems: ['broken_links'], reachable: true, signals: { words: 800, analytics: true, fresh: '2026-12-01', activityAt: '2026-12-05' } }), l.id);
    const svcLeads = leadsService(app.ctx);
    type Analysis = Awaited<ReturnType<typeof svcLeads.site.analyzeSite>>;
    vi.spyOn(svcLeads.site, 'analyzeSite').mockImplementation(
      async (id: number) => ({ lead: svcLeads.get(id), problems: ['broken_links'], builder: null, year: null, finding: 'the "Team" link opens Page not found', seen: { broken_links: '«Team» → /team' } }) as Analysis,
    );
    const writer = (await app.client(agentsContract).overview()).find((a) => a.slug === 'letters')!;
    const task = svc.createTask(writer.id, 'Письма следующим лидам США', '');
    const said: string[] = [];
    const { pickRecipe } = await import('../run/recipes/index');
    const recipe = await pickRecipe('letters', { ctx: app.ctx, svc, hasKey: () => false, taskTitle: task.title, taskBrief: '', box: {} as never, emit: (_k: string, t: string) => said.push(t) });
    const evidence = recipe?.parts?.find((x) => x.leadId === l.id)?.evidence ?? '';
    expect(evidence).toContain("ПОХОЖИЕ РЕШЕНИЯ");
    expect(evidence).toContain(`СНЯТО при проверке (#${off}, fitness): письмо начиналось «The "Jobs" link on <их сайт> opens a "Page not found" error.» → причина: ссылка «Jobs» ведёт на внешний сайт вакансий, не их страница`);
    // the first sentence is ready (letter-facts.ts), so the opening of a letter that went out is no example here
    expect(evidence).toContain('ФАКТ (первое предложение письма, дословно): ');
    expect(evidence).not.toContain(`УШЛО (#${went}`);
    expect(evidence).not.toMatch(/gymold|gymwent/);
    expect(said).toContain(`похожие решения для Gym Now: снято #${off}`);
  });

  it('measures whether the similar decisions help: letters written with them against the rest (11.12)', async () => {
    const { leads, svc } = await setup();
    const writer = svc.overview().find((a) => a.slug === 'letters')!;
    const task = svc.createTask(writer.id, 'Письма следующим лидам', '');
    let n = 0;
    const letter = async (shown: boolean, status: 'sent' | 'skipped' | 'ready' | 'held', opts: { error?: string; issues?: string; overridden?: string } = {}) => {
      n += 1;
      const l = await leads.create({ name: `Shop ${n}`, channel: 'email', contact: `s${n}@s${n}.example`, city: 'Austin, TX', niche: 'bakery', language: 'en', url: `https://s${n}.example` });
      if (shown) svc.appendLog(task.id, `похожие решения для Shop ${n}: снято #1, ушло #2`, 'tool');
      app.ctx.db
        .prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, task_id, to_addr, subject, body, status, issues, error, overridden, created_at) VALUES ('us', 'us', ?, ?, ?, 's', 'b', ?, ?, ?, ?, ?)")
        .run(l.id, task.id, `s${n}@s${n}.example`, status, opts.issues ?? '', opts.error ?? '', opts.overridden ?? '', NOW);
    };
    // with similar decisions: 4 sent, 1 released over a remark, 1 taken off by a reviewer, 1 still held, 1 taken off by the system
    for (let i = 0; i < 4; i++) await letter(true, 'sent');
    await letter(true, 'ready', { overridden: 'письмо длиннее 120 слов (130)' });
    await letter(true, 'skipped', { error: 'снято Лливель 11.12: преувеличивает', issues: 'ЛОЖЬ: письмо говорит «не грузятся картинки», а проверка сайта этого не нашла' });
    await letter(true, 'held', { issues: 'не стоит письма: только скорость' });
    await letter(true, 'skipped', { error: 'адрес уже отбивал письмо' });
    // without: 2 sent, 4 taken off
    for (let i = 0; i < 2; i++) await letter(false, 'sent');
    for (let i = 0; i < 4; i++) await letter(false, 'skipped', { issues: 'ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла' });
    const eff = precedentsEffect(app.ctx.db, '2026-11-11T00:00:00Z');
    expect(eff.with).toEqual({ letters: 8, decided: 6, accepted: 5, caught: 2 });
    expect(eff.without).toEqual({ letters: 6, decided: 6, accepted: 2, caught: 4 });
    const text = reflectionText(dayReflection(app.ctx, svc, new Date(NOW)), NOW);
    expect(text).toContain('письма с похожими решениями: из 6 решённых принято 83% (без них 33% из 6), цель ≥55%; проверки разобрали 25% (без них 67%)');
    expect(text).not.toContain('пока не помогают');
  });
});
