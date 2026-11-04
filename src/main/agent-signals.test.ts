import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAgentSignal } from '@shared/agent-signal';
import type { ToastInput } from '@shared/toast';
import { AgentSignalInbox } from './agent-signals';
import type { Logger } from './core/logger';

const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;

describe('parseAgentSignal', () => {
  it('builds the card for each agent and state', () => {
    expect(parseAgentSignal('{"who":"llivel","kind":"done"}')).toMatchObject({ title: 'Лливель закончила', kind: 'agents', tone: 'ok' });
    expect(parseAgentSignal('{"who":"eye","kind":"done"}')?.title).toBe('Глаз закончил');
    expect(parseAgentSignal('{"who":"eye","kind":"input"}')).toMatchObject({ title: 'Глаз ждёт тебя', tone: 'info' });
  });

  it('never lets text from the file onto the card', () => {
    const toast = parseAgentSignal('{"who":"llivel","kind":"done","title":"чужой текст","body":"чужой текст"}');
    expect(JSON.stringify(toast)).not.toContain('чужой');
  });

  it('refuses anything else', () => {
    for (const text of ['', 'null', '[]', '{}', '{"who":"someone","kind":"done"}', '{"who":"eye","kind":"other"}', 'not json']) {
      expect(parseAgentSignal(text)).toBeNull();
    }
  });
});

describe('AgentSignalInbox', () => {
  let dir: string;
  let shown: ToastInput[];
  const inbox = (): AgentSignalInbox => new AgentSignalInbox(dir, { show: (t) => shown.push(t) }, log);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-signals-'));
    shown = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('shows a signal and removes its file', () => {
    writeFileSync(join(dir, 'a.json'), '{"who":"llivel","kind":"done"}');
    inbox().drain();
    expect(shown.map((t) => t.title)).toEqual(['Лливель закончила']);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes old, oversized and broken signals without showing them', () => {
    const old = join(dir, 'old.json');
    writeFileSync(old, '{"who":"eye","kind":"done"}');
    const past = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(old, past, past);
    writeFileSync(join(dir, 'big.json'), `{"who":"eye","kind":"done","x":"${'y'.repeat(2000)}"}`);
    writeFileSync(join(dir, 'bad.json'), 'not json');
    inbox().drain();
    expect(shown).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('leaves a file still being written alone', () => {
    writeFileSync(join(dir, 'a.json.tmp'), '{"who":"eye"');
    inbox().drain();
    expect(shown).toEqual([]);
    expect(readdirSync(dir)).toEqual(['a.json.tmp']);
  });
});
