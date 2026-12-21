import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { notify } from '@renderer/store/ui';
import { agentsContract, type AgentTaskStatus } from '../contract';
import { tr, uiLocale } from '@renderer/i18n/language';

// Shared by the office screen and its parts: the typed client, labels, small text helpers, and `run` (an action with a toast).

export const agents = api(agentsContract);

export const STATUS_LABEL: Record<AgentTaskStatus, string> = {
  queued: 'в очереди',
  running: 'в работе',
  waiting: 'ждёт «да»',
  done: 'готово',
  failed: 'сбой',
};

export const SCOPE_LABEL = { brand: 'мир бренда', client: 'клиентские работы', shared: 'нейтрально' } as const;

export const isLocalUrl = (url: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(url);

/** the Claude Code subscription: signs in by its own account, no API key */
export const isCliUrl = (url: string): boolean => url.startsWith('claude-cli://');

export const keyFree = (url: string): boolean => isLocalUrl(url) || isCliUrl(url);

export const mark = (name: string): string => [...tr(name)][0]?.toUpperCase() ?? '·';

export const KIND_MARK: Record<string, string> = { start: '▶', step: '·', engine: '◆', tool: '⚙', say: '✎', wait: '⏳', handoff: '→', result: '✓', error: '!' };

export const clock = (iso: string): string => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const SOURCE_RE = /https?:\/\/[^\s"')]+|(?:demos|reverse|site)\/[\w./-]+|⚡Llivel\/[\w ./-]+\.md/g;

export const truncateText = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export const run = async (fn: () => Promise<unknown>, ok?: string) => {
  try {
    await fn();
    if (ok) notify(ok);
  } catch (e) {
    notify(errorText(e), 'warn');
  }
};
