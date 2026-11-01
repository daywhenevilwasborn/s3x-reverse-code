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
      heard = true;
      lastVoice = now;
    }
    if ((heard && now - lastVoice > 1300) || now - startedAt > 25_000 || (!heard && now - startedAt > 7_000)) {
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

export function stopSpeaking(): void {
  if (!current) return;
  current.audio.pause();
  void current.ctx.close();
  URL.revokeObjectURL(current.url);
  current = null;
  useLlivel.getState().setLevel(0);
  if (useLlivel.getState().mode === 'speaking') useLlivel.getState().setMode('idle');
}

/** Says the text with the Windows voice; the orb pulses with the loudness. Resolves when she has finished. */
export async function speak(text: string): Promise<void> {
  stopSpeaking();
  const store = useLlivel.getState();
  try {
    const { wav } = await agents.voiceSpeak({ text });
    const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: bytes[0] === 0x52 ? 'audio/wav' : 'audio/mpeg' }));
    const audio = new Audio(url);
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const src = ctx.createMediaElementSource(audio);
    src.connect(analyser);
    analyser.connect(ctx.destination);
    current = { audio, ctx, url };
    const data = new Uint8Array(analyser.fftSize);
    store.setMode('speaking');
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
  } catch (error) {
    store.setProblem(`озвучка: ${errorText(error)}`);
  } finally {
    stopSpeaking();
  }
}
