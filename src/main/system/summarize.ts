import { truncate } from '@shared/text';
import { extractCitations } from './guardrails';
import type { ChatMessage } from './provider';

/**
 * Conversation summarisation hook (token thrift): messages older than the history window are
 * replaced by a summary in the system prompt. The default implementation is a deterministic
 * extractive stub (no model call); swap it for a model-based summariser later.
 */
export interface Summarizer {
  summarize(older: readonly ChatMessage[], previous: string | null): Promise<string>;
}

export const extractiveSummarizer: Summarizer = {
  async summarize(older, previous) {
    const questions = older
      .filter((m) => m.role === 'user')
      .map((m) => truncate(m.content.replace(/\s+/g, ' ').trim(), 120))
      .slice(-8);
    const cited = [...new Set(older.filter((m) => m.role === 'assistant').flatMap((m) => extractCitations(m.content)))].slice(-20);
    const parts = [
      previous ? `earlier: ${truncate(previous, 400)}` : '',
      questions.length ? `questions asked: ${questions.join(' | ')}` : '',
      cited.length ? `records mentioned: ${cited.map((c) => `[${c}]`).join(' ')}` : '',
    ].filter(Boolean);
    return truncate(parts.join('\n'), 1200);
  },
};

export function splitHistory<T>(messages: readonly T[], keep: number): { older: T[]; recent: T[] } {
  const cut = Math.max(0, messages.length - keep);
  return { older: messages.slice(0, cut), recent: messages.slice(cut) };
}
