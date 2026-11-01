import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { AgentTask } from '@modules/agents/contract';
import { useStage } from '../store/stage';
import { useLlivel } from '../store/llivel';
import { cx } from '../lib/cx';
import { reportBlocks, sourcesOf, spokenSummary } from '../lib/converse';
import { speak, stopSpeaking } from '../lib/voice';
import { LlivelOrb } from './LlivelOrb';

const plain = (text: string): string => text.replace(/[#*_`>|]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The report on screen: everything finished is laid out as blocks, one is brought forward and read aloud;
 * «дальше», the arrows or a click move on, «закрой» or Esc put it away. The orb sits in the corner while it works.
 */
export function ReportStage() {
  const open = useStage((s) => s.open);
  const index = useStage((s) => s.index);
  const [blocks, setBlocks] = useState<AgentTask[]>([]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void reportBlocks().then((b) => alive && setBlocks(b));
    return () => {
      alive = false;
    };
  }, [open]);

  // read the block that is in front
  useEffect(() => {
    if (!open || blocks.length === 0) return;
    const block = blocks[Math.min(index, blocks.length - 1)];
    if (block && useLlivel.getState().speakBack) void speak(spokenSummary(block));
  }, [open, index, blocks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        useStage.getState().hide();
        stopSpeaking();
      } else if (e.key === 'ArrowRight') useStage.getState().go(Math.min(blocks.length - 1, useStage.getState().index + 1));
      else if (e.key === 'ArrowLeft') useStage.getState().go(Math.max(0, useStage.getState().index - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, blocks.length]);

  const sources = blocks.reduce((n, b) => n + sourcesOf(b.result), 0);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="repstage" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.28 }} role="dialog" aria-label="Отчёт">
          <header className="repstage__head mono">
            <span>ОТЧЁТ // блоков {blocks.length} · источников {sources}</span>
            <span className="repstage__hint">← → · «дальше» · «закрой» · Esc</span>
          </header>
          <div className="repstage__grid">
            {blocks.map((b, i) => {
              const focus = i === Math.min(index, blocks.length - 1);
              return (
                <motion.article
                  key={b.id}
                  className={cx('stageblock', focus && 'stageblock--focus', b.status === 'waiting' && 'stageblock--wait')}
                  initial={{ opacity: 0, y: 18, scale: 0.97 }}
                  animate={{ opacity: focus ? 1 : 0.72, y: 0, scale: 1 }}
                  transition={{ delay: 0.06 * i, duration: 0.35 }}
                  onClick={() => useStage.getState().go(i)}
                >
                  <div className="stageblock__head mono">
                    <span>{b.agentName}</span>
                    <span>{b.status === 'waiting' ? 'ждёт «да»' : 'готово'}</span>
                  </div>
                  <h3 className="stageblock__title">{b.title}</h3>
                  {focus ? <pre className="stageblock__full">{b.result}</pre> : <p className="stageblock__text">{plain(b.result).slice(0, 170)}…</p>}
                  <footer className="stageblock__foot mono">
                    строк {b.result.split('\n').length} · источников {sourcesOf(b.result)}
                  </footer>
                </motion.article>
              );
            })}
            {blocks.length === 0 && <div className="mono dim">готовых отчётов нет</div>}
          </div>
          <div className="repstage__orb">
            <LlivelOrb size={64} showLabel />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
