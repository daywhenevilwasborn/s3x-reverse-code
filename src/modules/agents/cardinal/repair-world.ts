import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { REPO_DIR } from '../run/code-review';

/**
 * What the Repairer does outside REVERSE's own records (repair.ts): git, the Eye run without a window, the checks, the
 * install. One interface, so the tests drive the whole ladder with a fake.
 */
export interface RepairWorld {
  /** a worktree of the newest origin/main on branch repair/<id>; its base commit */
  prepare(id: number): Promise<{ dir: string; branch: string; base: string }>;
  /** the Eye works in dir; its whole answer */
  fix(dir: string, prompt: string): Promise<string>;
  /** what changed in dir against base (uncommitted included) */
  changes(dir: string, base: string): Promise<{ files: string[]; lines: number; diff: string }>;
  /** typecheck, lint, all tests on both engines */
  check(dir: string): Promise<{ ok: boolean; report: string }>;
  commit(dir: string, message: string): Promise<string>;
  /** the second look: a run without tools, the diff in the prompt; its whole answer */
  review(prompt: string): Promise<string>;
  /** the main copy: on main, nothing uncommitted (the untracked caches aside), its head after pulling origin */
  main(): Promise<{ ready: boolean; head: string; why: string }>;
  /** the repair branch onto main's head; false on a conflict */
  rebase(dir: string, onto: string): Promise<boolean>;
  /** main fast-forwarded to sha and pushed */
  merge(branch: string): Promise<string>;
  /** a commit taken back on main and pushed; the revert's sha */
  revert(sha: string): Promise<string>;
  /** install.mjs started apart from REVERSE: it waits for the agents' task, copies the database, closes and starts it */
  install(): void;
  cleanup(dir: string, branch: string): Promise<void>;
  /** a line for the terminal (the shared handoff) */
  notify(line: string): void;
}

const WORK_ROOT = process.env['REVERSE_REPAIR_DIR'] ?? 'D:/s3x-repair';
/** the worktree of one repair */
export const repairDir = (id: number): string => `${WORK_ROOT}/${id}`;
const HANDOFF = process.env['REVERSE_HANDOFF'] ?? 'D:/notes/handoff.md';
/** the Eye's own Claude Code account (the same plan as the engine «Claude · Глаз») */
const EYE_CONFIG = process.env['REVERSE_EYE_CONFIG'] ?? 'D:/claude-eye';
const FIX_MS = 30 * 60_000;
const CHECK_MS = 15 * 60_000;

/** untracked Python caches of the scripts: not somebody's work */
const IGNORED_DIRT = /^\?\? scripts\/.*__pycache__\/$/;

function claudeBin(): string {
  const npm = process.env['APPDATA'] ? path.join(process.env['APPDATA'], 'npm', 'claude.cmd') : '';
  return npm && existsSync(npm) ? npm : 'claude';
}

const git = (dir: string, args: string[], timeout = 120_000): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { timeout, maxBuffer: 16_000_000, windowsHide: true }, (error, stdout, stderr) =>
      error ? reject(new Error(`git ${args[0]}: ${(stderr || error.message).trim().slice(0, 300)}`)) : resolve(stdout),
    ),
  );

/** a command in a shell; its exit code and the tail of its output */
function sh(cmd: string, cwd: string, timeout: number, env: NodeJS.ProcessEnv = {}, input?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, shell: true, windowsHide: true, env: { ...process.env, ...env } });
    let out = '';
    const keep = (d: Buffer) => {
      out = (out + d.toString('utf8')).slice(-200_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out });
    });
    if (input !== undefined) child.stdin.end(input, 'utf8');
    else child.stdin.end();
  });
}

/** the `result` of `claude -p --output-format json`, or the raw text */
function claudeResult(out: string): string {
  for (const line of out.trim().split('\n').reverse()) {
    try {
      const body = JSON.parse(line) as { result?: string };
      if (typeof body.result === 'string') return body.result;
    } catch {
      /* not the json line */
    }
  }
  return out;
}

/**
 * Everything the Eye changed, without the linked node_modules. An exclude in `git add` is refused where .gitignore covers
 * the link already (Windows: a junction is a folder); on Linux the link is a file, .gitignore's «node_modules/» misses it
 * and it is staged: so it is taken out of the index afterwards.
 */
