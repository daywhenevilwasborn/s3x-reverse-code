import { describe, expect, it } from 'vitest';
import { isCli, renderPrompt, unknownSafeMode } from './claude-cli';

describe('Claude subscription engine (claude -p)', () => {
  it('is recognised by its address', () => {
    expect(isCli('claude-cli://local')).toBe(true);
    expect(isCli('https://api.anthropic.com/v1')).toBe(false);
  });
  it('tells an older CLI from a real failure', () => {
    expect(unknownSafeMode("claude-cli (1): error: unknown option '--safe-mode'")).toBe(true);
    expect(unknownSafeMode('HTTP 429: usage limit reached')).toBe(false);
  });
  it('turns the conversation into one prompt: system apart, tools described, earlier calls and results kept', () => {
    const { system, prompt } = renderPrompt(
      [
        { role: 'system', content: 'Ты Исследователь.' },
        { role: 'user', content: 'Цены лендингов' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'web_search', arguments: '{"query":"cena landing"}' }] },
        { role: 'tool', toolCallId: 'a', name: 'web_search', content: '{"results":[]}' },
      ],
      [{ name: 'web_search', description: 'Search', parameters: { type: 'object' } }],
    );
    expect(system).toBe('Ты Исследователь.');
    expect(prompt).toContain('- web_search: Search');
    expect(prompt).toContain('<tool_call>{"name": "web_search", "arguments": {"query":"cena landing"}}</tool_call>');
    expect(prompt).toContain('### TOOL RESULT (web_search)');
    expect(prompt.trim().endsWith('### ASSISTANT')).toBe(true);
  });
});
