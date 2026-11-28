import { useEffect, useRef, useState } from 'react';
import { journalContract } from '@modules/journal/contract';
import { webglAvailable } from '@renderer/components/Eye/eye-mesh';
import { Empty } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import './lenses.css';

const journal = api(journalContract);

/** The journal through the five lenses: the data is read once when the view opens, the scene lives while it is shown. */
export function LensesView() {
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(webglAvailable() ? null : ru.journal.noWebgl);
  useEffect(() => {
    if (problem) return;
    let off: (() => void) | null = null;
    let alive = true;
    void (async () => {
      try {
        const [data, { mountLenses }] = await Promise.all([journal.lenses(), import('./scene')]);
        if (!alive || !box.current) return;
        if (!data.events.length) {
          setProblem(ru.journal.empty);
          return;
        }
        off = mountLenses(box.current, data);
      } catch (e) {
        if (alive) setProblem(errorText(e));
      }
    })();
    return () => {
      alive = false;
      off?.();
    };
  }, [problem]);
  if (problem) return <Empty>{problem}</Empty>;
  return <div className="lenses" ref={box} />;
}
