import type { AgentInfo, Department } from './contract';

/**
 * The layers of the office, taken from the layers of S.3.X.: «not everything is visible, interaction changes access».
 * A layer is not a rank (nobody stands above the system, everybody is inside it): it is how deep an agent has been let in,
 * and it decides what the agent may do by itself. The level is counted from what the agent really achieved
 * («movement is not required, direction is»): finished work and good marks add, bad marks and failures subtract,
 * and real results out in the world (a letter that was answered, a deal) weigh far more than volume.
 */
export interface Layer {
  /** index 0–5 */
  index: number;
  /** ⟡00 … ⟡05, as the channels of the Discord */
  code: string;
  name: string;
  ru: string;
  /** model steps in one run */
  steps: number;
  /** how many times a day the office may start this agent by itself */
  dayRuns: number;
  /** letters a day this agent's mailbox may send (the ceiling over the owner's own cap) */
  letters: number;
  /** what the layer gives, in plain words */
  gives: string;
}

export const LAYERS: Layer[] = [
  { index: 0, code: '00', name: 'AWAKEN', ru: 'Пробуждение', steps: 4, dayRuns: 4, letters: 2, gives: 'Только черновики и чтение; каждый результат смотрит человек. 4 шага за запуск, до 4 самостоятельных запусков в день.' },
  { index: 1, code: '01', name: 'CODE', ru: 'Структура', steps: 5, dayRuns: 6, letters: 2, gives: 'Дело может стать ежедневной рутиной. 5 шагов, до 6 запусков в день.' },
  { index: 2, code: '02', name: 'SIGNAL', ru: 'Сигнал', steps: 6, dayRuns: 8, letters: 3, gives: 'Задачи длиннее (6 шагов), до 8 запусков в день, до 3 писем в день с ящика.' },
  { index: 3, code: '03', name: 'FLOW', ru: 'Поток', steps: 7, dayRuns: 12, letters: 5, gives: 'Идёт в конвейерах без присмотра: 7 шагов, до 12 запусков в день, до 5 писем в день.' },
  { index: 4, code: '04', name: 'ECHO', ru: 'Эхо', steps: 8, dayRuns: 16, letters: 8, gives: '8 шагов, до 16 запусков в день, до 8 писем в день: его работа уже приносила отклик.' },
  { index: 5, code: '05', name: 'VOID', ru: 'Пустота', steps: 9, dayRuns: 24, letters: 12, gives: 'Наибольшая самостоятельность: 9 шагов, до 24 запусков и 12 писем в день. Правила и лимиты отправки остаются.' },
];

export interface AgentLevel {
  level: number;
  /** the layer name, kept under the old key so every screen shows it */
  title: string;
  layer: Layer;
  /** the layer the owner opened by hand (a permit), or null */
  permit: number | null;
  xp: number;
  /** xp inside the current level and the size of the level, for the bar */
  into: number;
  span: number;
  /** what the next layer needs, or null at the top */
  next: { layer: Layer; need: number } | null;
}

const need = (level: number): number => 12 * (level - 1) * (level - 1);

/** The four archetypes of the system, by what an agent does (the Discord's ⟡ hush / pulse / frame / glitch). */
export type Archetype = 'hush' | 'pulse' | 'frame' | 'glitch';
const ARCHETYPES: Record<Department, Archetype> = {
  research: 'hush',
  analytics: 'hush',
  guard: 'hush',
  content: 'pulse',
  clients: 'pulse',
  build: 'frame',
  creative: 'frame',
  core: 'glitch',
};
export const archetypeOf = (department: Department): Archetype => ARCHETYPES[department];
export const ARCHETYPE_TEXT: Record<Archetype, string> = {
  hush: 'hush · наблюдение',
  pulse: 'pulse · движение',
  frame: 'frame · структура',
  glitch: 'glitch · неизвестное',
};

type Source = Pick<AgentInfo, 'done' | 'good' | 'bad' | 'failed' | 'waiting'> & Partial<Pick<AgentInfo, 'bonus' | 'grant'>>;

/** The level is counted from what the agent has really done; the owner may open a layer by hand (a permit), never close one that was earned. */
export function levelOf(a: Source): AgentLevel {
  const xp = Math.max(0, a.done * 10 + a.waiting * 4 + a.good * 15 - a.bad * 6 - a.failed * 2 + (a.bonus ?? 0));
  let level = 1;
  while (level < LAYERS.length && xp >= need(level + 1)) level += 1;
  const earned = level - 1;
  const permit = a.grant ?? null;
  const index = Math.max(earned, permit ?? 0);
  const layer = LAYERS[Math.min(LAYERS.length - 1, index)]!;
  const nextLayer = LAYERS[earned + 1];
  const span = nextLayer ? need(level + 1) - need(level) : 1;
  return { level: index + 1, title: layer.name, layer, permit, xp, into: nextLayer ? xp - need(level) : span, span, next: nextLayer ? { layer: nextLayer, need: need(level + 1) } : null };
}

/** What each real result of the world is worth (a reply decides more than any amount of drafts). */
export const XP_EVENTS = { sent: 5, replied: 40, call: 80, won: 150, bounce: -15 } as const;
