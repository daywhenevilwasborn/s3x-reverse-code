import { describe, expect, it, vi } from 'vitest';
import { inspectPort, isTrusted, launchProblems, LinkGuard, parseNetstat, type LinkGuardDeps } from './link-guard';

const APP = 100;
const table = (lines: string[]) => ['Active Connections', '', '  Proto  Local Address          Foreign Address        State           PID', ...lines.map((l) => `  ${l}`)].join('\r\n');
const listen = `TCP    127.0.0.1:9347         0.0.0.0:0              LISTENING       ${APP}`;

describe('netstat reading', () => {
  it('finds the client of the port and who it is', () => {
    const rows = parseNetstat(
      table([
        listen,
        `TCP    127.0.0.1:9347         127.0.0.1:51000        ESTABLISHED     ${APP}`,
        'TCP    127.0.0.1:51000        127.0.0.1:9347         ESTABLISHED     777',
        'TCP    127.0.0.1:51010        127.0.0.1:9347         TIME_WAIT       0',
        'TCP    [::1]:8080             [::]:0                 LISTENING       555',
      ]),
    );
    const v = inspectPort(rows, 9347, new Set([APP]));
    expect(v.exposed).toBe(false);
    expect(v.clients).toEqual([{ pid: 777, port: 51000 }]);
    expect(v.closed).toEqual([51010]);
  });

  it('calls a port open to the network exposed', () => {
    const v = inspectPort(parseNetstat(table([`TCP    0.0.0.0:9347           0.0.0.0:0              LISTENING       ${APP}`])), 9347, new Set([APP]));
    expect(v.exposed).toBe(true);
  });

  it('trusts Claude Code and its children, and paths the owner trusted', () => {
    expect(isTrusted({ pid: 1, name: 'node.exe', path: 'C:/x/node.exe', parents: ['bash.exe', 'claude.exe'] }, [])).toBe(true);
    expect(isTrusted({ pid: 1, name: 'evil.exe', path: 'C:/t/evil.exe', parents: ['explorer.exe'] }, [])).toBe(false);
    expect(isTrusted({ pid: 1, name: 'tool.exe', path: 'C:/Tools/Tool.exe', parents: [] }, ['c:/tools/tool.exe'])).toBe(true);
  });

  it('names launches the settings never asked for', () => {
    const base = { argv: [], flagOn: true, portSwitch: '9222', inspectorUrl: undefined, runAsNode: false };
    expect(launchProblems(base)).toEqual([]);
    expect(launchProblems({ ...base, flagOn: false })).toHaveLength(1);
    expect(launchProblems({ ...base, argv: ['--remote-debugging-address=0.0.0.0'] })).toHaveLength(1);
    expect(launchProblems({ ...base, argv: ['--remote-debugging-address=127.0.0.1'] })).toEqual([]);
    expect(launchProblems({ ...base, inspectorUrl: 'ws://127.0.0.1:9229/x' })).toHaveLength(1);
  });
});

function guard(over: Partial<LinkGuardDeps> & { tables: string[] }) {
  let i = 0;
  let clock = Date.parse('2026-11-20T10:00:00Z');
  const alarm = vi.fn();
  const closeLink = vi.fn();
  const g = new LinkGuard({
    port: 9347,
    ownPids: () => new Set([APP]),
    netstat: async () => over.tables[Math.min(i++, over.tables.length - 1)]!,
    lookup: async (pid) => (pid === 777 ? { pid, name: 'evil.exe', path: 'C:/t/evil.exe', parents: ['explorer.exe'] } : { pid, name: 'node.exe', path: 'C:/n/node.exe', parents: ['claude.exe'] }),
    claudeRunning: async () => false,
    trustedPaths: () => [],
    autoOffHours: () => 12,
    busy: () => false,
    alarm,
    journal: () => {},
    closeLink,
    now: () => new Date(clock),
    ...over,
  });
  return { g, alarm, closeLink, advance: (ms: number) => (clock += ms) };
}

describe('the guard', () => {
  it('raises an alarm once for a stranger and stays quiet for Claude Code', async () => {
    const t = table([
      listen,
      'TCP    127.0.0.1:51000        127.0.0.1:9347         ESTABLISHED     777',
      'TCP    127.0.0.1:51001        127.0.0.1:9347         ESTABLISHED     777',
      'TCP    127.0.0.1:52000        127.0.0.1:9347         ESTABLISHED     888',
    ]);
    const { g, alarm } = guard({ tables: [t, t] });
    await g.tick();
    await g.tick();
    expect(alarm).toHaveBeenCalledTimes(1);
    expect(alarm.mock.calls[0]![1]).toContain('evil.exe');
    const s = g.status();
    expect(s.clients.map((c) => [c.name, c.trusted])).toEqual([['evil.exe', false], ['node.exe', true]]);
    expect(s.events.map((e) => e.kind).sort()).toEqual(['client', 'trusted']);
  });

  it('a short unseen connection alarms only when Claude Code is not around', async () => {
    const t = table([listen, 'TCP    127.0.0.1:51010        127.0.0.1:9347         TIME_WAIT       0']);
    const lone = guard({ tables: [t] });
    await lone.g.tick();
    expect(lone.alarm).toHaveBeenCalledTimes(1);
    const near = guard({ tables: [t], claudeRunning: async () => true });
    await near.g.tick();
    expect(near.alarm).not.toHaveBeenCalled();
    expect(near.g.status().events[0]!.kind).toBe('short');
  });

  it('a client gone before it could be read counts as a short connection, not as a stranger', async () => {
    // seen connected, but the process had left when the guard looked it up (a quick script of Claude Code's)
    const t = table([listen, 'TCP    127.0.0.1:51020        127.0.0.1:9347         ESTABLISHED     18256']);
    const near = guard({ tables: [t, t], lookup: async () => null, claudeRunning: async () => true });
    await near.g.tick();
    await near.g.tick();
    expect(near.alarm).not.toHaveBeenCalled();
    expect(near.g.status().events.map((e) => e.kind)).toEqual(['short']);
    expect(near.g.status().clients).toEqual([]);
    const lone = guard({ tables: [t], lookup: async () => null });
    await lone.g.tick();
    expect(lone.alarm).toHaveBeenCalledTimes(1);
  });

  it('closes the link when the port opens to the network', async () => {
    const { g, alarm, closeLink } = guard({ tables: [table([`TCP    0.0.0.0:9347           0.0.0.0:0              LISTENING       ${APP}`])] });
    await g.tick();
    expect(alarm).toHaveBeenCalledTimes(1);
    expect(closeLink).toHaveBeenCalledTimes(1);
  });

  it('turns itself off after hours unused, but not under the owner', async () => {
    let busy = true;
    const { g, closeLink, advance } = guard({ tables: [table([listen])], busy: () => busy });
    advance(13 * 3_600_000);
    await g.tick();
    expect(closeLink).not.toHaveBeenCalled();
    busy = false;
    await g.tick();
    expect(closeLink).toHaveBeenCalledTimes(1);
  });
});
