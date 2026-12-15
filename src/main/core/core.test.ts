import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { actionsContract, appContract, windowContract } from '@shared/contracts/core';
import { DeskError, defineContract, mutation, query } from '@shared/ipc';
import { createTestApp } from '../testing/harness';
import { openMemoryDatabase } from '../db/connection';
import { migrationsFromFiles, runMigrations, schemaVersions } from '../db/migrate';
import { readOnlyView } from '../db/readonly';
import { implement, Router } from '../ipc/router';
import { defineAction } from './actions';
import { fakeCipher, SecretStore } from './secrets';
import { EventBus } from './events';
import { SettingsStore } from './settings-store';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from './logger';
import { ManualClock } from '@main/core/clock';

describe('migrations', () => {
  it('applies per-module migrations once and records schema_version', () => {
    const db = openMemoryDatabase();
    const sets = [
      { module: 'a', migrations: migrationsFromFiles({ './migrations/001_init.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);' }) },
      {
        module: 'b',
        migrations: migrationsFromFiles({
          './migrations/002_more.sql': 'ALTER TABLE b ADD COLUMN x TEXT;',
          './migrations/001_init.sql': 'CREATE TABLE b (id INTEGER PRIMARY KEY);',
        }),
      },
    ];
    expect(runMigrations(db, sets).map((m) => `${m.module}@${m.version}`)).toEqual(['a@1', 'b@1', 'b@2']);
    expect(runMigrations(db, sets)).toEqual([]);
    expect(schemaVersions(db)).toEqual({ a: 1, b: 2 });
  });

  it('rejects gaps and refuses to run on a newer schema', () => {
    expect(() => migrationsFromFiles({ '001_a.sql': '', '003_c.sql': '' })).toThrow(/without gaps/);
    expect(() => migrationsFromFiles({ 'init.sql': '' })).toThrow(/001_name/);
    const db = openMemoryDatabase();
    runMigrations(db, [{ module: 'a', migrations: migrationsFromFiles({ '001_a.sql': 'SELECT 1;', '002_b.sql': 'SELECT 1;' }) }]);
    expect(() => runMigrations(db, [{ module: 'a', migrations: migrationsFromFiles({ '001_a.sql': 'SELECT 1;' }) }])).toThrow(/newer data/);
  });

  it('rolls back a failing migration completely', () => {
    const db = openMemoryDatabase();
    const bad = migrationsFromFiles({ '001_bad.sql': 'CREATE TABLE ok (id INTEGER); THIS IS NOT SQL;' });
    expect(() => runMigrations(db, [{ module: 'x', migrations: bad }])).toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").get()).toBeUndefined();
    expect(schemaVersions(db)).toEqual({});
  });
});

describe('router', () => {
  const contract = defineContract('demo', {
    echo: query(z.object({ text: z.string().min(1) })).returns<string>(),
    save: mutation(z.object({ n: z.number().int() })).returns<number>(),
    boom: query(z.void()).returns<void>(),
    denied: query(z.void()).returns<void>(),
  });

  const build = () => {
    const onMutation = vi.fn();
    const onError = vi.fn();
    const router = new Router({ onMutation, onError });
    router.register(
      implement(contract, {
        echo: ({ text }) => text.toUpperCase(),
        save: ({ n }) => n * 2,
        boom: () => {
          throw new Error('secret internals');
        },
        denied: () => {
          throw new DeskError('FORBIDDEN', 'no');
        },
      }),
    );
    return { router, onMutation, onError };
  };

  it('validates input with zod before calling the handler', async () => {
    const { router } = build();
    expect(await router.dispatch('demo.echo', { text: 'ok' })).toEqual({ ok: true, data: 'OK' });
    const bad = await router.dispatch('demo.echo', { text: 42 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe('VALIDATION');
      expect(bad.error.issues?.[0]?.path).toBe('text');
    }
  });

  it('rejects unknown or malformed channels', async () => {
    const { router } = build();
    expect((await router.dispatch('demo.nope', {})).ok).toBe(false);
    const malformed = await router.dispatch('../etc/passwd', {});
    expect(!malformed.ok && malformed.error.code).toBe('UNKNOWN_CHANNEL');
    expect(!malformed.ok && malformed.error.code).toBe('UNKNOWN_CHANNEL');
  });

  it('broadcasts mutations, hides internal errors, passes DeskErrors through', async () => {
    const { router, onMutation, onError } = build();
    await router.dispatch('demo.save', { n: 2 });
    expect(onMutation).toHaveBeenCalledWith('demo', 'demo.save');
    const boom = await router.dispatch('demo.boom', undefined);
    expect(boom).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'internal error' } });
    expect(onError).toHaveBeenCalledOnce();
    const denied = await router.dispatch('demo.denied', undefined);
    expect(!denied.ok && denied.error.code).toBe('FORBIDDEN');
  });

  it('refuses duplicate channels and handlers without a procedure', () => {
    const { router } = build();
    expect(() => router.register(implement(contract, { echo: () => '', save: () => 1, boom: () => undefined, denied: () => undefined }))).toThrow(/duplicate/);
  });
});

