import { backgroundJobs } from '@main/core/jobs';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DeskError } from '@shared/ipc';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { CouponProposalSchema, DeliverProposalSchema, siteContract, TicketProposalSchema, type SiteCoupon, type SiteProfile, type SiteStatus, type SiteTicket, type SiteUser } from './contract';

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The brand website, seen through its own operator API (`x-notify-secret`), never through its
 * database: the site keeps its rules (numbers, stock, expiry) and this app only asks. Everything
 * that changes something on the site is a ConfirmedAction, so it waits for a click.
 */
export class SiteService {
  private child: ChildProcess | null = null;
  /** accounts created in the last 24 h, refreshed by the poller (empty until the first successful check) */
  recent: SiteUser[] = [];

  constructor(private readonly ctx: AppContext) {}

  private url(): string {
    return this.ctx.settings.section('reverse').siteUrl.replace(/\/+$/, '');
  }

  private dir(): string {
    return this.ctx.settings.section('reverse').siteDir;
  }

  /** The folder has a package.json that depends on Next.js and has a `dev` script. */
  canStart(): boolean {
    const dir = this.dir();
    if (!dir) return false;
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string>; dependencies?: Record<string, string> };
      return !!pkg.scripts?.['dev'] && !!pkg.dependencies?.['next'];
    } catch {
      return false;
    }
  }

  async isUp(): Promise<boolean> {
    const url = this.url();
    if (!url) return false;
    try {
      // any answer (even the site's password gate redirecting) means a server is listening
      await this.ctx.http(url, { method: 'GET', signal: AbortSignal.timeout(3000) });
      return true;
    } catch {
      return false;
    }
  }

  async status(): Promise<SiteStatus> {
    return {
      url: this.url(),
      up: await this.isUp(),
      running: !!this.child && this.child.exitCode === null,
      canStart: this.canStart(),
      hasSecret: this.ctx.secrets.get('site.notifySecret') !== null,
    };
  }

  async start(): Promise<SiteStatus> {
    if (await this.isUp()) return this.status();
    if (!this.canStart()) throw new DeskError('VALIDATION', ru.siteMain.noDir);
    const cwd = this.dir();
    const child =
      process.platform === 'win32'
        ? spawn('cmd.exe', ['/d', '/s', '/c', 'npm run dev'], { cwd, windowsHide: true, stdio: 'ignore' })
        : spawn('npm', ['run', 'dev'], { cwd, stdio: 'ignore' });
    child.on('error', (error) => this.ctx.log.warn('site start failed', error));
    child.on('exit', () => {
      if (this.child === child) this.child = null;
    });
    this.child = child;
    this.ctx.log.info(`site started from ${cwd}`);
    // give the dev server a moment so the first status already says "up"
    for (let i = 0; i < 12 && !(await this.isUp()); i++) await new Promise((r) => setTimeout(r, 1000));
    return this.status();
  }

  async stop(): Promise<SiteStatus> {
    const child = this.child;
    if (child && child.exitCode === null && child.pid) {
      if (process.platform === 'win32') {
        // the whole tree: npm → node → next
        await new Promise<void>((resolve) => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
      } else {
        child.kill();
      }
      this.ctx.log.info('site stopped');
    }
    this.child = null;
    return this.status();
  }

  dispose(): void {
    if (this.child && this.child.exitCode === null && this.child.pid && process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(this.child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    } else {
      this.child?.kill();
    }
    this.child = null;
  }

  private async operator(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
    const secret = this.ctx.secrets.get('site.notifySecret');
    if (!secret) throw new DeskError('VALIDATION', ru.siteMain.noSecret);
    const url = this.url();
    if (!url) throw new DeskError('VALIDATION', ru.siteMain.noUrl);
    let response: Response;
    try {
      response = await this.ctx.http(`${url}${path}`, {
        method: init.method,
        headers: { 'x-notify-secret': secret, ...(init.body ? { 'content-type': 'application/json' } : {}) },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // never follow a redirect with the secret attached
        redirect: 'error',
      });
    } catch {
      throw new DeskError('UNAVAILABLE', ru.siteMain.unreachable(url));
    }
    if (response.status === 401) throw new DeskError('FORBIDDEN', ru.siteMain.wrongSecret);
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) throw new DeskError('UNAVAILABLE', ru.siteMain.failed(response.status, typeof data?.['error'] === 'string' ? data['error'] : ''));
    return data;
  }

  async newUsers(sinceHours: number): Promise<{ users: SiteUser[] }> {
    const since = new Date(this.ctx.clock.now().getTime() - sinceHours * 3_600_000).toISOString();
    const data = (await this.operator(`/api/admin/new-users?since=${encodeURIComponent(since)}`, { method: 'GET' })) as { users?: SiteUser[] } | null;
    return { users: data?.users ?? [] };
  }

  async profile(designation: string): Promise<SiteProfile> {
    const profile = (await this.operator(`/api/admin/profile?designation=${encodeURIComponent(designation)}`, { method: 'GET' })) as SiteProfile;
    return { ...profile, avatarData: await this.avatarData(profile.avatarUrl) };
  }

  /** Only pictures from the configured site itself, small, as a data URL. */
  private async avatarData(avatarUrl: string | null): Promise<string | null> {
    if (!avatarUrl) return null;
    try {
      const base = new URL(this.url());
      const target = new URL(avatarUrl, base);
      if (target.origin !== base.origin) return null;
      const response = await this.ctx.http(target.toString(), { signal: AbortSignal.timeout(8000) });
      const type = response.headers.get('content-type') ?? '';
      if (!response.ok || !type.startsWith('image/')) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 3_000_000) return null;
      return `data:${type};base64,${bytes.toString('base64')}`;
    } catch {
      return null;
    }
  }

  async coupons(designation?: string): Promise<{ coupons: SiteCoupon[] }> {
    const query = designation ? `?designation=${encodeURIComponent(designation)}` : '';
    const data = (await this.operator(`/api/admin/coupons${query}`, { method: 'GET' })) as { coupons?: SiteCoupon[] } | null;
    return { coupons: data?.coupons ?? [] };
  }

  async tickets(designation?: string): Promise<{ tickets: SiteTicket[] }> {
    const query = designation ? `?designation=${encodeURIComponent(designation)}` : '';
    const data = (await this.operator(`/api/admin/tickets${query}`, { method: 'GET' })) as { tickets?: SiteTicket[] } | null;
    return { tickets: data?.tickets ?? [] };
  }

  /** Quiet check for the dashboard: does nothing without the secret or while the site is down. */
  async refreshRecent(): Promise<void> {
    if (!this.ctx.secrets.get('site.notifySecret') || !(await this.isUp())) return;
    try {
      this.recent = (await this.newUsers(24)).users;
      this.ctx.events.emit({ type: 'data:changed', namespace: 'site' });
    } catch (error) {
      this.ctx.log.warn('site check failed', error);
    }
  }

  async post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return ((await this.operator('/api/admin/tickets', { method: 'POST', body })) ?? {}) as Record<string, unknown>;
  }
}

