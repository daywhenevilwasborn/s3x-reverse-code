import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeskError } from '@shared/ipc';
import type { SecretKey } from '@shared/secrets';
import { truncate, onDomain } from '@shared/text';
import type { AppContext } from '@main/core/context';
import ttsServerScript from '../../../resources/tts_server.py?raw';
import sttServerScript from '../../../resources/stt_server.py?raw';
import type { AgentsService } from './service';

export type Exec = (file: string, args: string[], options: { timeout: number; env?: NodeJS.ProcessEnv; cwd?: string }) => Promise<{ stdout: string; stderr: string }>;

export const realExec: Exec = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...options, windowsHide: true, maxBuffer: 8_000_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${truncate(String(stderr), 400)}`));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });

/** Reads a text file (UTF-8) with the Windows voice and writes a WAV. The text never touches the command line. */
const TTS_SCRIPT = `param([string]$In, [string]$Out, [string]$Voice, [int]$Rate)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try { $s.SelectVoice($Voice) } catch { }
$s.Rate = $Rate
$s.SetOutputToWaveFile($Out)
$s.Speak([IO.File]::ReadAllText($In, [Text.Encoding]::UTF8))
$s.Dispose()
`;

/** What is worth saying aloud: no markdown, no record tags, no raw links. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[(?:lead|task|project|note|post|signal|template|action|client|office):\d+\]/g, '')
    .replace(/https?:\/\/\S+/g, 'ссылка')
    .replace(/[`*_#>|~]+/g, ' ')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

/**
 * Whisper was trained on subtitled video, so on silence, breath or the tail of its own voice it "hears" the credits:
 * «Субтитры создавал DimaTorzok», «Продолжение следует», «Спасибо за просмотр». Such a line is never a request.
 */
const PHANTOMS = [
  /субтитр/i,
  /dimatorzok/i,
  /редактор(?:\s+субтитров)?\s+[а-яё]\.?\s*[а-яё]/i,
  /корректор\s+[а-яё]/i,
  /продолжение следует/i,
  /спасибо за (?:просмотр|внимание)/i,
  /подписывайтесь на (?:канал|наш)/i,
  /ставьте лайк/i,
  /^\s*(?:угу|ага|м+|э+|а+|\.+|…)\s*[.!?…]*\s*$/i,
];

export function isPhantom(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return PHANTOMS.some((re) => re.test(t));
}

/** What Whisper returns segment by segment; a segment it doubts is speech at all is dropped. */
export interface SttSegment {
  text: string;
  no_speech_prob?: number;
  avg_logprob?: number;
}

