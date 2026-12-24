import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PhotoAsk } from '@main/core/context';
import { photoPlan, SitePhotos } from './site-photo';

describe('a picture of the fault beside the letter', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 's3x-photo-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('goes where the fault is: the dead page itself, the words, the picture, the phone', () => {
    const at = 'https://x.example/home';
    expect(photoPlan('broken_links', '«Gallery» → /gallery-2, /massage', at)).toMatchObject({ url: 'https://x.example/gallery-2', ask: { screen: 'computer' }, caption: 'ссылка «Gallery» ведёт сюда: /gallery-2' });
    expect(photoPlan('broken_links', '/massage', 'x.example')).toMatchObject({ url: 'https://x.example/massage' });
    expect(photoPlan('placeholder', '"Your custom text here"', at)?.ask).toEqual({ screen: 'computer', text: 'Your custom text here' });
    expect(photoPlan('broken_media', 'team.jpg, map.png', at)?.ask).toEqual({ screen: 'computer', image: 'team.jpg' });
    expect(photoPlan('no_mobile', '', at)?.ask).toEqual({ screen: 'phone' });
    // nothing to see on a picture: a speed, a certificate, an address that does not open
    for (const p of ['slow', 'cert', 'no_https', 'unreachable', 'outdated_cms']) expect(photoPlan(p, '', at)).toBeNull();
  });

  it('is kept per lead, read back as a data address and goes after a month and a half', async () => {
    const asked: [string, PhotoAsk][] = [];
    let now = new Date('2026-12-17T10:00:00Z');
    const photos = new SitePhotos({
      paths: { dataDir: dir },
      now: () => now,
      platform: { photograph: async (url, ask) => (asked.push([url, ask]), Buffer.from('jpeg')) },
    });
    expect(photos.of(7)).toBeNull();
    expect(await photos.take(7, 'slow', '', 'https://x.example')).toBe(false);
    expect(await photos.take(7, 'no_booking', '', 'https://x.example')).toBe(true);
    expect(asked).toEqual([['https://x.example', { screen: 'computer' }]]);
    expect(photos.of(7)).toMatchObject({ image: `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`, at: now.toISOString() });
    for (const f of readdirSync(join(dir, 'proofs'))) utimesSync(join(dir, 'proofs', f), now, now);
    expect(photos.sweep()).toBe(0);
    now = new Date('2027-02-05T10:00:00Z');
    expect(photos.sweep()).toBe(2);
    expect(photos.of(7)).toBeNull();
  });

  it('a fault that is not on the screen gets no picture, and the old one goes with it', async () => {
    const asked: PhotoAsk[] = [];
    let there: 'computer' | 'phone' | null = 'computer';
    const photos = new SitePhotos({ paths: { dataDir: dir }, now: () => new Date(), platform: { photograph: async (_url, ask) => (asked.push(ask), ask.screen === there ? Buffer.from(ask.screen) : null) } });
    expect(await photos.take(5, 'broken_media', 'logo.png', 'https://x.example')).toBe(true);
    // the logo loads again: the letter about it must not keep a picture that vouches for it
    there = null;
    expect(await photos.take(5, 'broken_media', 'logo.png', 'https://x.example')).toBe(false);
    expect(photos.of(5)).toBeNull();
    // template text that only the phone's page shows is photographed there
    there = 'phone';
    asked.length = 0;
    expect(await photos.take(6, 'placeholder', '"Lorem Ipsum"', 'https://x.example')).toBe(true);
    expect(asked.map((a) => a.screen)).toEqual(['computer', 'phone']);
    // a blank page has nothing to show on either screen: asked once
    there = null;
    asked.length = 0;
    expect(await photos.take(7, 'broken_links', '«Show Grooming» → /show.html', 'https://x.example')).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('is simply absent where there is no browser', async () => {
    expect(await new SitePhotos({ paths: { dataDir: dir }, now: () => new Date() }).take(1, 'no_booking', '', 'https://x.example')).toBe(false);
  });
});