const live = new Set<SiteService>();
const timers = new Set<ReturnType<typeof setInterval>>();
// every poll wakes the site's database (Neon suspends after ~5 idle minutes), so polling every
// 5 minutes kept it awake around the clock and burned the monthly compute quota
const POLL_MS = 60 * 60_000;
export const siteService = perContext((ctx: AppContext) => {
  const svc = new SiteService(ctx);
  live.add(svc);
  return svc;
});

export default defineModule({
  id: 'site',
  migrations: [],

  ipc: (ctx) => {
    const svc = siteService(ctx);
    return [
      implement(siteContract, {
        status: () => svc.status(),
        start: () => svc.start(),
        stop: () => svc.stop(),
        chooseDir: async () => {
          const dir = await ctx.platform.pickFolder({ title: ru.siteMain.pickTitle });
          if (!dir) return null;
          ctx.settings.update('reverse', { siteDir: dir });
          return dir;
        },
        newUsers: ({ sinceHours }) => svc.newUsers(sinceHours),
        profile: ({ designation }) => svc.profile(designation),
        coupons: ({ designation }) => svc.coupons(designation),
        tickets: ({ designation }) => svc.tickets(designation),
        proposeTicket: (payload) => ctx.actions.propose({ kind: 'site.ticket', payload, source: 'user' }),
        proposeCoupon: (payload) => ctx.actions.propose({ kind: 'site.coupon', payload, source: 'user' }),
        proposeDeliver: (payload) => ctx.actions.propose({ kind: 'site.deliver', payload, source: 'user' }),
      }),
    ];
  },

  counters: (ctx) => {
    if (!ctx.secrets.get('site.notifySecret')) return [];
    const n = siteService(ctx).recent.length;
    return [{ id: 'site.newUsers', module: 'site', value: n, tone: n > 0 ? 'ok' : 'default', target: { screen: 'site' } }];
  },

  reminders: (ctx) =>
    siteService(ctx).recent.map((u) => ({
      key: `site:user:${u.designation}`,
      category: 'signals' as const,
      ...ru.toasts.siteUser(u.designation, u.nickname),
      target: { screen: 'site' },
    })),

  start: (ctx) => {
    const svc = siteService(ctx);
    backgroundJobs.every({ id: 'site.recent', label: 'сайт бренда: новые пользователи', firstMs: 10_000, everyMs: POLL_MS, run: () => svc.refreshRecent() });
  },

  actionKinds: (ctx) => {
    const svc = siteService(ctx);
    return [
      defineAction({
        kind: 'site.ticket',
        module: 'site',
        outbound: true,
        assistant: true,
        schema: TicketProposalSchema,
        describe: (p) => ru.actionKinds.siteTicket(p.designation, p.entry),
        execute: async (p) => {
          const res = await svc.post({ action: 'issue', designation: p.designation, collection: p.collection, entry: p.entry, kind: p.kind });
          return ru.siteMain.ticketIssued(String(res['number'] ?? '?'), p.designation);
        },
      }),
      defineAction({
        kind: 'site.coupon',
        module: 'site',
        outbound: true,
        assistant: true,
        schema: CouponProposalSchema,
        describe: (p) => ru.actionKinds.siteCoupon(p.designation, p.title, p.days),
        execute: async (p) => {
          const res = await svc.post({ action: 'coupon', designation: p.designation, title: p.title, detail: p.detail, stock: p.stock, days: p.days });
          return ru.siteMain.couponIssued(String(res['code'] ?? '?'), p.designation);
        },
      }),
      defineAction({
        kind: 'site.deliver',
        module: 'site',
        outbound: true,
        assistant: true,
        schema: DeliverProposalSchema,
        describe: (p) => ru.actionKinds.siteDeliver(p.number),
        execute: async (p) => {
          const res = await svc.post({ action: 'deliver', number: p.number });
          return ru.siteMain.delivered(Number(res['updated'] ?? 0), p.number);
        },
      }),
    ];
  },

  // the dev site this app started must not outlive it
  stop: () => {
    backgroundJobs.cancel('site.recent');
    for (const t of timers) clearInterval(t);
    timers.clear();
    for (const svc of live) svc.dispose();
  },
});
