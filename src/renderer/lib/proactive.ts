import { useEffect, useRef } from 'react';
import { agentsContract } from '@modules/agents/contract';
import { api } from './api';
import { hollowReport, parseReport, worthPresenting } from './report';
import { useQuery } from './use-query';
import { speak } from './voice';
import { useLlivel } from '../store/llivel';

const agents = api(agentsContract);

/** Agents whose finished work is a report worth calling the owner for (not the office's own checks). */
const REPORTERS = /исследовател|стратег|разведчик|штаб|аналитик/i;

/**
 * Rose's «boss, the report is done — want me to put it up?»: when the office finishes a research-like task while the
 * app is open, she says so herself and offers it for the screen. What was already done when the app opened is not
 * announced (no flood of old news), and she never talks over herself.
 */
export function useProactive(enabled = true): void {
  const done = useQuery(() => agents.tasks({ status: 'done' }), [], ['agents']);
  const seen = useRef<Set<number> | null>(null);
  useEffect(() => {
    const list = done.data;
    if (!list || !enabled) return;
    if (!seen.current) {
      seen.current = new Set(list.map((t) => t.id));
      return;
    }
    const fresh = list.filter((t) => !seen.current!.has(t.id));
    fresh.forEach((t) => seen.current!.add(t.id));
    const task = fresh.find((t) => REPORTERS.test(t.agentName) && worthPresenting(t.result) && !hollowReport(t.result));
    const s = useLlivel.getState();
    if (!task || s.offer || s.mode !== 'idle') return;
    const r = parseReport(task.result, task.title);
    s.setOffer({ who: 'llivel', title: r.title, text: task.result, at: Date.now() });
    const intro = `${task.agentName} закончил: ${r.title}. Блоков ${r.blocks.length}, источников ${r.sources.length}. Показать на экране?`;
    s.pushLine('her', intro, 'llivel');
    s.setHud(intro);
    if (s.speakBack && s.who === 'llivel') void speak(intro);
  }, [done.data, enabled]);
}
