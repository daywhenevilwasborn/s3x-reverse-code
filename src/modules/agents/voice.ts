import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeskError } from '@shared/ipc';
import type { SecretKey } from '@shared/secrets';
import { truncate } from '@shared/text';
import type { AppContext } from '@main/core/context';
import ttsServerScript from '../../../resources/tts_server.py?raw';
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

/** Names and words Whisper tends to mishear: it is told to expect them. */
const VOCAB = 'Lelouch, Лелуш, Лливель, Llivel, S.3.X., S3X, REVERSE, Ossorio, Qennora, Tenellia, офис агентов, лиды, оферта, Wrocław, MIRRA, OKWIAT.';

const FFMPEG_DIRS = ['D:\\ffmpeg-8.0.1-essentials_build\\bin'];
const PYTHONS = ['python', 'D:\\Python310\\python.exe'];


export const VOICE_DIR = process.env['S3X_VOICE_DIR'] ?? 'D:\\Claude-work\\voice';
const MODEL_FILE = 'v4_ru.pt';
export const SPEAKERS = ['svetlana', 'xenia', 'kseniya', 'baya'] as const;
export type Speaker = (typeof SPEAKERS)[number];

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

let shared: SileroServer | null = null;
export const sharedVoice = (log: Pick<AppContext['log'], 'warn' | 'info'>): SileroServer => (shared ??= new SileroServer(log));
export const stopSharedVoice = (): void => shared?.stop();

export class VoiceService {
  constructor(
    private readonly ctx: Pick<AppContext, 'http' | 'secrets' | 'log' | 'clock'>,
    private readonly svc: AgentsService,
    private readonly exec: Exec = realExec,
    private readonly neural: NeuralVoice | null = null,
    private readonly voiceName = 'Microsoft Irina Desktop',
  ) {}

  speaker(): Speaker {
    const s = this.svc.meta('voice_speaker');
    return (SPEAKERS as readonly string[]).includes(s ?? '') ? (s as Speaker) : 'svetlana';
  }

  setSpeaker(s: Speaker): void {
    this.svc.setMeta('voice_speaker', s);
  }

  warm(): void {
    this.neural?.warm();
  }

  /** The Groq engine of the office, when it has a key (it carries Whisper too). */
  private groq(): { baseUrl: string; key: string } | null {
    for (const e of this.svc.engineRows()) {
      if (e.enabled !== 1 || !/api\.groq\.com/.test(e.base_url)) continue;
      const key = (this.ctx.secrets.get(`agents.key.${e.slot}` as SecretKey) ?? '').split(/[,;]/)[0]?.trim() ?? '';
      if (key) return { baseUrl: e.base_url.replace(/\/+$/, ''), key };
    }
    return null;
  }

  info(): { tts: { voice: string; engine: string }; stt: { engine: 'groq' | 'local'; note: string }; speakers: string[]; speaker: string } {
    const g = this.groq();
    const neural = this.neural?.ready() === true;
    return {
      speakers: [...SPEAKERS],
      speaker: this.speaker(),
      tts: neural ? (this.speaker() === 'svetlana' ? { voice: 'Microsoft · Svetlana', engine: 'нейроголос Microsoft Edge: текст уходит в облако Microsoft; без сети говорит Silero' } : { voice: `Silero · ${this.speaker()}`, engine: 'нейросеть Silero v4 на этом ПК (без сети)' }) : { voice: this.voiceName, engine: this.neural ? 'Windows SAPI (нейросеть ещё грузится или недоступна)' : 'Windows SAPI (локально, без сети)' },
      stt: g ? { engine: 'groq', note: 'Whisper через Groq: звук уходит в облако Groq' } : { engine: 'local', note: 'Whisper на этом ПК (медленнее, звук никуда не уходит)' },
    };
  }

  /** Text → WAV (base64). */
  async speak(text: string): Promise<{ wav: string; ms: number }> {
    const clean = speakable(text);
    if (!clean) throw new DeskError('VALIDATION', 'нечего озвучивать');
    const started = Date.now();
    const wav = this.neural ? await this.neural.synth(clean, this.speaker()) : null;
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
    const g = this.groq();
    if (g) {
      try {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(bytes)], { type: mime || 'audio/webm' }), `speech.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        form.append('language', 'ru');
        form.append('prompt', VOCAB);
        form.append('response_format', 'json');
        form.append('temperature', '0');
        const res = await this.ctx.http(`${g.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${g.key}` }, body: form, signal: AbortSignal.timeout(40_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${truncate(await res.text(), 200)}`);
        const body = (await res.json()) as { text?: string };
        return { text: (body.text ?? '').trim(), engine: 'groq', ms: Date.now() - started };
      } catch (error) {
        this.ctx.log.warn('voice: Groq Whisper failed, using the local one', error);
      }
    }
    return { text: await this.localWhisper(bytes, ext), engine: 'local', ms: Date.now() - started };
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
          return existsSync(txt) ? readFileSync(txt, 'utf8').trim() : '';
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
