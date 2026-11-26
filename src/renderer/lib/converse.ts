import { agentsContract, type AgentTask } from '@modules/agents/contract';
import { systemContract } from '@modules/system/contract';
import { api } from './api';
import { errorText } from './errors';
import { parseIntent } from './intents';
import { parseReport, worthPresenting } from './report';
import { showMarks } from './presence';
import { IS_OVERLAY, post } from './channel';
import type { StageReport } from '../store/stage';
import { openBrowser } from '../components/BrowserPanel';
import { askSession, readScreen, sessionRunning, Superseded } from './session-voice';
import { trustPending } from './session-screen';
import { listenOnce, playAck, speak, stopSpeaking, type Listening } from './voice';
import { useDock } from '../store/dock';
import { useApp } from '../store/app';
import { cameraFrame } from './camera';
import { useLlivel, type Persona } from '../store/llivel';
import { useNav } from '../store/nav';
import { useSessions } from '../store/sessions';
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

/** «Глаз, …» / «Лливель, …» at the start picks who answers; the name itself is left out of the request. */
export function addressee(text: string): { who: Persona | null; rest: string } {
  const m = /^\s*(глаз|око|лливель|ливель|льивель)(?=[\s,.:!—-]|$)[\s,.:!—-]*/i.exec(text);
  if (!m) return { who: null, rest: text };
  return { who: /глаз|око/i.test(m[1]!) ? 'eye' : 'llivel', rest: text.slice(m[0].length).trim() || text };
}

/** What is worth saying aloud of a long answer: its first sentences, without markdown. */
export const spokenPart = (text: string): string => {
  const sentences = plain(text).split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = '';
  for (const s of sentences) {
    if (out && out.length + s.length > 420) break;
    out = out ? `${out} ${s}` : s;
  }
  return out.slice(0, 520);
};

/**
 * A question goes to the real session of whoever is addressed (Лливель or the Eye), the one Lelouch also has in the
 * session window, so nothing is lost between talking and typing. Without a live session the office model answers.
 */
/** Bumped by every new request: an older one still waiting for its answer gives way (no «stop» needed). */
let turn = 0;

/** `shown` is what the task card and the report title say when the request itself carries service text (a file path). */
/*
 * One conversation, and it is always Claude (26.11, Lelouch: «чтобы была именно ТЫ там (клод версия) и именно ГЛАЗ»):
 * what is said or typed to Лливель or the Eye goes to their Claude Code session in the bridge. When the session is not
 * running it is started (a new conversation: the memory files make it the same Лливель / Eye) and the words follow;
 * no other model answers in their name. The session window (♠ 𓂀) shows the same conversation as a terminal.
 */
/*
 * In the home folder Claude Code asks «trust this folder?» for every new session (its «Yes» lasts one session). That
 * answer is Lelouch's, never typed for him: the session window opens, and the words go in by themselves once he has
 * answered. False when he has not answered in three minutes.
 */
async function trustAnswered(who: Persona, name: string): Promise<boolean> {
  if (!trustPending(await readScreen(who).catch(() => ''))) return true;
  useSessions.getState().show(who);
  useLlivel.getState().setHud(`${name}: ответь в окне сессий «Yes, I trust this folder» — и я сразу передам твои слова`);
  const wait = Date.now() + 3 * 60_000;
  while (Date.now() < wait && trustPending(await readScreen(who).catch(() => ''))) await new Promise((r) => setTimeout(r, 1500));
  if (trustPending(await readScreen(who).catch(() => ''))) {
    await say(`${name} ждёт ответа «доверять этой папке?» в окне сессий. Ответь там и повтори.`);
    return false;
  }
  await new Promise((r) => setTimeout(r, 2000));
  return true;
}

async function answerAsClaude(text: string, shown = text): Promise<void> {
  const store = useLlivel.getState();
  const who = store.who;
  const name = who === 'eye' ? 'Глаз' : 'Лливель';
  if ((await sessionRunning(who).catch(() => false)) && !(await trustAnswered(who, name))) return;
  if (await answerFromSession(text, shown)) return;
  store.setMode('thinking');
  store.setHud(`${name}: запускаю сессию Claude…`);
  try {
    const info = await agents.bridgeInfo();
    if (!info.installed || !info.running) {
      await say(`Мост сессий не отвечает, поэтому ${name} (Claude) сейчас не может ответить. Открой окно сессий ♠ 𓂀: там видно, что с ним.`);
      useSessions.getState().show(who);
      return;
    }
    await agents.bridgeStart({ id: who, mode: 'new' });
    const until = Date.now() + 45_000;
    while (Date.now() < until && !(await sessionRunning(who).catch(() => false))) await new Promise((r) => setTimeout(r, 1200));
    // Claude Code needs a moment after start before it takes words
    await new Promise((r) => setTimeout(r, 2500));
    if (!(await trustAnswered(who, name))) return;
  } catch (error) {
    await say(`Не получилось запустить сессию: ${errorText(error)}`);
    return;
  }
  if (await answerFromSession(text, shown)) return;
  await say(`${name} (Claude) не запустил${who === 'eye' ? 'ся' : 'ась'}. Открыла окно сессий: посмотри, что там.`);
  useSessions.getState().show(who);
}

