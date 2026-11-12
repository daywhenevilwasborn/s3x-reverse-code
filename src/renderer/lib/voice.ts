import { agentsContract } from '@modules/agents/contract';
import { api } from './api';
import { errorText } from './errors';
import { useLlivel } from '../store/llivel';

const agents = api(agentsContract);

const toBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

const rms = (buf: Uint8Array): number => {
  let sum = 0;
  for (const v of buf) {
    const x = (v - 128) / 128;
    sum += x * x;
  }
  return Math.sqrt(sum / buf.length);
};

export interface Listening {
  /** stop now and recognise what was said */
  finish: () => void;
  /** stop and throw the recording away */
  cancel: () => void;
}

/**
 * One utterance: starts the microphone, ends by itself after about a second of silence once speech was heard
 * (or after 25 s, or if nobody speaks in 7 s), sends the recording to Whisper and returns the text.
 */
export async function listenOnce(onText: (text: string) => void): Promise<Listening> {
  const store = useLlivel.getState();
  store.setProblem(null);
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    store.setProblem(`нет доступа к микрофону: ${errorText(error)}`);
    throw error;
  }
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType: mime });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
  let heard = false;
  // how long real voice was heard: one click or breath must not send a recording (Whisper invents text for it)
  let voicedMs = 0;
  let prevTick = performance.now();
  let lastVoice = performance.now();
  const startedAt = performance.now();
  let keepAnalysing = true;
  let thrown = false;
  const data = new Uint8Array(analyser.fftSize);

  const tick = () => {
    if (!keepAnalysing) return;
    analyser.getByteTimeDomainData(data);
    const level = rms(data);
    useLlivel.getState().setLevel(Math.min(1, level * 6));
    const now = performance.now();
    if (level > 0.03) {
      voicedMs += now - prevTick;
      if (voicedMs > 350) heard = true;
      lastVoice = now;
    }
    prevTick = now;
    // the end of a phrase: a short one ends after 0.9 s of quiet; once he has talked for a while a thinking pause is
    // longer, so up to 1.5 s is waited (a minute at most for one go)
    const endQuiet = voicedMs > 2500 ? 1500 : 900;
    if ((heard && now - lastVoice > endQuiet) || now - startedAt > 60_000 || (!heard && now - startedAt > 7_000)) {
      stop();
      return;
    }
    requestAnimationFrame(tick);
  };

  const cleanup = () => {
    keepAnalysing = false;
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    useLlivel.getState().setLevel(0);
  };

  const stop = () => {
    if (rec.state !== 'inactive') rec.stop();
  };

  rec.onstop = async () => {
    cleanup();
    if (thrown || !heard) {
      useLlivel.getState().setMode('idle');
      return;
    }
    useLlivel.getState().setMode('thinking');
    try {
      const blob = new Blob(chunks, { type: mime });
      const heardText = await agents.voiceHear({ audio: await toBase64(blob), mime: 'audio/webm' });
      if (heardText.text.trim()) onText(heardText.text.trim());
      else useLlivel.getState().setMode('idle');
    } catch (error) {
      useLlivel.getState().setProblem(`распознавание: ${errorText(error)}`);
      useLlivel.getState().setMode('idle');
    }
  };

  rec.start(250);
  useLlivel.getState().setMode('listening');
  requestAnimationFrame(tick);
  return {
    finish: stop,
    cancel: () => {
      thrown = true;
      stop();
    },
  };
}

let current: { audio: HTMLAudioElement; ctx: AudioContext; url: string } | null = null;
/** bumped by every stop: a sentence still being made for an older answer is thrown away */
let generation = 0;

export function stopSpeaking(): void {
  generation += 1;
  if (!current) return;
  current.audio.pause();
  void current.ctx.close();
  URL.revokeObjectURL(current.url);
  current = null;
  useLlivel.getState().setLevel(0);
  if (useLlivel.getState().mode === 'speaking') useLlivel.getState().setMode('idle');
}

/**
 * Sentences of up to ~220 characters. The first piece is kept short (cut at a comma when the first sentence is long)
 * so the voice starts almost at once; the rest is made while it plays.
 */
