import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DeskError } from '@shared/ipc';
import defaultPersona from '../../../resources/persona.default.md?raw';

export const RULES_HEADING = '## Rules from the error log / Правила из журнала ошибок';
export const MAX_PERSONA_CHARS = 50_000;
export const DEFAULT_PERSONA: string = defaultPersona;

/** persona.md in the data folder, seeded from resources/persona.default.md on first use. */
export class PersonaStore {
  constructor(private readonly file: string) {}

  read(): { text: string; isDefault: boolean } {
    if (!existsSync(this.file)) writeFileSync(this.file, DEFAULT_PERSONA, 'utf8');
    const text = readFileSync(this.file, 'utf8');
    return { text, isDefault: text === DEFAULT_PERSONA };
  }

  save(text: string): void {
    if (text.length > MAX_PERSONA_CHARS) throw new DeskError('VALIDATION', `persona is longer than ${MAX_PERSONA_CHARS} characters`);
    if (!text.trim()) throw new DeskError('VALIDATION', 'persona cannot be empty');
    writeFileSync(this.file, text.replace(/\r\n?/g, '\n'), 'utf8');
  }

  reset(): void {
    writeFileSync(this.file, DEFAULT_PERSONA, 'utf8');
  }

  /** Appends `- [E<ref>] rule` to the rules section (created if missing). */
  appendRule(rule: string, ref: number): void {
    let text = this.read().text;
    if (!text.includes(RULES_HEADING)) text = `${text.trimEnd()}\n\n${RULES_HEADING}\n`;
    text = `${text.trimEnd()}\n- [E${ref}] ${rule.replace(/\s+/g, ' ').trim()}\n`;
    this.save(text);
  }
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function buildSystemPrompt(persona: string, context: { today: string; weekday: number; time: string; tools: string[]; summary: string | null; focus?: string | null }): string {
  const lines = [
    persona.trim(),
    '',
    '## Runtime context',
    `- today: ${context.today} (${WEEKDAYS[context.weekday] ?? ''}), local time ${context.time}`,
    `- tools: ${context.tools.join(', ')}`,
  ];
  if (context.focus) lines.push(`- the user is looking at: ${context.focus}`);
  if (context.summary) lines.push('- summary of earlier messages in this conversation:', context.summary);
  return lines.join('\n');
}
