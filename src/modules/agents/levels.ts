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

/**
 * Reworked 2026-11-03 (Eye, with Lelouch): a layer is depth of ACCESS, not a speed limit. How often an agent runs is
 * held by the engines' own daily budgets, so the run allowance is generous at every layer. What a layer really opens
 * is the outside world: from ⟡03 FLOW an agent's letters may go without the owner's eyes, and only while the owner
 * keeps approving them (see mayGoUnseen). Letters a day are held by the mailbox warm-up and the owner's cap.
 */
export const LAYERS: Layer[] = [
  { index: 0, code: '00', name: 'AWAKEN', ru: 'Пробуждение', steps: 4, dayRuns: 10, letters: 10, gives: 'Только черновики; каждый результат, который уходит наружу, смотрит человек. До 10 самостоятельных запусков в день.' },
  { index: 1, code: '01', name: 'CODE', ru: 'Структура', steps: 5, dayRuns: 20, letters: 20, gives: 'Дело может стать ежедневной рутиной. До 20 запусков в день; наружу по-прежнему только через человека.' },
  { index: 2, code: '02', name: 'SIGNAL', ru: 'Сигнал', steps: 6, dayRuns: 30, letters: 30, gives: 'Задачи длиннее (6 шагов), до 30 запусков в день. Наружу только через человека.' },
  { index: 3, code: '03', name: 'FLOW', ru: 'Поток', steps: 7, dayRuns: 40, letters: 40, gives: 'Доверие: результаты могут уходить без просмотра, пока человек одобряет их работу (из последних 20 отклонено не больше одного). 40 запусков в день.' },
  { index: 4, code: '04', name: 'ECHO', ru: 'Эхо', steps: 8, dayRuns: 60, letters: 50, gives: 'Его работа уже приносила отклик в мире. 8 шагов, 60 запусков в день; доверие то же, что у FLOW.' },
  { index: 5, code: '05', name: 'VOID', ru: 'Пустота', steps: 9, dayRuns: 80, letters: 60, gives: 'Наибольшая самостоятельность: 9 шагов, 80 запусков. Правила, прогрев ящика и лимиты отправки остаются.' },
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
  'mail-us': 'pulse',
  'mail-pl': 'pulse',
  frontoffice: 'pulse',
  // the memecoin market: the unknown (28.11)
  pulse: 'glitch',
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
  // volume counts little, the owner's verdicts and real results in the world count a lot («movement is not required, direction is»)
  const xp = Math.max(0, a.done * 3 + a.waiting * 1 + a.good * 15 - a.bad * 10 - a.failed * 2 + (a.bonus ?? 0));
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

/** The trust gate: from ⟡03 FLOW, and only while the owner approved at least 19 of the last 20 results he looked at. */
export const TRUST_LAYER = 3;
export const TRUST_WINDOW = 20;
export function mayGoUnseen(layerIndex: number, lastReviewed: { approved: number; rejected: number }): boolean {
  return layerIndex >= TRUST_LAYER && lastReviewed.approved + lastReviewed.rejected >= TRUST_WINDOW && lastReviewed.rejected <= 1;
}

/** What each real result of the world is worth (a reply decides more than any amount of drafts). */
export const XP_EVENTS = { sent: 5, replied: 40, call: 80, won: 150, bounce: -15 } as const;
