import type { AgentInfo } from './contract';

export interface AgentLevel {
  level: number;
  title: string;
  xp: number;
  /** xp inside the current level and the size of the level, for the bar */
  into: number;
  span: number;
}

const TITLES = ['Новичок', 'Ученик', 'Исполнитель', 'Мастер', 'Эксперт', 'Архитектор', 'Легенда'];
const need = (level: number): number => 12 * (level - 1) * (level - 1);

/** The level is only described, never a gate: it is counted from what the agent has really done. */
export function levelOf(a: Pick<AgentInfo, 'done' | 'good' | 'bad' | 'failed' | 'waiting'>): AgentLevel {
  const xp = Math.max(0, a.done * 10 + a.waiting * 4 + a.good * 15 - a.bad * 6 - a.failed * 2);
  let level = 1;
  while (xp >= need(level + 1)) level += 1;
  return { level, title: TITLES[Math.min(TITLES.length - 1, Math.floor((level - 1) / 2))]!, xp, into: xp - need(level), span: need(level + 1) - need(level) };
}