describe('settings store', () => {
  it('fills defaults and deep-merges partial updates', () => {
    const app = createTestApp({ modules: [], plainSettings: true });
    const settings = app.ctx.settings;
    expect(settings.section('outreach').limits).toEqual({ facebook: 3, instagram: 3, email: 10, useme: 5, other: 5 });
    expect(settings.section('outreach').followUpOffsets).toEqual([]);
    settings.update('outreach', { limits: { facebook: 4 } });
    expect(settings.section('outreach').limits).toEqual({ facebook: 4, instagram: 3, email: 10, useme: 5, other: 5 });
    expect(() => settings.update('outreach', { limits: { email: -1 } })).toThrow(DeskError);
    expect(settings.section('outreach').limits.email).toBe(10);
    app.close();
  });

  it('in the shared mode keeps each computer’s own settings in its file and shares the rest', () => {
    const app = createTestApp({ modules: [] });
    const { db } = app.ctx;
    // the first computer had its own folder in the database before the team was set up
    app.ctx.settings.update('reverse', { vaultPath: 'D:\\Vault', direction: 'x' });
    app.ctx.settings.update('outreach', { limits: { email: 20 } });
    const dir = mkdtempSync(join(tmpdir(), 'dev-'));
    const clock = new ManualClock('2026-11-04T10:00:00Z');
    const first = new SettingsStore(db, new EventBus(), clock, { file: join(dir, 'first.json'), inherit: true });
    const second = new SettingsStore(db, new EventBus(), clock, { file: join(dir, 'second.json'), inherit: false });
    expect(first.section('reverse').vaultPath).toBe('D:\\Vault');
    expect(second.section('reverse').vaultPath).toBe(''); // never someone else's folder
    expect(second.section('outreach').limits.email).toBe(20); // shared
    second.update('reverse', { vaultPath: 'C:\\Notes', siteHolders: ['S3X-000001'] });
    first.invalidate();
    expect(first.section('reverse').vaultPath).toBe('D:\\Vault');
    expect(first.section('reverse').siteHolders).toEqual(['S3X-000001']); // the shared key travelled
    const row = JSON.parse((db.prepare("SELECT value FROM settings WHERE key = 'reverse'").get() as { value: string }).value) as Record<string, unknown>;
    expect(row['vaultPath']).toBeUndefined(); // own keys never land in the shared row
    app.close();
  });

  it('falls back to defaults for a corrupted section only', () => {
    const app = createTestApp({ modules: [] });
    app.ctx.settings.update('app', { closeToTray: false });
    app.ctx.db.prepare("UPDATE settings SET value = '{broken' WHERE key = 'app'").run();
    app.ctx.settings.update('feeds', { pollIntervalMin: 30 });
    expect(app.ctx.settings.section('app').closeToTray).toBe(true);
    expect(app.ctx.settings.section('feeds').pollIntervalMin).toBe(30);
    app.close();
  });
});

