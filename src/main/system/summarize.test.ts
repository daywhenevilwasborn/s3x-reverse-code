import { describe, expect, it } from 'vitest';
import type { ChatProvider, ChatResponse } from './provider';
import { looksLikeRefusal, modelSummarizer } from './summarize';

const fake = (reply: Partial<ChatResponse['message']> & { finishReason?: string }, id = 'openai-compatible'): ChatProvider => ({
  id,
  name: 'fake',
  model: null,
  chat: async () => ({ message: { content: reply.content ?? '', toolCalls: [] }, ...(reply.finishReason ? { finishReason: reply.finishReason } : {}) }),
});
const older = [
  { role: 'user' as const, content: 'сделай сайт для барбера' },
  { role: 'assistant' as const, content: 'Начала, см. demos/shear' },
];

describe('model summarizer', () => {
  it('keeps a good model summary', async () => {
    expect(await modelSummarizer(fake({ content: 'Он просил сайт барбера; сделано demos/shear.' })).summarize(older, null)).toContain('demos/shear');
  });

  it('falls back to the free digest when the answer is cut, empty, a refusal or an error', async () => {
    for (const bad of [fake({ content: 'Он просил сай', finishReason: 'length' }), fake({ content: '' }), fake({ content: 'Извини, я не могу это сделать.' })]) {
      expect(await modelSummarizer(bad).summarize(older, null)).toContain('questions asked');
    }
    const broken: ChatProvider = { id: 'x', name: 'x', model: null, chat: async () => Promise.reject(new Error('HTTP 500')) };
    expect(await modelSummarizer(broken).summarize(older, null)).toContain('questions asked');
  });

  it('is free and unbatched for the offline mock', () => {
    expect(modelSummarizer(fake({}, 'mock')).costly).toBe(false);
    expect(modelSummarizer(fake({})).costly).toBe(true);
  });

  it('tells an apology from a summary', () => {
    expect(looksLikeRefusal("I'm sorry, but I can't provide that.")).toBe(true);
    expect(looksLikeRefusal('Он просил сайт. Решили: тёмная тема.')).toBe(false);
    // these three openings were never seen until 11.12 (their word boundaries had become backspace characters)
    expect(looksLikeRefusal('As an AI, I do not keep notes of conversations.')).toBe(true);
    expect(looksLikeRefusal('Unfortunately, I cannot summarize this.')).toBe(true);
    expect(looksLikeRefusal("I can't help with that request.")).toBe(true);
    expect(looksLikeRefusal('Iris asked for a dark site; decided: chrome buttons.')).toBe(false);
  });
});
