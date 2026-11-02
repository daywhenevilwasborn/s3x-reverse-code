import { agentsContract, type AgentTask } from '@modules/agents/contract';
import { systemContract } from '@modules/system/contract';
import { api } from './api';
import { errorText } from './errors';
import { parseIntent } from './intents';
import { listenOnce, speak, stopSpeaking, type Listening } from './voice';
import { useDock } from '../store/dock';
import { useLlivel } from '../store/llivel';
import { useNav } from '../store/nav';
import { useStage } from '../store/stage';
import { notify } from '../store/ui';

const agents = api(agentsContract);
const system = api(systemContract);

const SOURCE_RE = /https?:\/\/[^\s"')]+|(?:demos|reverse|site)\/[\w./-]+|⚡Llivel\/[\w ./-]+\.md/g;

/** Finished work worth showing: the latest results with some body to them. */
export async function reportBlocks(): Promise<AgentTask[]> {
  const tasks = await agents.tasks({});
  return tasks.filter((t) => (t.status === 'done' || t.status === 'waiting') && t.result.length >= 120).slice(0, 8);
}

export const sourcesOf = (text: string): number => new Set([...text.matchAll(SOURCE_RE)].map((m) => m[0])).size;

const plain = (text: string): string => text.replace(/[#*_`>|]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The first sentences of a result, as she would say them. */
export const spokenSummary = (task: AgentTask): string => {
  const sentences = plain(task.result).split(/(?<=[.!?])\s+/).filter((s) => s.length > 8);
  return `${task.agentName}. ${task.title}. ${sentences.slice(0, 2).join(' ')}`.slice(0, 520);
};

/** A short spoken state of the office, from the database (no model needed). */
export async function officeBrief(): Promise<string> {
  const [list, waiting, paused] = await Promise.all([agents.overview(), agents.tasks({ status: 'waiting' }), agents.paused()]);
  const running = list.reduce((n, a) => n + a.running, 0);
  const queued = list.reduce((n, a) => n + Math.max(0, a.open - a.running - a.waiting), 0);
  const parts = [paused.paused ? 'Офис на паузе.' : running ? `В работе ${running}.` : 'Сейчас никто не работает.', queued ? `В очереди ${queued}.` : '', waiting.length ? `Ждут твоего «да»: ${waiting.length}. Первая: ${waiting[0]!.title}.` : 'Ничего не ждёт твоего «да».'];
  return parts.filter(Boolean).join(' ');
}

/** Says it, writes it into the dialog and the HUD line. */
async function say(text: string): Promise<void> {
  const store = useLlivel.getState();
  store.pushLine('her', text);
  store.setHud(text);
  if (store.speakBack) await speak(text);
}

/**
 * The one door for what the person says or types, from any screen: commands run on the spot,
 * everything else goes to the model. Answers are spoken when the voice is on.
 */
export async function converse(raw: string): Promise<void> {
  const store = useLlivel.getState();
  const text = raw.trim();
  if (!text) return;
  store.pushLine('me', text);
  store.setProblem(null);
  const intent = parseIntent(text);
  try {
    switch (intent.kind) {
      case 'hush':
        stopSpeaking();
        return;
      case 'close':
        useStage.getState().hide();
        stopSpeaking();
        return;
      case 'next':
      case 'back': {
        if (!useStage.getState().open) {
          await say('Сейчас ничего не показываю. Скажи «покажи отчёт».');
          return;
        }
        const blocks = await reportBlocks();
        const at = useStage.getState().index + (intent.kind === 'next' ? 1 : -1);
        if (at < 0 || at >= blocks.length) {
          await say(at < 0 ? 'Это первый блок.' : 'Это был последний блок.');
          return;
        }
        useStage.getState().go(at);
        return;
      }
      case 'present': {
        const blocks = await reportBlocks();
        if (blocks.length === 0) {
          await say('Готовых отчётов пока нет.');
          return;
        }
        useStage.getState().show();
        const sources = blocks.reduce((n, b) => n + sourcesOf(b.result), 0);
        store.pushLine('her', `Отчёт на экране: блоков ${blocks.length}, источников ${sources}.`);
        return;
      }
      case 'status':
        await say(await officeBrief());
        return;
      case 'pause':
        await agents.pauseSet({ paused: true });
        await say('Офис на паузе. Текущий шаг сохранён, продолжу, когда скажешь.');
        return;
      case 'resume':
        await agents.pauseSet({ paused: false });
        await say('Продолжаю работу.');
        return;
      case 'open':
        useNav.getState().go(intent.module);
        store.setHud(`Открываю: ${intent.label}`);
        return;
      case 'pipeline': {
        await agents.pipelineStart({ slug: intent.slug, input: 'голосовая команда' });
        await say(`Запустила конвейер «${intent.label}». Стадии пойдут по порядку.`);
        return;
      }
      case 'work': {
        const list = await agents.overview();
        const who = list.find((a) => a.slug === intent.agent);
        if (!who) {
          store.setMode('thinking');
          const answer = await system.ask({ conversation: useDock.getState().conversation, text: intent.text, context: { screen: useNav.getState().screen } });
          store.setHud(answer.content);
          return;
        }
        await agents.taskCreate({ agentId: who.id, title: intent.title, brief: `Голосовая/чатовая просьба Lelouch: ${intent.text}` });
        await say(`Это работа, не вопрос: отдала агенту «${intent.label}». Результат появится в витрине, когда будет готов.`);
        return;
      }
      case 'ask': {
        store.setMode('thinking');
        const answer = await system.ask({ conversation: useDock.getState().conversation, text: intent.text, context: { screen: useNav.getState().screen } });
        if (answer.content.trim() === '> отменено') {
          store.setHud('Остановила.');
          return;
        }
        store.setHud(answer.content);
        if (store.speakBack) await speak(answer.content);
        return;
      }
    }
  } catch (error) {
    store.setProblem(errorText(error));
    notify(errorText(error), 'warn');
  } finally {
    if (useLlivel.getState().mode !== 'speaking' && useLlivel.getState().mode !== 'listening') useLlivel.getState().setMode('idle');
  }
}

let listening: Listening | null = null;

/** «Стоп»: she stops talking, stops listening and the question to the model is called off. */
export async function stopAll(): Promise<void> {
  stopSpeaking();
  listening?.cancel();
  listening = null;
  useLlivel.getState().setMode('idle');
  try {
    await system.cancel({ conversation: useDock.getState().conversation });
  } catch {
    // nothing was in flight
  }
}

/** Microphone on/off, one place for every mic button and the hotkey. */
export async function toggleVoice(): Promise<void> {
  if (listening) {
    listening.finish();
    listening = null;
    return;
  }
  stopSpeaking();
  try {
    listening = await listenOnce((heard) => {
      listening = null;
      void converse(heard);
    });
  } catch {
    listening = null;
  }
}

export const isListening = (): boolean => listening !== null;
