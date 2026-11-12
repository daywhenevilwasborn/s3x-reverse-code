import { agentsContract, type SessionId } from '@modules/agents/contract';
import { api } from './api';
import { plainScreen, questionPending, trustPending } from './session-screen';
import { useSessions } from '../store/sessions';

const agents = api(agentsContract);

/** How long a spoken request may take before the voice gives up waiting (the session keeps working). */
const TURN_LIMIT_MS = 20 * 60_000;

/** Is that Claude Code session alive in the bridge right now? */
export async function sessionRunning(id: SessionId): Promise<boolean> {
  const info = await agents.bridgeInfo();
  return info.running && info.sessions.some((s) => s.id === id && s.running);
}

/** The last part of a session's screen, as plain text (attach, take the buffer, leave). */
export async function readScreen(id: SessionId): Promise<string> {
  const info = await agents.bridgeInfo();
  if (!info.port || !info.token) return '';
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/attach?id=${id}&token=${info.token}`);
  let raw = '';
  ws.onmessage = (m) => {
    try {
      const d = JSON.parse(String(m.data)) as { t?: string; data?: string };
      if ((d.t === 'buffer' || d.t === 'out') && typeof d.data === 'string') raw = (raw + d.data).slice(-40_000);
    } catch {
      // not a message for us
    }
  };
  await new Promise<void>((resolve) => {
    ws.onopen = () => setTimeout(resolve, 350);
    ws.onerror = () => resolve();
    setTimeout(resolve, 3000);
  });
  ws.close();
  return plainScreen(raw);
}

export const QUESTION_TEXT = 'Сессия спрашивает тебя (разрешение или выбор). Открыла окно сессий: ответь там, и я продолжу.';

export const TRUST_TEXT = 'Сессия ждёт ответа «доверять этой папке?». Открыла окно сессий: выбери «Yes, I trust this folder» (стрелка вниз, Enter), потом повтори.';

/** Types the words into the live session, as if they were typed in its terminal, and presses Enter. */
async function typeInto(id: SessionId, text: string): Promise<void> {
  const info = await agents.bridgeInfo();
  if (!info.port || !info.token) throw new Error('мост сессий не отвечает');
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/attach?id=${id}&token=${info.token}`);
  let screen = '';
  ws.onmessage = (m) => {
    try {
      const d = JSON.parse(String(m.data)) as { t?: string; data?: string };
      if ((d.t === 'buffer' || d.t === 'out') && typeof d.data === 'string') screen = (screen + d.data).slice(-40_000);
    } catch {
      // not a message for us
    }
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('мост сессий не пустил'));
    setTimeout(() => reject(new Error('мост сессий молчит')), 4000);
  });
  // the screen arrives right after attaching; an Enter on the trust question would pick «No, exit» and close the session
  await new Promise((r) => setTimeout(r, 400));
  if (trustPending(plainScreen(screen))) {
    ws.close();
    useSessions.getState().show(id);
    throw new Error(TRUST_TEXT);
  }
  // one line: a voice request never needs new lines, and a stray one would send it half-said
  ws.send(JSON.stringify({ t: 'in', data: text.replace(/\s+/g, ' ').trim() }));
  await new Promise((r) => setTimeout(r, 180));
  ws.send(JSON.stringify({ t: 'in', data: '\r' }));
  await new Promise((r) => setTimeout(r, 120));
  ws.close();
}

/**
 * Hands a request to Лливель's or the Eye's own session and waits for that session to finish its turn.
 * onProgress gets the tool steps while it works. Resolves with the session's last words.
 */
/** Marks a spoken request, so the session answers with a short first sentence before it works (see the memory rule). */
export const VOICE_MARK = '(голос) ';

/** Thrown when a newer request took over: the old one stops waiting quietly (the session itself keeps both). */
export class Superseded extends Error {}

export async function askSession(id: SessionId, text: string, onProgress?: (steps: number) => void, onQuestion?: (text: string) => void, onSaid?: (words: string[]) => void, stale?: () => boolean): Promise<string> {
  const prompt = VOICE_MARK + text.replace(/\s+/g, ' ').trim();
  const since = new Date().toISOString();
  await typeInto(id, prompt);
  const started = Date.now();
  let missingFor = 0;
  let lastSteps = -1;
  let polls = 0;
  let asked = false;
  let heardWords = 0;
  while (Date.now() - started < TURN_LIMIT_MS) {
    // the transcript is read often: the first words of the answer must reach the voice at once
    await new Promise((r) => setTimeout(r, 400));
    if (stale?.()) throw new Superseded('a newer request');
    polls += 1;
    // every few seconds look at the screen: a question there would hold the turn forever
    if (polls % 10 === 0 && !asked) {
      const screen = await readScreen(id).catch(() => '');
      if (questionPending(screen) || trustPending(screen)) {
        asked = true;
        useSessions.getState().show(id);
        onQuestion?.(trustPending(screen) ? TRUST_TEXT : QUESTION_TEXT);
      }
    } else if (polls % 10 === 0 && asked) {
      const screen = await readScreen(id).catch(() => '');
      if (!questionPending(screen) && !trustPending(screen)) asked = false;
    }
    const turn = await agents.bridgeTurn({ id, prompt, since });
    const words = turn.said ?? [];
    if (words.length > heardWords) {
      onSaid?.(words.slice(heardWords));
      heardWords = words.length;
    }
    if (turn.state === 'done') return turn.text;
    if (turn.state === 'missing') {
      missingFor += 400;
      // the session never took it: busy with a question on screen, or the transcript is off
      if (missingFor > 45_000) throw new Error('сессия не приняла запрос: посмотри окно сессий (Ctrl+`)');
      continue;
    }
    missingFor = 0;
    if (turn.steps !== lastSteps) {
      lastSteps = turn.steps;
      onProgress?.(turn.steps);
    }
  }
  throw new Error('долгая работа: ответ будет в окне сессий (Ctrl+`)');
}