async function answerFromSession(text: string, shown = text): Promise<boolean> {
  const store = useLlivel.getState();
  const mine = ++turn;
  const stale = () => mine !== turn;
  const who = store.who;
  if (!(await sessionRunning(who).catch(() => false))) return false;
  const name = who === 'eye' ? 'Глаз' : 'Лливель';
  // like a person: a short «слышу» at once (kept sounds, no wait), then the words of the answer as they come
  let voice: Promise<void> = store.speakBack ? playAck() : Promise.resolve();
  const sayInOrder = (words: string) => {
    if (!useLlivel.getState().speakBack || stale()) return;
    voice = voice.then(() => (stale() ? undefined : speak(words)));
  };
  // the request becomes a task: the orb leaves the middle and works in the corner, the card shows how it goes
  const research = /исслед|найди|сравни|разбер|проанализ|отч[её]т|изучи|узнай|собери/i.test(shown);
  store.setTask({ who, kind: research ? 'research' : 'session', title: shown, startedAt: Date.now(), steps: 0, blocks: 0, sources: 0, note: `${name} взял${who === 'eye' ? '' : 'а'} задачу` });
  store.setHud(`${name}: принято`);
  store.setMode('idle');
  const spokenWords = new Set<string>();
  let reply = '';
  try {
    reply = await askSession(
      who,
      text,
      (steps) => {
        if (steps > 0) {
          useLlivel.getState().patchTask({ steps, note: `в работе · шагов ${steps}` });
          useLlivel.getState().setHud(`${name} работает: шагов ${steps}`);
        }
      },
      (question) => {
        useLlivel.getState().patchTask({ note: 'ждёт твоего ответа в окне сессий' });
        useLlivel.getState().setHud(question);
        sayInOrder('Сессия спрашивает тебя. Ответь в окне сессий.');
      },
      (words) => {
        // what the session says between its tools is said aloud right away; a long report waits for «показать?»
        for (const raw of words) {
          const { clean: w, targets, links } = showMarks(raw);
          for (const target of targets) openSection(target);
          for (const link of links) void openBrowser(link);
          if (!w) continue;
          if (w.length > 600) continue;
          spokenWords.add(w);
          useLlivel.getState().setHud(spokenPart(w));
          sayInOrder(spokenPart(w));
        }
      },
      stale,
    );
  } catch (error) {
    if (error instanceof Superseded) return true;
    throw error;
  } finally {
    if (!stale()) useLlivel.getState().setTask(null);
  }
  if (stale()) return true;
  const marked = showMarks(reply.trim());
  marked.targets.forEach(openSection);
  marked.links.forEach((l) => void openBrowser(l));
  const said = marked.clean || 'Готово.';
  useLlivel.getState().pushLine('her', said, who);
  // a long or structured answer is offered for the screen (Rose: «done — want me to put it up?»)
  if (worthPresenting(said)) {
    const r = parseReport(said, shown.slice(0, 80));
    useLlivel.getState().setOffer({ who, title: r.title, text: said, at: Date.now() });
    const intro = `Готово: ${r.title}. Блоков ${r.blocks.length}, источников ${r.sources.length}. Показать на экране?`;
    useLlivel.getState().setHud(intro);
    sayInOrder(intro);
    await voice;
    return true;
  }
  // the last words were usually said already as they came; say them only if they were not
  const rest = said.split(/\n\n+/).map((x) => x.trim()).filter((x) => x && !spokenWords.has(x));
  if (rest.length) {
    useLlivel.getState().setHud(spokenPart(rest.join(' ')));
    sayInOrder(spokenPart(rest.join(' ')));
  }
  await voice;
  return true;
}

/**
 * The report and the sections live in the main window. Floating over the screen, she asks that window to show them
 * (and brings it forward for a report); in the main window she does it herself.
 */
function showStage(report: StageReport | null, flags: { tidy?: boolean; history?: boolean } = {}): void {
  if (IS_OVERLAY) {
    post({ t: 'stage', report, ...flags });
    void agents.presenceShowMain();
    return;
  }
  const st = useStage.getState();
  if (!st.open || report) st.show(report);
  if (flags.tidy !== undefined) st.setTidy(flags.tidy);
  if (flags.history) st.setHistory(true);
}