describe('secret store', () => {
  it('stores ciphertext only and reports set/not set', () => {
    const app = createTestApp({ modules: [] });
    const secrets = app.ctx.secrets;
    expect(secrets.status()['discord.webhookUrl']).toBe(false);
    const url = 'https://discord.com/api/webhooks/123456/abcDEF-ghi';
    secrets.set('discord.webhookUrl', url);
    expect(secrets.status()['discord.webhookUrl']).toBe(true);
    expect(secrets.get('discord.webhookUrl')).toBe(url);
    expect(Object.values(secrets.status()).every((v) => typeof v === 'boolean')).toBe(true);
    secrets.clear('discord.webhookUrl');
    expect(secrets.get('discord.webhookUrl')).toBeNull();
    app.close();
  });

  it('writes one warning per key and stored value when a secret cannot be decrypted on this computer (2026-12-09)', () => {
    const app = createTestApp({ modules: [] });
    const warn = vi.fn();
    const otherMachine = { ...fakeCipher, decrypt: (): string => { throw new Error('encrypted for another Windows user'); } };
    const store = new SecretStore(app.paths.secretsFile, otherMachine, { ...silentLogger, warn }, new EventBus());
    store.set('assistant.apiKey', 'sk-test-123');
    for (let i = 0; i < 3; i += 1) expect(store.get('assistant.apiKey')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    store.set('assistant.apiKey', 'sk-test-456'); // a value saved again is tried, and reported, afresh
    expect(store.get('assistant.apiKey')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    app.close();
  });

  it('validates values and never falls back to plain text', () => {
    const app = createTestApp({ modules: [] });
    expect(() => app.ctx.secrets.set('discord.webhookUrl', 'https://evil.example.com/api/webhooks/1/x')).toThrow(DeskError);
    expect(() => app.ctx.secrets.set('webhook.secret', 'short')).toThrow(DeskError);
    const noCrypto = new SecretStore(app.paths.secretsFile, { ...fakeCipher, isAvailable: () => false }, silentLogger, new EventBus());
    expect(() => noCrypto.set('assistant.apiKey', 'sk-test-123')).toThrow(/not available/);
    app.close();
  });
});

describe('confirmed actions', () => {
  const setup = () => {
    const app = createTestApp({ modules: [] });
    const executed: string[] = [];
    app.ctx.actions.register(
      defineAction({
        kind: 'test.post',
        module: 'test',
        outbound: true,
        assistant: true,
        schema: z.object({ text: z.string().min(1) }),
        describe: (p) => ({ title: `post ${p.text}`, preview: p.text }),
        execute: (p) => {
          if (p.text === 'fail') throw new Error('remote said no');
          executed.push(p.text);
          return 'sent';
        },
      }),
    );
    app.ctx.actions.register(
      defineAction({
        kind: 'test.local',
        module: 'test',
        outbound: false,
        assistant: false,
        schema: z.object({}),
        describe: () => ({ title: 'local', preview: '' }),
        execute: () => undefined,
      }),
    );
    return { app, executed, actions: app.client(actionsContract) };
  };

  it('queues proposals and executes only on confirm, exactly once', async () => {
    const { app, executed, actions } = setup();
    const proposed = app.ctx.actions.propose({ kind: 'test.post', payload: { text: 'hello' }, source: 'assistant' });
    expect(proposed.status).toBe('pending');
    expect(executed).toEqual([]);
    expect(await actions.pendingCount()).toBe(1);
    const done = await actions.confirm({ id: proposed.id });
    expect(done.status).toBe('done');
    expect(done.result).toBe('sent');
    expect(executed).toEqual(['hello']);
    await expect(actions.confirm({ id: proposed.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(executed).toEqual(['hello']);
    app.close();
  });

  it('enforces per-kind assistant permission and payload schema', () => {
    const { app } = setup();
    expect(() => app.ctx.actions.propose({ kind: 'test.local', payload: {}, source: 'assistant' })).toThrow(/cannot be proposed/);
    expect(() => app.ctx.actions.propose({ kind: 'test.post', payload: { text: '' }, source: 'user' })).toThrow(/invalid payload/);
    expect(() => app.ctx.actions.propose({ kind: 'nope', payload: {}, source: 'user' })).toThrow(/unknown action kind/);
    app.close();
  });

  it('records failures, allows an explicit retry and rejection', async () => {
    const { app, actions } = setup();
    const failing = app.ctx.actions.propose({ kind: 'test.post', payload: { text: 'fail' }, source: 'user' });
    const failed = await actions.confirm({ id: failing.id });
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('remote said no');
    const rejected = await actions.reject({ id: failing.id });
    expect(rejected.status).toBe('rejected');
    await expect(actions.confirm({ id: failing.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    app.close();
  });

  it('marks actions interrupted by a crash as failed', () => {
    const { app } = setup();
    const a = app.ctx.actions.propose({ kind: 'test.post', payload: { text: 'x' }, source: 'user' });
    app.ctx.db.prepare("UPDATE pending_actions SET status = 'executing' WHERE id = ?").run(a.id);
    expect(app.ctx.actions.recoverInterrupted()).toBe(1);
    expect(app.ctx.actions.get(a.id)?.status).toBe('failed');
    app.close();
  });
});

describe('read-only view', () => {
  it('allows SELECT and blocks every write', () => {
    const db = openMemoryDatabase();
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES (\'a\');');
    const ro = readOnlyView(db);
    expect(ro.all<{ v: string }>('SELECT v FROM t')).toEqual([{ v: 'a' }]);
    expect(() => ro.all("UPDATE t SET v = 'b'")).toThrow(/read-only/);
    expect(() => ro.get('DELETE FROM t')).toThrow(/read-only/);
    expect(() => ro.all("INSERT INTO t (v) VALUES ('c') RETURNING id")).toThrow(/read-only/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 1 });
  });
});

describe('core ipc', () => {
  it('serves app info and an empty search without modules', async () => {
    const app = createTestApp({ modules: [] });
    const api = app.client(appContract);
    expect((await api.info()).name).toBe('S3X REVERSE');
    expect(await api.modules()).toEqual([]);
    expect(await api.search({ q: 'кофейня' })).toEqual([]);
    app.close();
  });
});

describe('window edges (chrome-thin look)', () => {
  it('reads and sets the bounds, lets clicks through the margin, and refuses a window under the minimum', async () => {
    const t = createTestApp();
    const win = t.client(windowContract);
    expect(await win.bounds()).toEqual({ x: 0, y: 0, width: 1320, height: 840 });
    await win.setBounds({ x: 40, y: 30, width: 1200, height: 700 });
    expect(t.platform.bounds).toEqual({ x: 40, y: 30, width: 1200, height: 700 });
    await expect(win.setBounds({ x: 0, y: 0, width: 200, height: 700 })).rejects.toThrow();
    await win.passThrough({ through: true });
    expect(t.platform.passThrough).toBe(true);
    t.close();
  });
});
