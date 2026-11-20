import { app, BrowserWindow, shell } from 'electron';
import { execFile } from 'node:child_process';
import { url as inspectorUrl } from 'node:inspector';
import type { AppContext } from './core/context';
import type { Logger } from './core/logger';
import { launchProblems, LinkGuard, type ProcInfo } from './link-guard';

function run(file: string, args: string[], timeout = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

// one PowerShell call per new client: its name, path and up to eight parents
const LOOKUP = `
$p = Get-CimInstance Win32_Process -Filter "ProcessId=__PID__"
if (-not $p) { exit }
$parents = @(); $cur = $p
for ($i = 0; $i -lt 8; $i++) {
  $cur = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $cur.ParentProcessId)
  if (-not $cur) { break }
  $parents += $cur.Name
}
@{ name = $p.Name; path = [string]$p.ExecutablePath; parents = $parents } | ConvertTo-Json -Compress
`;

async function lookup(pid: number): Promise<ProcInfo | null> {
  try {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LOOKUP.replace('__PID__', String(Math.trunc(pid)))]);
    const j = JSON.parse(out.trim() || 'null') as { name?: string; path?: string; parents?: string[] | string } | null;
    if (!j?.name) return null;
    const parents = Array.isArray(j.parents) ? j.parents : j.parents ? [j.parents] : [];
    return { pid, name: j.name, path: j.path ?? '', parents };
  } catch {
    return null;
  }
}

async function claudeRunning(): Promise<boolean> {
  try {
    return /claude\.exe/i.test(await run('tasklist.exe', ['/FI', 'IMAGENAME eq claude.exe', '/FO', 'CSV', '/NH']));
  } catch {
    return false;
  }
}

/** Starts the port guard (when the link is on) and checks how the app was started. */
export function startLinkGuard(ctx: AppContext, log: Logger, options: { flagOn: boolean; closeLink: () => void }): LinkGuard {
  const portSwitch = app.commandLine.getSwitchValue('remote-debugging-port');
  const port = portSwitch && /^\d{2,5}$/.test(portSwitch) ? Number(portSwitch) : null;
  const alarm = (title: string, body: string) => {
    log.warn(`link guard: ${title}: ${body}`);
    shell.beep();
    ctx.notifier.show({ title, body, kind: 'system', tone: 'new', target: { screen: 'settings', tab: 'app' } });
  };
  const guard = new LinkGuard({
    port,
    ownPids: () => new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)]),
    netstat: () => run('netstat.exe', ['-ano', '-p', 'tcp']),
    lookup,
    claudeRunning,
    trustedPaths: () => ctx.settings.section('app').linkTrusted,
    autoOffHours: () => ctx.settings.section('app').linkAutoOffHours,
    busy: () => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused()),
    alarm,
    journal: (e) => {
      ctx.activity.add('settings', `link.${e.kind}`, { text: e.text, path: e.path ?? null });
      if (e.kind !== 'trusted') log.info(`link guard: ${e.text}${e.path ? ` (${e.path})` : ''}`);
    },
    closeLink: options.closeLink,
    now: () => new Date(),
  });

  const problems = launchProblems({
    argv: process.argv,
    flagOn: options.flagOn,
    portSwitch,
    inspectorUrl: inspectorUrl(),
    runAsNode: Boolean(process.env['ELECTRON_RUN_AS_NODE']),
  });
  for (const p of problems) {
    guard.record('launch', p);
    alarm('Необычный запуск REVERSE', p);
  }
  guard.start();
  return guard;
}