export function speechChunks(text: string): string[] {
  const sentences = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/).filter(Boolean);
  if (sentences[0] && sentences[0].length > 90) {
    const cut = sentences[0].search(/[,;:—–]\s/);
    if (cut > 15 && cut < 90) sentences.splice(0, 1, sentences[0].slice(0, cut + 1), sentences[0].slice(cut + 2));
  }
  const out: string[] = [];
  for (const s of sentences) {
    const last = out[out.length - 1];
    if (last && out.length > 1 && last.length + s.length < 220) out[out.length - 1] = `${last} ${s}`;
    else out.push(s);
  }
  return out;
}

async function playOne(wav: string, gen: number): Promise<void> {
  if (gen !== generation) return;
  const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x52 ? 'audio/wav' : 'audio/mpeg' }));
  const audio = new Audio(url);
  // faster speech without a higher voice: the browser keeps the pitch when the rate changes
  audio.preservesPitch = true;
  audio.playbackRate = useLlivel.getState().rate;
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const src = ctx.createMediaElementSource(audio);
  src.connect(analyser);
  analyser.connect(ctx.destination);
  current = { audio, ctx, url };
  const data = new Uint8Array(analyser.fftSize);
  useLlivel.getState().setMode('speaking');
  const loop = () => {
    if (current?.audio !== audio) return;
    analyser.getByteTimeDomainData(data);
    useLlivel.getState().setLevel(Math.min(1, rms(data) * 5));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await new Promise<void>((resolve) => {
    audio.onended = () => resolve();
    audio.onerror = () => resolve();
    void audio.play().catch(() => resolve());
  });
  if (current?.audio === audio) {
    void ctx.close();
    URL.revokeObjectURL(url);
    current = null;
  }
}

/**
 * Says the text in the voice of whoever is speaking (Лливель or the Eye), sentence by sentence: the next sentence is
 * being made while the current one plays, so the voice starts after the first sentence, not after the whole answer.
 * The orb pulses with the loudness. Resolves when everything was said or speaking was stopped.
 */
export async function speak(text: string): Promise<void> {
  stopSpeaking();
  const gen = generation;
  const store = useLlivel.getState();
  const who = store.who;
  const parts = speechChunks(text);
  if (parts.length === 0) return;
  const make = (t: string) => agents.voiceSpeak({ text: t, who }).then((r) => r.wav);
  try {
    // two pieces are always being made ahead, so there is no pause between sentences
    const made: Promise<string>[] = parts.slice(0, 3).map(make);
    for (let i = 0; i < parts.length; i++) {
      const wav = await made[i]!;
      if (gen !== generation) return;
      if (i + 3 < parts.length) made.push(make(parts[i + 3]!));
      await playOne(wav, gen);
    }
  } catch (error) {
    store.setProblem(`озвучка: ${errorText(error)}`);
  } finally {
    if (gen === generation) stopSpeaking();
  }
}

/** Short answers made once and kept, so «слышу» sounds the instant a request is taken (no synthesis wait). */
const ACKS: Record<'llivel' | 'eye', string[]> = { llivel: ['Слышу.', 'Да, сейчас.', 'Секунду.'], eye: ['Принял.', 'Смотрю.', 'Сейчас.'] };
const ackCache = new Map<string, Promise<string>>();

/** Makes the short answers of both voices ahead of time (called once when the app starts). */
export function prepareAcks(): void {
  for (const who of ['llivel', 'eye'] as const)
    for (const text of ACKS[who]) {
      const key = `${who}:${text}`;
      if (!ackCache.has(key)) {
        const p = agents.voiceSpeak({ text, who }).then((r) => r.wav);
        p.catch(() => ackCache.delete(key));
        ackCache.set(key, p);
      }
    }
}

/** Says a short «слышу» at once, from the kept sounds (nothing when they are not ready yet). */
export async function playAck(): Promise<void> {
  const who = useLlivel.getState().who;
  const list = ACKS[who];
  const text = list[Math.floor(Math.random() * list.length)]!;
  const wav = ackCache.get(`${who}:${text}`);
  if (!wav) return;
  stopSpeaking();
  const gen = generation;
  try {
    await playOne(await wav, gen);
  } catch {
    // a missing sound is no reason to hold the request
  } finally {
    if (gen === generation) stopSpeaking();
  }
}
