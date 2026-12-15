import { useEffect } from 'react';
import { agentsContract } from '@modules/agents/contract';
import { api } from './api';
import { converse, isListening, toggleVoice } from './converse';
import { playAck, stopSpeaking } from './voice';
import { addressedPhrase, isQuestion } from './presence';
import { useLlivel } from '../store/llivel';

const agents = api(agentsContract);

/** Raw microphone samples → a 16 kHz mono 16-bit WAV (what the local recogniser reads best). */
function wav16k(chunks: Float32Array[], rate: number): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = rate / 16000;
  const n = Math.floor(total / ratio);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, s: string) => [...s].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  out.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, 16000, true);
  out.setUint32(28, 32000, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  str(36, 'data');
  out.setUint32(40, n * 2, true);
  const flat = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    flat.set(c, at);
    at += c.length;
  }
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, flat[Math.floor(i * ratio)] ?? 0));
    out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(out.buffer);
}

/** A hint or a translation for what was heard, as a card on the screen (no voice: he is in a conversation). */
async function card(kind: 'hint' | 'translate', heard: string, lang: string): Promise<void> {
  try {
    const r = await agents.quickCard({ text: heard, lang, kind });
    if (!r.ru && !r.native) return;
    useLlivel.getState().pushHint({ id: Date.now() + Math.random(), kind, heard, lang, ru: r.ru, native: r.native, at: Date.now() });
  } catch (error) {
    useLlivel.getState().setProblem(error instanceof Error ? error.message : String(error));
  }
}

const base64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * «ухо»: the microphone stays open and the last half second is always kept, so a phrase is cut out WITH its first
 * syllable (before, recording started after the voice did and «Лливель» came out as «ивель» and was missed). The
 * phrase is recognised on this PC (GigaAM); one that does not start with a name is thrown away at once. What the
 * ear last heard is kept in the store (the ear button shows it), so it is clear whether it works. Quiet while she
 * speaks or is already listening, so she never answers herself.
 */
export function useWake(enabled = true): void {
  const wake = useLlivel((s) => s.wake);
  const assist = useLlivel((s) => s.assist);
  // the hint and translate modes listen to the conversation too (switched on by the owner, off with «Работа»)
  const on = enabled && (wake || assist !== 'work');
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        useLlivel.getState().setProblem('ухо: нет доступа к микрофону');
        useLlivel.getState().setWake(false);
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      ctx = new AudioContext();
      const rate = ctx.sampleRate;
      const src = ctx.createMediaStreamSource(stream);
      // a ScriptProcessor is old but simple and enough for one mono stream; its blocks are ~85 ms at 48 kHz
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const blockMs = (4096 / rate) * 1000;
      const PREROLL = Math.ceil(500 / blockMs);
      const ring: Float32Array[] = [];
      let phrase: Float32Array[] | null = null;
      let voicedMs = 0;
      let quietMs = 0;
      let busy = false;
      let bargeMs = 0;

      const send = async (chunks: Float32Array[]) => {
        busy = true;
        try {
          const mode = useLlivel.getState().assist;
          const audio = base64(wav16k(chunks, rate));
          // the conversation may be in Polish or English: those modes hear any language (Groq), «work» Russian on this PC
          const heard = mode === 'work' ? { ...(await agents.voiceHear({ audio, mime: 'audio/wav' })), lang: 'ru' } : await agents.voiceHearAny({ audio, mime: 'audio/wav' });
          const text = heard.text.trim();
          if (text) useLlivel.getState().setEarHeard(text);
          const hit = text && useLlivel.getState().wake ? addressedPhrase(text) : null;
          if (!hit && text && !stopped) {
            const kind = mode === 'hint' && isQuestion(text) ? 'hint' : mode === 'translate' && heard.lang !== 'ru' ? 'translate' : null;
            if (kind) void card(kind, text, heard.lang);
          }
          if (!hit || stopped) return;
          if (hit.bare) {
            await playAck();
            if (!isListening()) await toggleVoice();
          } else void converse(hit.text); // not awaited: the ear must hear the next request while this one is worked on
        } catch {
          // a phrase that could not be recognised is simply not for us
        } finally {
          busy = false;
        }
      };

      node.onaudioprocess = (e) => {
        if (stopped) return;
        const s = useLlivel.getState();
        const block = new Float32Array(e.inputBuffer.getChannelData(0));
        // barging in, like with a person: he starts talking while she speaks → she stops and listens. The bar is
        // higher than for the name (her own voice comes back through the speakers, echo cancellation takes most of it)
        if (s.mode === 'speaking' && !isListening()) {
          let e2 = 0;
          for (let i = 0; i < block.length; i++) e2 += block[i]! * block[i]!;
          bargeMs = Math.sqrt(e2 / block.length) > 0.06 ? bargeMs + blockMs : 0;
          if (bargeMs > 320) {
            bargeMs = 0;
            stopSpeaking();
            void toggleVoice();
          }
          phrase = null;
          ring.length = 0;
          return;
        }
        bargeMs = 0;
        // she is thinking or already listening: hear nothing (no answering herself)
        if (busy || s.mode !== 'idle' || isListening()) {
          phrase = null;
          voicedMs = 0;
          ring.length = 0;
          return;
        }
        let sum = 0;
        for (let i = 0; i < block.length; i++) sum += block[i]! * block[i]!;
        const level = Math.sqrt(sum / block.length);
        const loud = level > 0.018;
        if (!phrase) {
          ring.push(block);
          if (ring.length > PREROLL) ring.shift();
          if (loud) {
            phrase = [...ring];
            voicedMs = blockMs;
            quietMs = 0;
          }
          return;
        }
        phrase.push(block);
        if (loud) {
          voicedMs += blockMs;
          quietMs = 0;
        } else quietMs += blockMs;
        const lenMs = phrase.length * blockMs;
        // a long phrase may have thinking pauses: wait longer once he has talked for a while (30 s at most)
        if (quietMs > (voicedMs > 2500 ? 1500 : 900) || lenMs > 30_000) {
          const done = phrase;
          phrase = null;
          ring.length = 0;
          if (voicedMs > 300) void send(done);
        }
      };
      src.connect(node);
      // the processor only runs while connected to an output; a muted gain keeps the speakers silent
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute);
      mute.connect(ctx.destination);
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, [on]);
}
