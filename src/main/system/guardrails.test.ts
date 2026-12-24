import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { citableIds, extractCitations, finalizeAnswer, parseToolArguments, truncateToolResult, UNKNOWN_ANSWER } from './guardrails';
import { checkBaseUrl, OpenAICompatibleProvider } from './openai-compatible';
import { planFor } from './mock-provider';

describe('tool result budget', () => {
  it('keeps small results untouched', () => {
    expect(truncateToolResult({ a: 1 }, 100)).toEqual({ json: '{"a":1}', truncated: false });
  });

  it('halves arrays, keeps JSON valid and reports omitted items', () => {
    const leads = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, name: `Lead number ${i + 1}`, notes: 'x'.repeat(50) }));
    const { json, truncated } = truncateToolResult({ count: 200, leads }, 2000);
    expect(truncated).toBe(true);
    expect(json.length).toBeLessThanOrEqual(2000);
    const parsed = JSON.parse(json) as { leads: unknown[]; _omitted_items: number; count: number };
    expect(parsed.count).toBe(200);
    expect(parsed.leads.length + parsed._omitted_items).toBe(200);
  });

  it('a page keeps all of its text that fits, not its first 400 characters', () => {
    const text = 'Слово "в кавычках"\n'.repeat(600);
    const { json, truncated } = truncateToolResult({ source: 1, url: 'https://example.com', text, all_sources: ['[1] a', '[2] b'], more: false }, 5000);
    expect(truncated).toBe(true);
    expect(json.length).toBeLessThanOrEqual(5000);
    const out = JSON.parse(json) as { text: string; all_sources: string[]; _text_cut_at: number };
    expect(out.text.length).toBeGreaterThan(3500);
    expect(out._text_cut_at).toBe(out.text.length - 1);
    expect(text.startsWith(out.text.slice(0, -1))).toBe(true);
    expect(out.all_sources).toHaveLength(2);
  });

  it('a result that is one bare text is cut the same way', () => {
    const out = JSON.parse(truncateToolResult('x'.repeat(9000), 1000).json) as { text: string };
    expect(out.text.length).toBeGreaterThan(900);
  });

  it('falls back to a preview for huge scalars', () => {
    const { json } = truncateToolResult({ body: 'я'.repeat(10_000) }, 300);
    expect(json.length).toBeLessThanOrEqual(300);
    expect(() => JSON.parse(json)).not.toThrow();
  });
});

describe('tool arguments and answers', () => {
  const schema = z.object({ limit: z.number().int().max(50).default(10), status: z.enum(['new', 'sent']).optional() });

  it('validates model arguments with zod and explains failures', () => {
    expect(parseToolArguments(schema, '')).toEqual({ ok: true, args: { limit: 10 } });
    expect(parseToolArguments(schema, '{"status":"won"}')).toMatchObject({ ok: false, error: expect.stringContaining('status') });
    expect(parseToolArguments(schema, '{limit: 5')).toEqual({ ok: false, error: 'arguments are not valid JSON' });
  });

  it('strips emojis and flags citations of records no tool returned', () => {
    const { text, check } = finalizeAnswer('> готово 🚀\n> [lead:5] ok · [lead:99] выдумка · [task:2]', new Set(['lead:5', 'task:2']));
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(check).toEqual({ citations: ['lead:5', 'lead:99', 'task:2'], unverified: ['lead:99'], hadEmoji: true });
    expect(finalizeAnswer('   ', new Set()).text).toBe(UNKNOWN_ANSWER);
    expect(extractCitations('[note:1] [note:1] [foo:2]')).toEqual(['note:1']);
  });

  it('collects citable ids from common result shapes', () => {
    expect(citableIds({}, { count: 2, leads: [{ id: 3 }, { id: 4 }] })).toEqual([3, 4]);
    expect(citableIds({}, [{ id: 7 }, { nope: 1 }])).toEqual([7]);
    expect(citableIds({ cites: () => [1] }, { project: { id: 1 }, events: [{ id: 50 }] })).toEqual([1]);
  });
});

describe('providers', () => {
  it('allows plain http only for local servers', () => {
    expect(checkBaseUrl('https://openrouter.ai/api/v1')).toBeNull();
    expect(checkBaseUrl('http://127.0.0.1:4000/v1')).toBeNull();
    expect(checkBaseUrl('http://localhost:11434/v1')).toBeNull();
    expect(checkBaseUrl('http://gateway.example.com/v1')).toMatch(/https/);
  });

  it('speaks the OpenAI-compatible wire format with tools', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const provider = new OpenAICompatibleProvider({
      baseUrl: 'https://llm.example/v1/',
      model: 'some-model',
      apiKey: 'sk-test',
      temperature: 0.2,
      timeoutMs: 5000,
      fetch: async (url, init) => {
        calls.push({ url, ...(init ? { init } : {}) });
        return new Response(
          JSON.stringify({
            model: 'some-model',
            choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'find_leads', arguments: '{"limit":3}' } }] } }],
            usage: { prompt_tokens: 120, completion_tokens: 9 },
          }),
          { status: 200 },
        );
      },
    });
    const response = await provider.chat({
      messages: [
        { role: 'system', content: 'persona' },
        { role: 'user', content: 'лиды?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c0', name: 'outreach_status', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'c0', name: 'outreach_status', content: '{"queued":1}' },
      ],
      tools: [{ name: 'find_leads', description: 'd', parameters: { type: 'object' } }],
    });
    expect(response.message.toolCalls).toEqual([{ id: 'c1', name: 'find_leads', arguments: '{"limit":3}' }]);
    expect(response.usage).toEqual({ promptTokens: 120, completionTokens: 9 });
    expect(calls[0]?.url).toBe('https://llm.example/v1/chat/completions');
    expect((calls[0]?.init?.headers as Record<string, string> | undefined)?.['authorization']).toBe('Bearer sk-test');
    const body = JSON.parse(String(calls[0]?.init?.body)) as { tools: unknown[]; tool_choice: string; messages: Record<string, unknown>[] };
    expect(body.tool_choice).toBe('auto');
    expect(body.messages[2]).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'c0', type: 'function' }] });
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c0', content: '{"queued":1}' });
  });

  it('mock provider maps intents to tools deterministically', () => {
    expect(planFor('Кому сегодня нужно отправить follow-up?', '2026-10-15')).toEqual([{ name: 'find_leads', args: { due_today: true, limit: 50 } }]);
    expect(planFor('Отправь в Discord: > сигнал 43', '2026-10-15')[0]).toMatchObject({ name: 'propose_action', args: { kind: 'discord.post', payload: { content: '> сигнал 43' } } });
    expect(planFor('Какой был мой доход в 2019 году?', '2026-10-15')).toEqual([]);
  });
});