function goTo(module: string): void {
  if (IS_OVERLAY) post({ t: 'nav', module });
  else useNav.getState().go(module);
}

/** Opens a section of the app by its name («Лиды», «Алтарь», «Офис»…), when the name is known. */
function openSection(name: string): void {
  const intent = parseIntent(`открой ${name}`);
  if (intent.kind === 'open') goTo(intent.module);
}

/**
 * «Посмотри на экран» (Rose: screenshot / camera): a picture of the screen is saved and the session opens it and
 * answers about it. Taken only when asked, by voice or by the «экран» button.
 */
export async function lookAndAnswer(text: string, source: 'screen' | 'camera' = 'screen'): Promise<void> {
  const store = useLlivel.getState();
  if (source === 'camera' && !useApp.getState().settings?.app.camera) {
    await say('Камера выключена. Включи её в Настройках, раздел «Приложение», переключатель «Камера», и я смогу посмотреть.');
    return;
  }
  if (!(await sessionRunning(store.who).catch(() => false))) {
    await say('Чтобы посмотреть на экран, мне нужна запущенная сессия. Открой окно сессий и нажми «запустить».');
    return;
  }
  if (source === 'camera') {
    store.setHud('Смотрю через камеру…');
    const frame = await agents.presenceFrame({ dataUrl: await cameraFrame() });
    await answerFromSession(`${text}\n\n[кадр с камеры только что сохранён в файл: ${frame.path}. Открой его инструментом Read и ответь по тому, что на нём видно; файл никуда не отправляй.]`, text);
    return;
  }
  store.setHud('Смотрю на экран…');
  const look = await agents.presenceLook();
  const asked = `${text}\n\n[снимок экрана только что сохранён в файл: ${look.path} (${look.width}×${look.height}). Открой его инструментом Read и ответь по тому, что на нём видно; файл никуда не отправляй.]`;
  await answerFromSession(asked, text);
}

/** Puts the offered work on the screen and forgets the offer. */
function presentOffer(): boolean {
  const offer = useLlivel.getState().offer;
  if (!offer) return false;
  showStage({ id: String(offer.at), who: offer.who, title: offer.title, text: offer.text, at: offer.at });
  useLlivel.getState().setOffer(null);
  useLlivel.getState().setHud(`Отчёт на экране: ${offer.title}`);
  return true;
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
  const addressed = addressee(raw.trim());
  if (addressed.who) store.setWho(addressed.who);
  const text = addressed.rest;
  if (!text) return;
  // a new request takes over at once: the old answer stops talking, its card and offer go away
  turn += 1;
  stopSpeaking();
  store.setTask(null);
  store.pushLine('me', raw.trim());
  store.setProblem(null);
  const intent = parseIntent(text);
  try {
    switch (intent.kind) {
      case 'yes':
        if (presentOffer()) return;
        break;
      case 'no':
        if (store.offer) {
          store.setOffer(null);
          await say('Хорошо. Отчёт лежит в истории, скажи «история», когда понадобится.');
          return;
        }
        break;
      case 'tidy':
        showStage(null, { tidy: !useStage.getState().tidy });
        return;
      case 'history':
        showStage(null, { history: true });
        return;
      case 'persona':
        store.setWho(intent.who);
        await say(intent.who === 'eye' ? 'Глаз на связи.' : 'Я здесь.');
        return;
      case 'look':
        await lookAndAnswer(intent.text, intent.source);
        return;
      case 'browse':
        await openBrowser(intent.query);
        store.setHud(`Открываю в браузере: ${intent.query}`);
        return;
      case 'wake':
        store.setWake(intent.on);
        await say(intent.on ? 'Слушаю своё имя. Позови: «Лливель» или «Глаз».' : 'Больше не слушаю, зови кнопкой или Ctrl+Пробел.');
        return;
      default:
        break;
    }
    switch (intent.kind) {
      case 'yes':
      case 'no':
        // «да» / «нет» with nothing offered: an ordinary question
        await answerAsClaude(text);
        return;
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
        if (presentOffer()) return;
        const blocks = await reportBlocks();
        if (blocks.length === 0) {
          await say('Готовых отчётов пока нет.');
          return;
        }
        showStage(null);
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
        goTo(intent.module);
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
          await answerAsClaude(intent.text);
          return;
        }
        await agents.taskCreate({ agentId: who.id, title: intent.title, brief: `Голосовая/чатовая просьба Lelouch: ${intent.text}` });
        await say(`Это работа, не вопрос: отдала агенту «${intent.label}». Результат появится в витрине, когда будет готов.`);
        return;
      }
      case 'ask': {
        await answerAsClaude(intent.text);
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
