import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { worksContract } from './contract';
import { imageSize } from './service';

let app: TestApp;
const dirs: string[] = [];
afterEach(() => {
  app?.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const boot = () => {
  app = createTestApp({ modules: ['works', 'quality'] });
  return app.client(worksContract);
};

/** A JPEG header with the given size (only what the reader looks at). */
const jpeg = (w: number, h: number): Buffer => {
  const b = Buffer.alloc(30);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  b[3] = 0xc0;
  b.writeUInt16BE(17, 4);
  b[6] = 8;
  b.writeUInt16BE(h, 7);
  b.writeUInt16BE(w, 9);
  return b;
};

describe('works: the list', () => {
  it('starts with the works the hub shows and keeps them in order', async () => {
    const works = boot();
    const list = await works.list();
    expect(list.length).toBe(10);
    expect(list[0]!.slug).toBe('okwiat');
    expect(list.find((w) => w.slug === 'halden')!.url).toBe('https://halden-arch.pages.dev');
  });

  it('adds, edits and removes a work, refuses a repeated short name, and warns about platform limits', async () => {
    const works = boot();
    const w = await works.create({ slug: 'test-site', name: 'TEST', url: 'https://test.pages.dev', usemeTitle: 'x'.repeat(60), descPl: 'y'.repeat(300) });
    expect(w.limits.length).toBe(2);
    await expect(works.create({ slug: 'test-site', name: 'Again' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const fixed = await works.update({ id: w.id, patch: { usemeTitle: 'TEST — strona', descPl: 'krótki opis' } });
    expect(fixed.limits).toEqual([]);
    await works.remove({ id: w.id });
    expect((await works.list()).some((x) => x.slug === 'test-site')).toBe(false);
  });

  it('tells a 16:9 cover from another shape and from a missing file', async () => {
    const works = boot();
    const dir = mkdtempSync(path.join(tmpdir(), 'works-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'wide.jpg'), jpeg(1600, 900));
    writeFileSync(path.join(dir, 'square.jpg'), jpeg(900, 900));
    const a = await works.create({ slug: 'a-wide', name: 'A', cover: path.join(dir, 'wide.jpg') });
    const b = await works.create({ slug: 'b-square', name: 'B', cover: path.join(dir, 'square.jpg') });
    const c = await works.create({ slug: 'c-missing', name: 'C', cover: path.join(dir, 'nope.jpg') });
    const d = await works.create({ slug: 'd-none', name: 'D' });
    expect([a.coverState, b.coverState, c.coverState, d.coverState]).toEqual(['ok', 'ratio', 'missing', 'none']);
    expect(imageSize(jpeg(1200, 630))).toEqual({ w: 1200, h: 630 });
  });
});

describe('works: checks', () => {
  it('records whether an address answers', async () => {
    const works = boot();
    app.http.handler = (url) => (url.includes('okwiat') ? new Response('ok') : new Response('nope', { status: 503 }));
    const list = await works.checkLive({});
    expect(list.find((w) => w.slug === 'okwiat')!.live).toMatchObject({ ok: true, status: 200 });
    expect(list.find((w) => w.slug === 'mirra')!.live).toMatchObject({ ok: false, status: 503 });
  });

  it('compares the list with the public Useme profile by address', async () => {
    const works = boot();
    app.http.handler = () => new Response('<a href="https://okwiat.pages.dev">OKWIAT</a><a href="https://shear.pages.dev/">SHEAR</a><a href="https://stranger.pages.dev">other</a>');
    const r = await works.syncUseme();
    expect(r.listed.sort()).toEqual(['okwiat', 'shear']);
    expect(r.missing).toContain('halden');
    expect(r.extra).toEqual(['stranger.pages.dev']);
    expect((await works.list()).find((w) => w.slug === 'okwiat')!.onUseme).toBe(true);
  });

  it('stops a deploy when the project folder has a serious problem and lets a clean one through', async () => {
    const works = boot();
    const bad = mkdtempSync(path.join(tmpdir(), 'gate-'));
    const good = mkdtempSync(path.join(tmpdir(), 'gate-'));
    dirs.push(bad, good);
    writeFileSync(path.join(bad, 'app.js'), 'const x = eval(input);');
    writeFileSync(path.join(good, 'app.js'), 'export const x = 1;');
    const a = await works.create({ slug: 'bad-site', name: 'Bad', folder: bad });
    const b = await works.create({ slug: 'good-site', name: 'Good', folder: good });
    const stop = await works.gate({ id: a.id });
    expect(stop.ok).toBe(false);
    expect(stop.problems.join(' ')).toContain('eval');
    const go = await works.gate({ id: b.id });
    expect(go.ok).toBe(true);
    const list = await works.list();
    expect(list.find((w) => w.slug === 'bad-site')!.gate?.ok).toBe(false);
  });
});

describe('works: the catalogue from a terminal (29.12)', () => {
  it('adds a page by its short name, changes only what is given, and the undo brings the old one back', async () => {
    const works = boot();
    const put = (payload: object) => app.ctx.actions.propose({ kind: 'works.save', payload, source: 'assistant' });
    const added = put({ slug: 'konfigurator', name: 'KONFIGURATOR', url: 'https://konfigurator.pages.dev', kind: 'tool', shows: '3D i cena' });
    expect(added.status).toBe('done');
    const changed = put({ slug: 'okwiat', name: 'OKWIAT', kind: 'old' });
    const after = await works.list();
    expect(after.find((w) => w.slug === 'konfigurator')).toMatchObject({ kind: 'tool', shows: '3D i cena' });
    expect(after.find((w) => w.slug === 'okwiat')).toMatchObject({ kind: 'old', url: 'https://okwiat.pages.dev' });
    app.ctx.actions.undo(changed.id);
    app.ctx.actions.undo(added.id);
    const back = await works.list();
    expect(back.find((w) => w.slug === 'okwiat')!.kind).toBe('site');
    expect(back.some((w) => w.slug === 'konfigurator')).toBe(false);
  });
});
