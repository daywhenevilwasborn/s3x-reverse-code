import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from './contract';
import { agentsService } from './main';
import { speakable, VoiceService, type Exec, type NeuralVoice } from './voice';

let app: TestApp;
afterEach(() => app?.close());

const silence = Buffer.alloc(2000, 1).toString('base64');

describe('voice', () => {
  it('reads aloud only what is worth saying', () => {
    expect(speakable('**Готово** [lead:12] смотри https://x.test/a и `код`')).toBe('Готово смотри ссылка и код');
    expect(speakable('```js\nsecret()\n```Итог')).toBe('Итог');
    expect(speakable('x'.repeat(2000)).length).toBe(900);
  });

  it('turns speech into text through Groq Whisper when the office has a Groq key, with the key staying inside', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 2, name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'm', priority: 20, enabled: true, apiKey: 'gsk-key-xyz-123' });
    let seen: { url: string; auth: string | null } | null = null;
    app.http.handler = (url, init) => {
      seen = { url, auth: new Headers(init?.headers).get('authorization') };
      return Response.json({ text: ' привет, Лливель ' });
    };
    const heard = await api.voiceHear({ audio: silence.padEnd(200, 'A'), mime: 'audio/webm' });
    expect(heard).toMatchObject({ text: 'привет, Лливель', engine: 'groq' });
    expect(seen!.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(seen!.auth).toBe('Bearer gsk-key-xyz-123');
    expect((await api.voiceInfo()).stt.engine).toBe('groq');
  });

  it('falls back to Whisper on this PC and speaks with the Windows voice (commands are faked here)', async () => {
    app = createTestApp({ modules: ['agents'] });
    const calls: string[] = [];
    const exec: Exec = async (file, args) => {
      calls.push(`${file} ${args.join(' ')}`);
      const d = args.indexOf('--output_dir');
      if (d >= 0) writeFileSync(join(args[d + 1]!, 'speech.txt'), 'проверка связи', 'utf8');
      const o = args.indexOf('-Out');
      if (o >= 0) writeFileSync(args[o + 1]!, Buffer.from('RIFFxxxxWAVE'));
      return { stdout: '', stderr: '' };
    };
    const voice = new VoiceService(app.ctx, agentsService(app.ctx), exec);
    expect(voice.info().stt.engine).toBe('local');
    const heard = await voice.hear(silence, 'audio/webm');
    expect(heard).toMatchObject({ text: 'проверка связи', engine: 'local' });
    const said = await voice.speak('Готово. Ждёт твоё «да».');
    expect(Buffer.from(said.wav, 'base64').toString()).toContain('WAVE');
    expect(calls.some((c) => c.includes('-m whisper') && c.includes('--language ru'))).toBe(true);
    expect(calls.some((c) => c.includes('powershell.exe') && c.includes('Microsoft Irina Desktop'))).toBe(true);
    await expect(voice.hear('AA', 'audio/webm')).rejects.toThrow();
  });

  it('speaks with the neural voice when it is ready and falls back to the Windows one when it is not', async () => {
    app = createTestApp({ modules: ['agents'] });
    const svc = agentsService(app.ctx);
    const asked: string[] = [];
    let ready = true;
    const neural: NeuralVoice = {
      synth: async (text, speaker) => {
        asked.push(`${speaker}:${text}`);
        return ready ? Buffer.from('RIFFnnnnWAVE') : null;
      },
      ready: () => ready,
      warm: () => undefined,
      stop: () => undefined,
    };
    const calls: string[] = [];
    const exec: Exec = async (file, args) => {
      calls.push(file);
      const o = args.indexOf('-Out');
      if (o >= 0) writeFileSync(args[o + 1]!, Buffer.from('RIFFwwwwWAVE'));
      return { stdout: '', stderr: '' };
    };
    const voice = new VoiceService(app.ctx, svc, exec, neural);
    expect(voice.info().tts.voice).toBe('Microsoft · Svetlana');
    voice.setSpeaker('baya');
    const said = await voice.speak('Привет.');
    expect(Buffer.from(said.wav, 'base64').toString()).toContain('nnnn');
    expect(asked[0]).toBe('baya:Привет.');
    expect(calls).toHaveLength(0);
    ready = false;
    const fallback = await voice.speak('Привет.');
    expect(Buffer.from(fallback.wav, 'base64').toString()).toContain('wwww');
    expect(calls).toEqual(['powershell.exe']);
  });
});
