import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * A deeper SEO / AI-readiness look at one site through claude-seo (20.11.2026, github.com/AgriciDaniel/claude-seo,
 * MIT), the Claude Code skill installed for Llivel in ~/.claude/skills/seo with its own Python. REVERSE runs only its
 * deterministic scripts, no model: page_checks.py (47 on-page checks: title, H1, canonical, links, images, JSON-LD…) and
 * agentic_check.py (what AI agents meet: text without JavaScript, robots.txt groups for AI crawlers, llms.txt…).
 * About ten seconds a site; nothing leaves the computer except the two page requests the scripts make.
 */
export interface SeoFinding {
  id: string;
  /** page checks: Critical / High / Medium / Low; agent checks: P0 … P3 */
  severity: string;
  text: string;
  fix?: string;
}

export interface SeoReport {
  url: string;
  at: string;
  title: string;
  /** words of visible body text the page check counted */
  words: number;
  h1: number;
  jsonld: number;
  /** on-page findings, worst first */
  page: SeoFinding[];
  /** failed agent-readiness checks, most important first */
  agent: SeoFinding[];
  checks: number;
  /** what could not be run (the other half may still be there) */
  error?: string;
}

/** Where claude-seo lives for this user (the installer's own place). */
export function seoRoot(): string {
  return join(homedir(), '.claude', 'skills', 'seo');
}

export function seoPython(root = seoRoot()): string | null {
  for (const p of [join(root, '.venv', 'Scripts', 'python.exe'), join(root, '.venv', 'bin', 'python')]) if (existsSync(p)) return p;
  return null;
}

export type JsonRunner = (python: string, script: string, args: string[], timeoutMs: number) => Promise<unknown>;

/** Runs one claude-seo script and reads the JSON it prints (some exit non-zero when they found problems: still JSON). */
export const runJson: JsonRunner = (python, script, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(python, [script, ...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (error, stdout) => {
      const text = String(stdout ?? '').trim();
      if (text.startsWith('{')) {
        try {
          return resolve(JSON.parse(text));
        } catch {
          // fall through to the error
        }
      }
      reject(error ?? new Error('claude-seo printed no JSON'));
    });
  });

const SEVERITY = ['Critical', 'High', 'Medium', 'Low'];
const PRIORITY = ['P0', 'P1', 'P2', 'P3'];

export function summarizePage(json: unknown): Pick<SeoReport, 'title' | 'words' | 'h1' | 'jsonld' | 'page' | 'checks'> {
  const j = (json ?? {}) as { facts?: Record<string, unknown>; findings?: { id?: string; severity?: string; message?: string }[]; summary?: { checks_run?: number } };
  const f = j.facts ?? {};
  const page = (j.findings ?? [])
    .filter((x) => x && typeof x.message === 'string')
    .map((x) => ({ id: String(x.id ?? ''), severity: String(x.severity ?? 'Low'), text: String(x.message).slice(0, 300) }))
    .sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity))
    .slice(0, 12);
  return {
    title: String(f['title'] ?? '').slice(0, 160),
    words: Number(f['word_count'] ?? 0) || 0,
    h1: Number(f['h1_count'] ?? 0) || 0,
    jsonld: Number(f['jsonld_blocks'] ?? 0) || 0,
    page,
    checks: Number(j.summary?.checks_run ?? 0) || 0,
  };
}

export function summarizeAgentic(json: unknown): SeoFinding[] {
  const j = (json ?? {}) as { checks?: { id?: string; title?: string; status?: string; priority?: string; fix?: string | null }[] };
  return (j.checks ?? [])
    .filter((c) => c && c.status === 'fail')
    .map((c) => ({ id: String(c.id ?? ''), severity: String(c.priority ?? 'P3'), text: String(c.title ?? '').slice(0, 200), ...(c.fix ? { fix: String(c.fix).slice(0, 300) } : {}) }))
    .sort((a, b) => PRIORITY.indexOf(a.severity) - PRIORITY.indexOf(b.severity))
    .slice(0, 10);
}

/** Runs both checks (in parallel). Throws only when claude-seo is not installed; a failing half is noted in `error`. */
export async function runSeoAudit(url: string, at: string, run: JsonRunner = runJson, root = seoRoot()): Promise<SeoReport> {
  const python = seoPython(root);
  if (!python) throw new Error('claude-seo не установлен: нужен ~/.claude/skills/seo с его окружением (.venv)');
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const scripts = join(root, 'scripts');
  const [page, agent] = await Promise.allSettled([run(python, join(scripts, 'page_checks.py'), ['--url', target, '--timeout', '25'], 60_000), run(python, join(scripts, 'agentic_check.py'), [target, '--json'], 60_000)]);
  const errors: string[] = [];
  const p = page.status === 'fulfilled' ? summarizePage(page.value) : (errors.push(`проверка страницы: ${String((page.reason as Error)?.message ?? page.reason).slice(0, 120)}`), summarizePage(null));
  const a = agent.status === 'fulfilled' ? summarizeAgentic(agent.value) : (errors.push(`проверка для ИИ: ${String((agent.reason as Error)?.message ?? agent.reason).slice(0, 120)}`), []);
  return { url: target, at, ...p, agent: a, ...(errors.length ? { error: errors.join('; ') } : {}) };
}
