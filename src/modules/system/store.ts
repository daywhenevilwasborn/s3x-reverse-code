import { DeskError } from '@shared/ipc';
import { truncate } from '@shared/text';
import { nowIso, type Clock } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import type { AnswerMeta, ChatEntry, Conversation, ErrorLogEntry } from './contract';

interface MessageRow {
  id: number;
  conversation: string;
  role: 'user' | 'assistant';
  content: string;
  meta: string;
  created_at: string;
  wrong: number;
}

const parseMeta = (text: string): AnswerMeta | null => {
  try {
    const value = JSON.parse(text) as Partial<AnswerMeta>;
    return value && typeof value === 'object' && 'provider' in value ? (value as AnswerMeta) : null;
  } catch {
    return null;
  }
};

const toEntry = (r: MessageRow): ChatEntry => ({
  id: r.id,
  conversation: r.conversation,
  role: r.role,
  content: r.content,
  meta: r.role === 'assistant' ? parseMeta(r.meta) : null,
  wrong: r.wrong > 0,
  createdAt: r.created_at,
});

const SELECT = `SELECT m.*, (SELECT COUNT(*) FROM error_log e WHERE e.message_id = m.id) AS wrong FROM chat_messages m`;

/** Persistence for conversations, summaries and the error log. */
export class ChatStore {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  add(conversation: string, role: 'user' | 'assistant', content: string, meta: AnswerMeta | null = null): ChatEntry {
    const id = Number(
      this.db
        .prepare('INSERT INTO chat_messages (conversation, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(conversation, role, content, JSON.stringify(meta ?? {}), nowIso(this.clock)).lastInsertRowid,
    );
    return this.get(id);
  }

  get(id: number): ChatEntry {
    const row = this.db.prepare(`${SELECT} WHERE m.id = ?`).get(id) as MessageRow | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `message #${id} not found`);
    return toEntry(row);
  }

  history(conversation: string, limit = 500): ChatEntry[] {
    const rows = this.db.prepare(`${SELECT} WHERE m.conversation = ? ORDER BY m.id DESC LIMIT ?`).all(conversation, limit) as MessageRow[];
    return rows.reverse().map(toEntry);
  }

  conversations(): Conversation[] {
    const rows = this.db
      .prepare(
        `SELECT conversation AS id, COUNT(*) AS messages, MAX(created_at) AS updated_at,
                (SELECT content FROM chat_messages f WHERE f.conversation = m.conversation AND f.role = 'user' ORDER BY f.id LIMIT 1) AS title
         FROM chat_messages m GROUP BY conversation ORDER BY updated_at DESC LIMIT 100`,
      )
      .all() as { id: string; messages: number; updated_at: string; title: string | null }[];
    return rows.map((r) => ({ id: r.id, title: truncate((r.title ?? '').replace(/\s+/g, ' '), 80), messages: r.messages, updatedAt: r.updated_at }));
  }

  deleteConversation(conversation: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chat_messages WHERE conversation = ?').run(conversation);
      this.db.prepare('DELETE FROM chat_summaries WHERE conversation = ?').run(conversation);
    })();
  }

  summary(conversation: string): { summary: string; uptoId: number } | null {
    const row = this.db.prepare('SELECT summary, upto_id FROM chat_summaries WHERE conversation = ?').get(conversation) as
      | { summary: string; upto_id: number }
      | undefined;
    return row ? { summary: row.summary, uptoId: row.upto_id } : null;
  }

  saveSummary(conversation: string, summary: string, uptoId: number): void {
    this.db
      .prepare(
        `INSERT INTO chat_summaries (conversation, summary, upto_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation) DO UPDATE SET summary = excluded.summary, upto_id = excluded.upto_id, updated_at = excluded.updated_at`,
      )
      .run(conversation, summary, uptoId, nowIso(this.clock));
  }

  logError(messageId: number, comment: string, rule: string): ErrorLogEntry {
    const answer = this.get(messageId);
    if (answer.role !== 'assistant') throw new DeskError('VALIDATION', 'only answers of the system can be marked as wrong');
    const question =
      (this.db
        .prepare("SELECT content FROM chat_messages WHERE conversation = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1")
        .get(answer.conversation, messageId) as { content: string } | undefined)?.content ?? '';
    const id = Number(
      this.db
        .prepare('INSERT INTO error_log (message_id, question, answer, comment, rule, rule_applied, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .run(messageId, question, answer.content, comment, rule, nowIso(this.clock)).lastInsertRowid,
    );
    return this.errorEntry(id);
  }

  markRuleApplied(id: number): void {
    this.db.prepare('UPDATE error_log SET rule_applied = 1 WHERE id = ?').run(id);
  }

  errorEntry(id: number): ErrorLogEntry {
    const row = this.db.prepare('SELECT * FROM error_log WHERE id = ?').get(id) as
      | { id: number; message_id: number | null; question: string; answer: string; comment: string; rule: string; rule_applied: number; created_at: string }
      | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `error log entry #${id} not found`);
    return {
      id: row.id,
      messageId: row.message_id,
      question: row.question,
      answer: row.answer,
      comment: row.comment,
      rule: row.rule,
      ruleApplied: row.rule_applied === 1,
      createdAt: row.created_at,
    };
  }

  errorLog(): ErrorLogEntry[] {
    const ids = this.db.prepare('SELECT id FROM error_log ORDER BY id DESC LIMIT 500').all() as { id: number }[];
    return ids.map((r) => this.errorEntry(r.id));
  }

  removeErrorEntry(id: number): void {
    if (this.db.prepare('DELETE FROM error_log WHERE id = ?').run(id).changes === 0) throw new DeskError('NOT_FOUND', `error log entry #${id} not found`);
  }
}
