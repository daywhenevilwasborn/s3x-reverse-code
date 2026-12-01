import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '../leads/contract';
import { countryOf, countryOfCity, findCity, NICHES, nicheWord, STATES } from './catalog';
import { finderContract } from './contract';
import { AUTO_NICHES, speaksRussian, telegramOf, whatsappOf } from './service';

let app: TestApp;
afterEach(() => app?.close());

/*
 * 01.12 (Lelouch): if the Americans stay silent, write to people who speak Russian (by e-mail, Telegram, WhatsApp, by
 * hand for now), and look for brands and shops that really use their site.
 */
describe('Russian-speaking countries and brands (01.12)', () => {
  it('has the countries as tiles of their own, never Russia or Belarus, no code shared with a US state', () => {
    const cis = STATES.filter((s) => countryOf(s) === 'CIS');
    expect(cis.map((s) => s.code).sort()).toEqual(['ARM', 'AZE', 'GEO', 'KAZ', 'KGZ', 'MDA', 'UZB']);
    expect(STATES.some((s) => /Росси|Беларус/.test(s.name))).toBe(false);
    expect(countryOfCity('Алматы, KAZ')).toBe('CIS');
    // Maryland and Arizona stay American
    expect(countryOfCity('Baltimore, MD')).toBe('US');
    expect(countryOfCity('Phoenix, AZ')).toBe('US');
    expect(findCity('Бишкек, KGZ')?.state.name).toBe('Кыргызстан');
    expect(new Set(STATES.map((s) => s.code)).size).toBe(STATES.length);
  });

  it('brands and businesses that use their site lead the auto search; bakeries left it', () => {
    expect(NICHES.filter((n) => n.brand).length).toBeGreaterThanOrEqual(8);
    expect(AUTO_NICHES[0]).toBe('boutique');
    expect(AUTO_NICHES).not.toContain('bakery');
    for (const id of AUTO_NICHES) expect(NICHES.some((n) => n.id === id)).toBe(true);
    const boutique = NICHES.find((n) => n.id === 'boutique')!;
    expect(nicheWord(boutique, 'CIS')).toBe('бутик одежды');
    expect(nicheWord(boutique, 'US')).toBe('clothing boutique');
    expect(nicheWord(boutique, 'PL')).toBe('butik odzieżowy');
  });

  it('reads Telegram and WhatsApp from a page and from map tags', () => {
    expect(telegramOf('<a href="https://t.me/lorena_kz">TG</a>')).toBe('lorena_kz');
    expect(telegramOf('t.me/salon_almaty')).toBe('salon_almaty');
    expect(telegramOf('@salon_almaty')).toBe('salon_almaty');
    expect(telegramOf('<a href="https://t.me/share/url?url=x">share</a>')).toBe('');
    expect(whatsappOf('<a href="https://wa.me/77011234567">WA</a>')).toBe('77011234567');
    expect(whatsappOf('<a href="https://api.whatsapp.com/send?phone=+996555123456">')).toBe('996555123456');
    expect(whatsappOf('+7 701 123 45 67', true)).toBe('77011234567');
    expect(whatsappOf('+7 701 123 45 67')).toBe('');
  });

  it('knows a Russian page, or a page that links its Russian version', () => {
    expect(speaksRussian('<html lang="ru">', '')).toBe(true);
    expect(speaksRussian('<html lang="ka"><a href="/ru/">RU</a>', '')).toBe(true);
    expect(speaksRussian('<html>', 'Наши услуги и цены. Запись по телефону. Контакты и адрес.')).toBe(true);
    expect(speaksRussian('<html lang="kk">', 'Біздің қызметтер')).toBe(false);
  });

  it('finds Russian-speaking places: language ru, the niche in Russian, Telegram/WhatsApp in the contacts', async () => {
    app = createTestApp({ modules: ['leads', 'finder'] });
    const overpass = {
      elements: [
        { tags: { name: 'Бутик Лорена', shop: 'boutique', website: 'https://lorena.test' } },
        { tags: { name: 'Мода Только Телеграм', shop: 'clothes', 'contact:telegram': 'https://t.me/moda_only' } },
        { tags: { name: 'Kazakh Only Shop', shop: 'clothes', website: 'https://kazakh.test' } },
      ],
    };
    const ru = `<html lang="ru"><body><h1>Лорена</h1><p>Наши услуги, цены, доставка. Контакты.</p><a href="https://wa.me/77011234567">WhatsApp</a> © 2019</body></html>`;
    const kk = `<html lang="kk"><body><h1>Дүкен</h1><p>Біздің дүкен</p><a href="mailto:hi@kazakh.test">x</a> © 2019</body></html>`;
    app.http.handler = (url) => (url.includes('overpass') ? Response.json(overpass) : url.includes('lorena') ? new Response(ru) : url.includes('kazakh') ? new Response(kk) : new Response('', { status: 503 }));
    const finder = app.client(finderContract);
    const leads = app.client(leadsContract);
    await finder.start({ cities: ['Алматы, KAZ'], niches: ['boutique'], perCell: 10 });
    for (let i = 0; i < 100 && (await finder.jobs())[0]?.status !== 'done'; i++) await new Promise((r) => setTimeout(r, 50));
    const list = await leads.list({});
    const rows = (Array.isArray(list) ? list : (list as { items: unknown[] }).items) as { name: string; language: string; niche: string; contact: string; channel: string; notes: string }[];
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName['Бутик Лорена']?.language).toBe('ru');
    expect(byName['Бутик Лорена']?.niche).toBe('бутик одежды');
    expect(byName['Бутик Лорена']?.contact).toContain('wa.me/77011234567');
    expect(byName['Бутик Лорена']?.channel).toBe('other');
    expect(byName['Бутик Лорена']?.notes).toMatch(/язык сайта: есть русский/);
    expect(byName['Мода Только Телеграм']?.contact).toContain('t.me/moda_only');
    // a site with no Russian at all is not for a Russian letter
    expect(byName['Kazakh Only Shop']).toBeUndefined();
  }, 20_000);
});
