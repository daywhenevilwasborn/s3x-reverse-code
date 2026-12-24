import { describe, expect, it } from 'vitest';
import { cliModel, EFFORT, isCli, renderPrompt, unknownEffort, unknownSafeMode } from './claude-cli';

describe('Claude subscription engine (claude -p)', () => {
  it('is recognised by its address', () => {
    expect(isCli('claude-cli://local')).toBe(true);
    expect(isCli('https://api.anthropic.com/v1')).toBe(false);
  });
  it('lets only a model name into the command line, never a second command', () => {
    for (const name of ['sonnet', 'claude-opus-5-6', 'claude-sonnet-5-6[1m]', 'us.anthropic.claude-haiku-5-5-v1:0']) expect(cliModel(name)).toBe(name);
    expect(cliModel('  ')).toBe('sonnet');
    for (const name of ['sonnet & calc', 'sonnet|more', 'a" b', '--dangerously-skip-permissions', '%PATH%', 'x\ny', 'x>out']) expect(() => cliModel(name), name).toThrow(/not a model name/);
  });
  it('tells an older CLI from a real failure', () => {
    expect(unknownSafeMode("claude-cli (1): error: unknown option '--safe-mode'")).toBe(true);
    expect(unknownSafeMode('HTTP 429: usage limit reached')).toBe(false);
    // the effort is set, not left to the CLI's default (quest #56); an older CLI without the flag is asked without it
    expect(EFFORT).toBe('medium');
    expect(unknownEffort("claude-cli (1): error: unknown option '--effort'")).toBe(true);
    expect(unknownEffort("claude-cli (1): error: unknown option '--safe-mode'")).toBe(false);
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
