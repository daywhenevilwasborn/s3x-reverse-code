import { afterEach, describe, expect, it } from 'vitest';
import { agentsContract } from '@modules/agents/contract';
import { agentsService } from '@modules/agents/services';
import { createTestApp, type TestApp } from '../testing/harness';
import { compareVersions, guardVersion, heartbeat, latestRelease, readTeam, runsAgent, sendsOutside, SOLO, writeTeam, type Team } from './team';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAIN: Team = { mode: 'shared', role: 'main', member: 'lelouch', url: 'libsql://team.turso.io' };
const MEMBER: Team = { mode: 'shared', role: 'member', member: 'friend', url: 'libsql://team.turso.io' };

let apps: TestApp[] = [];
afterEach(() => {
  // the second app shares the first one's database: close it last
  for (const a of apps.reverse()) a.close();
  apps = [];
});

describe('team: who does what in the shared REVERSE', () => {
  it('reads and writes team.json, falls back to solo on anything broken', () => {
    const dir = mkdtempSync(join(tmpdir(), 'team-'));
    expect(readTeam(join(dir, 'none.json'))).toEqual(SOLO);
    writeTeam(join(dir, 'team.json'), MEMBER);
    expect(readTeam(join(dir, 'team.json'))).toEqual(MEMBER);
    expect(() => writeTeam(join(dir, 'x.json'), { ...MEMBER, url: 'https://evil.example' })).toThrow();
  });

  it('only the main computer sends; each computer runs its own agents, the main one also the shared ones', () => {
    expect(sendsOutside(SOLO)).toBe(true);
    expect(sendsOutside(MAIN)).toBe(true);
    expect(sendsOutside(MEMBER)).toBe(false);
    expect(runsAgent(SOLO, 'friend')).toBe(true);
    expect(runsAgent(MAIN, '')).toBe(true);
    expect(runsAgent(MEMBER, '')).toBe(false);
    expect(runsAgent(MEMBER, 'friend')).toBe(true);
    expect(runsAgent(MAIN, 'friend')).toBe(false);
  });

  it('two computers on one database: a task is claimed once, an agent of the member never runs on the main computer', async () => {
    const main = createTestApp({ modules: ['agents'], team: MAIN });
    apps.push(main);
    const member = createTestApp({ modules: ['agents'], team: MEMBER, db: main.ctx.db });
    apps.push(member);
    const api = main.client(agentsContract);
    const agent = (await api.overview()).find((a) => a.slug === 'researcher')!;
    const task = await api.taskCreate({ agentId: agent.id, title: 'Исследование', brief: '' });
    const a = agentsService(main.ctx), b = agentsService(member.ctx);
    expect(a.claim(task.id, 'lelouch')).toBe(true);
    expect(b.claim(task.id, 'friend')).toBe(false); // already taken
    expect(a.claim(task.id, 'lelouch')).toBe(true); // the same computer after a restart
    a.setOwner(agent.id, 'Friend');
    expect(b.ownerOf(agent.id)).toBe('friend');
    expect(runsAgent(main.ctx.team, b.ownerOf(agent.id))).toBe(false);
    expect(runsAgent(member.ctx.team, b.ownerOf(agent.id))).toBe(true);
  });

  it('versions: the newest app raises the floor, an older one is told to update; presence and releases are read back', () => {
    const app = createTestApp({ modules: [], team: MAIN });
    apps.push(app);
    const { db, clock } = app.ctx;
    expect(compareVersions('0.2.120', '0.2.99')).toBe(1);
    expect(compareVersions('0.2.5', '0.2.5')).toBe(0);
    expect(guardVersion(db, '0.2.10', clock)).toBeNull();
    expect(guardVersion(db, '0.2.12', clock)).toBeNull();
    expect(guardVersion(db, '0.2.11', clock)).toBe('0.2.12'); // too old now
    heartbeat(db, MAIN, '0.2.12', clock);
    expect(db.prepare('SELECT member, version FROM team_presence').all()).toEqual([{ member: 'lelouch', version: '0.2.12' }]);
    db.prepare("INSERT INTO app_release (version, summary, published_at) VALUES ('0.2.9', 'a', 'x'), ('0.2.13', 'b', 'y')").run();
    expect(latestRelease(db)).toEqual({ version: '0.2.13', summary: 'b' });
  });
});
