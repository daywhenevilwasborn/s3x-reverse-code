import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { contentContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('content module', () => {
  it('plans posts by month and keeps signal numbers', async () => {
    app = createTestApp({ modules: ['content'] });
    const api = app.client(contentContract);
    await api.create({ title: 'Тизер «Void»', platform: 'telegram', plannedOn: '2026-10-20', signalNumber: 41 });
    await api.create({ title: 'Ноябрьский дроп', platform: 'instagram', plannedOn: '2026-11-03' });
    await api.create({ title: 'Идея без даты', platform: 'tiktok' });
    expect(await api.nextSignalNumber()).toBe(42);
    const october = await api.list({ from: '2026-10-01', to: '2026-10-31', unscheduled: false });
    expect(october.map((p) => p.title)).toEqual(['Тизер «Void»']);
    expect((await api.list({ from: '2026-10-01', to: '2026-10-31' })).length).toBe(2);
    const posted = await api.update({ id: october[0]!.id, patch: { status: 'posted' } });
    expect(posted.postedAt).not.toBeNull();
  });

  it('attaches files through the dialog and opens them by index only', async () => {
    app = createTestApp({ modules: ['content'] });
    const api = app.client(contentContract);
    const post = await api.create({ title: 'Карусель', platform: 'instagram' });
    app.platform.nextOpenFiles = ['C:\\brand\\void-01.png', 'relative/ignored.png', 'C:\\brand\\void-02.png'].map((p) =>
      process.platform === 'win32' ? p : p.replace(/^C:\\brand\\/, '/brand/'),
    );
    const withFiles = await api.attachFiles({ id: post.id });
    expect(withFiles.files).toHaveLength(2);
    await api.openFile({ id: post.id, index: 1 });
    expect(app.platform.openedPaths).toEqual([withFiles.files[1]]);
    await expect(api.openFile({ id: post.id, index: 5 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await api.detachFile({ id: post.id, index: 0 })).files).toEqual([withFiles.files[1]]);
  });
});