async function stageAll(dir: string): Promise<void> {
  await git(dir, ['add', '-A']);
  await git(dir, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', 'node_modules']);
}

const FIX_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash(npm run typecheck*)', 'Bash(npx vitest run*)', 'Bash(npx oxlint*)', 'Bash(git diff*)', 'Bash(git status*)', 'Bash(git log*)'];

export function realWorld(repo: string = REPO_DIR): RepairWorld {
  return {
    async prepare(id) {
      await git(repo, ['fetch', '-q', 'origin']);
      const dir = repairDir(id);
      const branch = `repair/${id}`;
      mkdirSync(WORK_ROOT, { recursive: true });
      await git(repo, ['worktree', 'add', '-f', '-B', branch, dir, 'origin/main']);
      // the dependencies of the main copy, shared through a junction (no second install)
      symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
      const base = (await git(dir, ['rev-parse', 'HEAD'])).trim();
      return { dir, branch, base };
    },

    async fix(dir, prompt) {
      const args = ['-p', '--output-format', 'json', '--model', 'sonnet', '--no-session-persistence', '--strict-mcp-config', '--tools', '"Read,Edit,Write,Grep,Glob,Bash"', '--permission-mode', 'acceptEdits', '--allowedTools', `"${FIX_TOOLS.join(',')}"`];
      const r = await sh(`"${claudeBin()}" ${args.join(' ')}`, dir, FIX_MS, { CLAUDE_CONFIG_DIR: EYE_CONFIG }, prompt);
      if (r.code !== 0 && !r.out.includes('"result"')) throw new Error(`Глаз без окна не ответил (${r.code}): ${r.out.slice(-300)}`);
      return claudeResult(r.out);
    },

    async changes(dir, base) {
      await stageAll(dir);
      const files = (await git(dir, ['diff', '--cached', '--name-only', base])).split('\n').map((f) => f.trim()).filter(Boolean);
      const stat = await git(dir, ['diff', '--cached', '--numstat', base]);
      const lines = stat.split('\n').reduce((n, l) => n + l.split('\t').slice(0, 2).reduce((a, x) => a + (Number(x) || 0), 0), 0);
      const diff = await git(dir, ['diff', '--cached', '-U3', base]);
      return { files, lines, diff };
    },

    async check(dir) {
      const steps: [string, string, NodeJS.ProcessEnv][] = [
        ['типы', 'npm run -s typecheck', {}],
        ['линтер', 'npx oxlint src', {}],
        ['тесты', 'npx vitest run', {}],
        ['тесты libsql', 'npx vitest run', { DESK_DB_DRIVER: 'libsql' }],
      ];
      const report: string[] = [];
      for (const [name, cmd, env] of steps) {
        const r = await sh(cmd, dir, CHECK_MS, env);
        const tests = /Tests\s+(\d+ passed[^\n]*)/.exec(r.out)?.[1];
        report.push(`${name}: ${r.code === 0 ? 'ок' : 'КРАСНОЕ'}${tests ? ` (${tests.trim()})` : ''}`);
        if (r.code !== 0) return { ok: false, report: `${report.join('; ')}\n${r.out.slice(-1500)}` };
      }
      return { ok: true, report: report.join('; ') };
    },

    async commit(dir, message) {
      await stageAll(dir);
      await git(dir, ['commit', '-q', '-m', message]);
      return (await git(dir, ['rev-parse', 'HEAD'])).trim();
    },

    async review(prompt) {
      const args = ['-p', '--output-format', 'json', '--model', 'sonnet', '--no-session-persistence', '--tools', '""', '--strict-mcp-config'];
      const r = await sh(`"${claudeBin()}" ${args.join(' ')}`, WORK_ROOT, CHECK_MS, { CLAUDE_CONFIG_DIR: EYE_CONFIG }, prompt);
      if (r.code !== 0 && !r.out.includes('"result"')) throw new Error(`второй взгляд не ответил (${r.code}): ${r.out.slice(-300)}`);
      return claudeResult(r.out);
    },

    async main() {
      const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      if (branch !== 'main') return { ready: false, head: '', why: `основная копия на ветке ${branch}` };
      const dirt = (await git(repo, ['status', '--porcelain'])).split('\n').filter((l) => l.trim() && !IGNORED_DIRT.test(l.trim()));
      if (dirt.length) return { ready: false, head: '', why: `в основной копии чужая работа (${dirt.length} файл.)` };
      await git(repo, ['pull', '-q', '--rebase', 'origin', 'main']);
      return { ready: true, head: (await git(repo, ['rev-parse', 'HEAD'])).trim(), why: '' };
    },

    async rebase(dir, onto) {
      try {
        await git(dir, ['rebase', '-q', onto]);
        return true;
      } catch {
        await git(dir, ['rebase', '--abort']).catch(() => '');
        return false;
      }
    },

    async merge(branch) {
      await git(repo, ['merge', '-q', '--ff-only', branch]);
      await git(repo, ['push', '-q', 'origin', 'main']);
      return (await git(repo, ['rev-parse', 'HEAD'])).trim();
    },

    async revert(sha) {
      await git(repo, ['revert', '--no-edit', sha]);
      await git(repo, ['push', '-q', 'origin', 'main']);
      return (await git(repo, ['rev-parse', 'HEAD'])).trim();
    },

    install() {
      mkdirSync(WORK_ROOT, { recursive: true });
      const log = openSync(path.join(WORK_ROOT, 'install.log'), 'a');
      spawn('npm run install:local', { cwd: repo, shell: true, detached: true, windowsHide: true, stdio: ['ignore', log, log] }).unref();
    },

    async cleanup(dir, branch) {
      // the junction first, by itself: removing the folder must never walk into the main copy's node_modules
      const link = path.join(dir, 'node_modules');
      try {
        unlinkSync(link);
      } catch {
        try {
          rmdirSync(link);
        } catch {
          /* no junction */
        }
      }
      await git(repo, ['worktree', 'remove', '--force', dir]).catch(() => '');
      await git(repo, ['worktree', 'prune']).catch(() => '');
      await git(repo, ['branch', '-D', branch]).catch(() => '');
    },

    notify(line) {
      try {
        if (existsSync(HANDOFF)) appendFileSync(HANDOFF, `\n- [Ремонтник] ${line}\n`, 'utf8');
      } catch {
        /* the note is a courtesy; the record is in REVERSE */
      }
    },
  };
}