export function keptSpeech(segments: SttSegment[]): string {
  return segments
    .filter((s) => !((s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -0.5))
    .map((s) => s.text.trim())
    .filter((s) => s && !isPhantom(s))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Names and words Whisper tends to mishear: it is told to expect them. */
const VOCAB = 'Lelouch, Лелуш, Лливель, Llivel, S.3.X., S3X, REVERSE, Ossorio, Qennora, Tenellia, офис агентов, лиды, оферта, Wrocław, MIRRA, OKWIAT.';

const FFMPEG_DIRS = ['D:\\ffmpeg-8.0.1-essentials_build\\bin'];
const PYTHONS = ['python', 'D:\\Python310\\python.exe'];


export const VOICE_DIR = process.env['S3X_VOICE_DIR'] ?? 'D:\\Claude-work\\voice';
const MODEL_FILE = 'v4_ru.pt';
export const SPEAKERS = ['svetlana', 'xenia', 'kseniya', 'baya', 'dmitry', 'aidar', 'eugene'] as const;
export type Speaker = (typeof SPEAKERS)[number];
/** Who is speaking: Llivel (a woman's voice) or the Eye (a man's voice); each keeps its own choice. */
export const VOICE_OWNERS = ['llivel', 'eye'] as const;
export type VoiceOwner = (typeof VOICE_OWNERS)[number];
const OWNER_SPEAKERS: Record<VoiceOwner, readonly Speaker[]> = { llivel: ['svetlana', 'xenia', 'kseniya', 'baya'], eye: ['dmitry', 'aidar', 'eugene'] };
/** Microsoft neural voices (cloud, with a local Silero voice of the same sex when there is no network) */
const EDGE_NAMES: Partial<Record<Speaker, string>> = { svetlana: 'Microsoft · Svetlana', dmitry: 'Microsoft · Dmitry' };

/** What talks to the local Russian voice. A fake one stands in for it in tests. */
export interface NeuralVoice {
  /** WAV bytes, or null when the neural voice is not available (the Windows voice takes over) */
  synth(text: string, speaker: string): Promise<Buffer | null>;
  ready(): boolean;
  /** begin loading in the background */
  warm(): void;
  stop(): void;
}

/** Silero v4 in a small local Python server (127.0.0.1, secret token, started on demand, stopped with the app). */
export class SileroServer implements NeuralVoice {
  private child: ChildProcess | null = null;
  private starting: Promise<{ port: number; token: string } | null> | null = null;
  private conn: { port: number; token: string } | null = null;

  constructor(private readonly log: Pick<AppContext['log'], 'warn' | 'info'>) {}

  ready(): boolean {
    return this.conn !== null;
  }

  warm(): void {
    void this.start();
  }

  private start(): Promise<{ port: number; token: string } | null> {
    if (this.conn) return Promise.resolve(this.conn);
    if (this.starting) return this.starting;
    const model = join(VOICE_DIR, MODEL_FILE);
    if (!existsSync(model)) {
      this.log.warn(`voice: ${model} not found, the Windows voice is used`);
      return Promise.resolve(null);
    }
    this.starting = new Promise((resolve) => {
      mkdirSync(VOICE_DIR, { recursive: true });
      const script = join(VOICE_DIR, 'tts_server.py');
      writeFileSync(script, ttsServerScript, 'utf8');
      const token = randomBytes(24).toString('hex');
      let done = false;
      const finish = (value: { port: number; token: string } | null): void => {
        if (done) return;
        done = true;
        this.starting = null;
        this.conn = value;
        resolve(value);
      };
      const launch = (python: string): void => {
        const child = spawn(python, ['-I', script], { env: { ...process.env, S3X_TTS_MODEL: model, S3X_TTS_TOKEN: token, PYTHONIOENCODING: 'utf-8' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        this.child = child;
        let out = '';
        child.stdout?.on('data', (d: Buffer) => {
          out += d.toString();
          const m = /READY (\d+)/.exec(out);
          if (m) finish({ port: Number(m[1]), token });
        });
        child.stderr?.on('data', () => undefined);
        child.on('error', () => {
          if (python !== PYTHONS[PYTHONS.length - 1]) launch(PYTHONS[PYTHONS.indexOf(python) + 1]!);
          else finish(null);
        });
        child.on('exit', () => {
          this.child = null;
          this.conn = null;
          finish(null);
        });
      };
      launch(PYTHONS[0]!);
      setTimeout(() => finish(null), 90_000);
    });
    return this.starting;
  }

  async synth(text: string, speaker: string): Promise<Buffer | null> {
    const c = await this.start();
    if (!c) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${c.port}/tts`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': c.token }, body: JSON.stringify({ text, speaker }), signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${truncate(await res.text(), 160)}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      this.log.warn('voice: the neural voice failed, the Windows voice is used', error);
      return null;
    }
  }

  stop(): void {
    this.child?.kill();
    this.child = null;
    this.conn = null;
    this.starting = null;
  }
}

/** Where the GPU voice lab lives: its own Python with CUDA torch and the gigaam package, and the model weights. */
export const VOICE_LAB = process.env['S3X_VOICE_LAB'] ?? 'D:\\AI\\voice-lab';
const LAB_PYTHON = join(VOICE_LAB, 'venv', 'Scripts', 'python.exe');
const STT_MODEL_DIR = join(VOICE_LAB, 'models', 'hf_e2e_rnnt');

/** What turns speech into text on this PC. A fake one stands in for it in tests. */
export interface LocalStt {
  /** the words, '' when nothing was said, null when the local recogniser is not there (Whisper takes over) */
  hear(audio: Buffer, ext: string): Promise<string | null>;
  warm(): void;
  stop(): void;
}

/** GigaAM-v3 (Russian, punctuation, no invented words on silence) in a small local server, GPU when there is one. */
export class GigaAmServer implements LocalStt {
  private child: ChildProcess | null = null;
  private starting: Promise<{ port: number; token: string } | null> | null = null;
  private conn: { port: number; token: string } | null = null;

  constructor(private readonly log: Pick<AppContext['log'], 'warn' | 'info'>) {}

  warm(): void {
    void this.start();
  }

  private start(): Promise<{ port: number; token: string } | null> {
    if (this.conn) return Promise.resolve(this.conn);
    if (this.starting) return this.starting;
    if (!existsSync(LAB_PYTHON) || !existsSync(join(STT_MODEL_DIR, 'pytorch_model.bin'))) return Promise.resolve(null);
    this.starting = new Promise((resolve) => {
      const script = join(VOICE_LAB, 'stt_server.py');
      writeFileSync(script, sttServerScript, 'utf8');
      const token = randomBytes(24).toString('hex');
      let done = false;
      const finish = (value: { port: number; token: string } | null): void => {
        if (done) return;
        done = true;
        this.starting = null;
        this.conn = value;
        resolve(value);
      };
      const env = { ...process.env, S3X_STT_MODEL_DIR: STT_MODEL_DIR, S3X_STT_TOKEN: token, PYTHONIOENCODING: 'utf-8', PATH: `${FFMPEG_DIRS.join(';')};${process.env['PATH'] ?? ''}` };
      const child = spawn(LAB_PYTHON, ['-I', script], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.child = child;
      let out = '';
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString();
        const m = /READY (\d+)/.exec(out);
        if (m) finish({ port: Number(m[1]), token });
      });
      child.stderr?.on('data', () => undefined);
      child.on('error', (error) => {
        this.log.warn('voice: GigaAM did not start, Whisper is used', error);
        finish(null);
      });
      child.on('exit', () => {
        this.child = null;
        this.conn = null;
        finish(null);
      });
      setTimeout(() => finish(null), 120_000);
    });
    return this.starting;
  }

  async hear(audio: Buffer, ext: string): Promise<string | null> {
    const c = await this.start();
    if (!c) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${c.port}/stt`, { method: 'POST', headers: { 'x-token': c.token, 'x-ext': ext }, body: new Uint8Array(audio), signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${truncate(await res.text(), 160)}`);
      const body = (await res.json()) as { text?: string };
      return (body.text ?? '').trim();
    } catch (error) {
      this.log.warn('voice: GigaAM failed, Whisper is used', error);
      return null;
    }
  }

  stop(): void {
    this.child?.kill();
    this.child = null;
    this.conn = null;
    this.starting = null;
  }
}

let sharedStt: GigaAmServer | null = null;
export const sharedListener = (log: Pick<AppContext['log'], 'warn' | 'info'>): GigaAmServer => (sharedStt ??= new GigaAmServer(log));

let shared: SileroServer | null = null;
export const sharedVoice = (log: Pick<AppContext['log'], 'warn' | 'info'>): SileroServer => (shared ??= new SileroServer(log));
export const stopSharedVoice = (): void => {
  shared?.stop();
  sharedStt?.stop();
};

export class VoiceService {
  constructor(
    private readonly ctx: Pick<AppContext, 'http' | 'secrets' | 'log' | 'clock'>,
    private readonly svc: AgentsService,
    private readonly exec: Exec = realExec,
    private readonly neural: NeuralVoice | null = null,
    private readonly voiceName = 'Microsoft Irina Desktop',
    private listener: LocalStt | null = null,
  ) {}

  /** The local speech recogniser (a child process), connected by the module's start(). */
  listenWith(listener: LocalStt): void {
    this.listener = listener;
  }

  speaker(who: VoiceOwner = 'llivel'): Speaker {
    const s = this.svc.meta(who === 'eye' ? 'voice_speaker_eye' : 'voice_speaker');
    const own = OWNER_SPEAKERS[who];
    return own.includes(s as Speaker) ? (s as Speaker) : own[0]!;
  }

  setSpeaker(s: Speaker, who: VoiceOwner = 'llivel'): void {
    if (!OWNER_SPEAKERS[who].includes(s)) throw new DeskError('VALIDATION', 'этот голос не для него');
    this.svc.setMeta(who === 'eye' ? 'voice_speaker_eye' : 'voice_speaker', s);
  }

  warm(): void {
    this.neural?.warm();
    this.listener?.warm();
  }

  /** The Groq engine of the office, when it has a key (it carries Whisper too). */
  private groq(): { baseUrl: string; key: string } | null {
    for (const e of this.svc.engineBook.engineRows()) {
      if (e.enabled !== 1 || !onDomain(e.base_url, 'api.groq.com')) continue;
      const key = (this.ctx.secrets.get(`agents.key.${e.slot}` as SecretKey) ?? '').split(/[,;]/)[0]?.trim() ?? '';
      if (key) return { baseUrl: e.base_url.replace(/\/+$/, ''), key };
    }
    return null;
  }

  info(who: VoiceOwner = 'llivel'): { tts: { voice: string; engine: string }; stt: { engine: 'groq' | 'local'; note: string }; speakers: string[]; speaker: string } {
    const g = this.groq();
    const neural = this.neural?.ready() === true;
    const sp = this.speaker(who);
    const edge = EDGE_NAMES[sp];
    return {
      speakers: [...OWNER_SPEAKERS[who]],
      speaker: sp,
      tts: neural ? (edge ? { voice: edge, engine: 'нейроголос Microsoft Edge: текст уходит в облако Microsoft; без сети говорит Silero' } : { voice: `Silero · ${sp}`, engine: 'нейросеть Silero v4 на этом ПК (без сети)' }) : { voice: this.voiceName, engine: this.neural ? 'Windows SAPI (нейросеть ещё грузится или недоступна)' : 'Windows SAPI (локально, без сети)' },
      stt: this.listener && existsSync(join(STT_MODEL_DIR, 'pytorch_model.bin')) ? { engine: 'local', note: 'GigaAM-v3 на этом ПК (видеокарта): звук никуда не уходит; запасной путь — Whisper' } : g ? { engine: 'groq', note: 'Whisper через Groq: звук уходит в облако Groq' } : { engine: 'local', note: 'Whisper на этом ПК (медленнее, звук никуда не уходит)' },
    };
  }

  /** Text → WAV (base64). */
  async speak(text: string, who: VoiceOwner = 'llivel'): Promise<{ wav: string; ms: number }> {
    const clean = speakable(text);
    if (!clean) throw new DeskError('VALIDATION', 'нечего озвучивать');
    const started = Date.now();
    const wav = this.neural ? await this.neural.synth(clean, this.speaker(who)) : null;
    if (wav) return { wav: wav.toString('base64'), ms: Date.now() - started };
    const dir = mkdtempSync(join(tmpdir(), 's3x-tts-'));
    try {
      const script = join(dir, 'tts.ps1');
      const input = join(dir, 'in.txt');
      const out = join(dir, 'out.wav');
      writeFileSync(script, `\uFEFF${TTS_SCRIPT}`, 'utf8');
      writeFileSync(input, clean, 'utf8');
      await this.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-In', input, '-Out', out, '-Voice', this.voiceName, '-Rate', '0'], { timeout: 60_000 });
      if (!existsSync(out)) throw new DeskError('UNAVAILABLE', 'голос Windows не создал звук');
      return { wav: readFileSync(out).toString('base64'), ms: Date.now() - started };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Speech (webm/wav, base64) → text. Groq Whisper when the office has a Groq key, else Whisper on this PC. */
  async hear(audioBase64: string, mime: string): Promise<{ text: string; engine: string; ms: number }> {
    const started = Date.now();
    const bytes = Buffer.from(audioBase64, 'base64');
    if (bytes.length < 800) throw new DeskError('VALIDATION', 'запись слишком короткая');
    const ext = /wav/.test(mime) ? 'wav' : /ogg/.test(mime) ? 'ogg' : /mp4|m4a/.test(mime) ? 'm4a' : 'webm';
    if (this.listener) {
      const local = await this.listener.hear(bytes, ext);
      if (local !== null) return { text: isPhantom(local) ? '' : local, engine: 'gigaam', ms: Date.now() - started };
    }
    const g = this.groq();
    if (g) {
      try {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(bytes)], { type: mime || 'audio/webm' }), `speech.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', 'ru');
        form.append('prompt', VOCAB);
        form.append('response_format', 'verbose_json');
        form.append('temperature', '0');
        const res = await this.ctx.http(`${g.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${g.key}` }, body: form, signal: AbortSignal.timeout(40_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${truncate(await res.text(), 200)}`);
        const body = (await res.json()) as { text?: string; segments?: SttSegment[] };
        const text = body.segments?.length ? keptSpeech(body.segments) : isPhantom(body.text ?? '') ? '' : (body.text ?? '').trim();
        return { text, engine: 'groq', ms: Date.now() - started };
      } catch (error) {
        this.ctx.log.warn('voice: Groq Whisper failed, using the local one', error);
      }
    }
    return { text: await this.localWhisper(bytes, ext), engine: 'local', ms: Date.now() - started };
  }

  /**
   * Speech in any language (Russian, Polish, English…) → text and its language, for the hint and translate modes.
   * Whisper through Groq detects the language (the sound goes to Groq's cloud); without a Groq key the local GigaAM
   * hears Russian only.
   */
  async hearAny(audioBase64: string, mime: string): Promise<{ text: string; lang: string; ms: number }> {
    const started = Date.now();
    const bytes = Buffer.from(audioBase64, 'base64');
    if (bytes.length < 800) throw new DeskError('VALIDATION', 'запись слишком короткая');
    const ext = /wav/.test(mime) ? 'wav' : /ogg/.test(mime) ? 'ogg' : 'webm';
    const g = this.groq();
    if (g) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime || 'audio/wav' }), `speech.${ext}`);
      form.append('model', 'whisper-large-v3-turbo');
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0');
      const res = await this.ctx.http(`${g.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${g.key}` }, body: form, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new DeskError('UNAVAILABLE', `распознавание: HTTP ${res.status}`);
      const body = (await res.json()) as { text?: string; language?: string; segments?: SttSegment[] };
      const text = body.segments?.length ? keptSpeech(body.segments) : isPhantom(body.text ?? '') ? '' : (body.text ?? '').trim();
      return { text, lang: langCode(body.language ?? ''), ms: Date.now() - started };
    }
    const local = this.listener ? await this.listener.hear(bytes, ext) : null;
    return { text: local && !isPhantom(local) ? local : '', lang: 'ru', ms: Date.now() - started };
  }

  /**
   * A card for what was heard, in a second or two (Groq's fast model): a hint answers a question in 2–4 short lines in
   * Russian; a translation gives the meaning in Russian and a short reply in the speaker's language. Plain text only.
   */
  async quickCard(text: string, lang: string, kind: 'hint' | 'translate'): Promise<{ ru: string; native: string; ms: number }> {
    const started = Date.now();
    const g = this.groq();
    if (!g) throw new DeskError('UNAVAILABLE', 'для подсказок нужен ключ Groq (Офис → Движки)');
    const foreign = lang !== 'ru';
    const langName: Record<string, string> = { pl: 'польском', en: 'английском', uk: 'украинском', de: 'немецком' };
    const system =
      kind === 'hint'
        ? `Ты подсказчик на экране: человек в живом разговоре, читать ему некогда. На услышанный вопрос ответь по-русски в 2–4 коротких строках: суть, без вступлений и воды, можно пример. Без markdown.${foreign ? ` Затем строка «---» и тот же ответ одной-двумя короткими фразами на ${langName[lang] ?? 'языке вопроса'}, чтобы его можно было сказать вслух.` : ''}`
        : `Ты переводчик на экране для живого разговора. Дай по-русски смысл услышанного одной короткой строкой. Затем строка «---» и короткий естественный ответ (одна-две фразы), который человек может сказать собеседнику на ${langName[lang] ?? 'языке собеседника'}. Без markdown, без пояснений.`;
    const res = await this.ctx.http(`${g.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${g.key}`, 'content-type': 'application/json' },
      // llama-3.3-70b was taken off Groq (404, found): gpt-oss-120b with short thinking answers in well under a second
      body: JSON.stringify({ model: 'openai/gpt-oss-120b', reasoning_effort: 'low', temperature: 0.2, max_tokens: 400, messages: [{ role: 'system', content: system }, { role: 'user', content: text.slice(0, 1500) }] }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new DeskError('UNAVAILABLE', `подсказка: HTTP ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const out = (body.choices?.[0]?.message?.content ?? '').trim();
    const [ru, native] = out.split(/\n?-{3,}\n?/);
    return { ru: (ru ?? '').trim(), native: (native ?? '').trim(), ms: Date.now() - started };
  }

  private async localWhisper(bytes: Buffer, ext: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 's3x-stt-'));
    try {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `speech.${ext}`);
      writeFileSync(file, bytes);
      const env = { ...process.env, PATH: `${FFMPEG_DIRS.join(';')};${process.env['PATH'] ?? ''}`, PYTHONIOENCODING: 'utf-8' };
      let last: unknown = null;
      for (const py of PYTHONS) {
        try {
          await this.exec(py, ['-I', '-m', 'whisper', file, '--model', 'base', '--language', 'ru', '--initial_prompt', VOCAB, '--fp16', 'False', '--output_format', 'txt', '--output_dir', dir], { timeout: 180_000, env });
          const txt = join(dir, 'speech.txt');
          const said = existsSync(txt) ? readFileSync(txt, 'utf8').trim() : '';
          return isPhantom(said) ? '' : said;
        } catch (error) {
          last = error;
        }
      }
      throw new DeskError('UNAVAILABLE', `не получилось распознать речь локально: ${last instanceof Error ? truncate(last.message, 200) : 'нет Python/Whisper'}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Whisper names the language in words («polish»); the cards want a short code. */
function langCode(name: string): string {
  const n = name.toLowerCase();
  const map: Record<string, string> = { russian: 'ru', polish: 'pl', english: 'en', ukrainian: 'uk', german: 'de' };
  return map[n] ?? (n.length === 2 ? n : 'ru');
}
