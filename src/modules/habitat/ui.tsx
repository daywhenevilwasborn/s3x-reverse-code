import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '@renderer/components/Eye/driver';
import { Empty, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { habitatContract, MODE_TITLE, type HabitatMode } from './contract';
import { Codex, ExamCard, KeyCard, LoopStrip, ModeSwitch, Stream } from './parts';
import { UnitWindow } from './UnitWindow';
import { Chronicle } from './Chronicle';
import { CardinalMap } from './CardinalMap';
import { World, type Moment, type Picked } from './World';
import { Rewind, Sleep } from './Rewind';
import './habitat.css';

/**
 * «Среда», a visual panel for all of this that looks like the future in the app's own style. The habitat of S3X://SYSTEM: the world of units on top with the window of
 * the one picked, the learning loop of the week under it, then the two keys and their exam, the codex of rules and
 * the stream of what the loop did. Watching it needs no action; the controls are the owner's hand on the loop
 * (who decides, take a rule out, bring a lesson back), never on anything that leaves the system.
 */
const habitat = api(habitatContract);

export function HabitatScreen() {
  const state = useQuery(() => habitat.state(), [], ['habitat']);
  const [picked, setPicked] = useState<Picked>('core');
  const [busy, setBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [moment, setMoment] = useState<Moment | null>(null);

  // in one column (a narrow window) the unit's window lies under the world: picking a unit brings it into view
  const pick = (p: Picked): void => {
    setPicked(p);
    const stage = stageRef.current;
    if (!stage || getComputedStyle(stage).gridTemplateColumns.trim().split(/\s+/).length > 1) return;
    requestAnimationFrame(() => stage.querySelector('.unitwin')?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }));
  };

  // the office's own work (runs, lessons) changes the world every few seconds: a calm refresh instead of every event
  const reload = state.reload;
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, 15_000);
    return () => clearInterval(t);
  }, [reload]);

  const act = async (job: () => Promise<unknown>, done?: string): Promise<void> => {
    setBusy(true);
    try {
      await job();
      if (done) notify(done);
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  const s = state.data;
  if (!s) {
    return (
      <div className="screen habitat">
        <ScreenHeader title="Среда" meta="S3X://SYSTEM" />
        {state.error ? <Empty>{errorText(state.error)}</Empty> : <div className="hab-boot">S3X://SYSTEM · ПОДНИМАЮ СРЕДУ…</div>}
      </div>
    );
  }
  const unit = typeof picked === 'number' ? (s.units.find((u) => u.id === picked) ?? null) : null;
  const meta = [
    'S3X://SYSTEM',
    s.mode === 'auto' ? (s.autonomy.on ? 'ключи решают сами' : 'ключи учатся: решаешь ты') : MODE_TITLE[s.mode],
    s.resting,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="screen habitat" data-phase={s.phase}>
      <ScreenHeader
        title="Среда"
        meta={meta}
        actions={<ModeSwitch mode={s.mode} busy={busy} onSet={(mode: HabitatMode) => void act(() => habitat.modeSet({ mode }), `> режим: ${MODE_TITLE[mode]}`)} />}
      />
      <div className="hab">
        <div className="hab__stage" ref={stageRef}>
          <div className="hab__world">
            <World state={s} selected={unit ? unit.id : 'core'} onPick={pick} moment={moment} />
            <Rewind units={s.units} onMoment={setMoment} />
          </div>
          <UnitWindow unit={unit} state={s} />
        </div>
        <Sleep sleep={s.sleep} busy={busy} onSleep={() => void act(() => habitat.sleepNow(), '> сон: сводка в потоке')} />
        <LoopStrip state={s} />
        <CardinalMap />
        <div className="hab__keys">
          {s.keys.map((k, i) => (
            <KeyCard key={k.id} k={k} gate={s.exam.gate.each} i={i} twin={k.id === 'llivel' && !!k.model && s.keys.every((o) => o.model === k.model)} />
          ))}
          <ExamCard state={s} busy={busy} onRun={() => void act(() => habitat.examRun(), '> экзамен ключей начат: ответы пойдут в поток')} />
        </div>
        <div className="hab__lower">
          <Codex
            state={s}
            busy={busy}
            onAct={(id, how) => void act(() => habitat.ruleAct({ id, act: how }), how === 'veto' ? '> правило снято из брифа агента' : how === 'pin' ? '> правило закреплено' : '> правило снова на пробе')}
            onRestore={(proposalId) => void act(() => habitat.lessonRestore({ proposalId }), '> урок возвращён: он на пробе')}
            onTests={() =>
              void act(
                () => habitat.ruleTestsRun().then((r) => (r.started ? r : Promise.reject(new Error(r.why)))),
                '> тесты правил начаты: итог появится у каждого правила',
              )
            }
          />
          <Stream state={s} />
        </div>
        <Chronicle />
      </div>
    </div>
  );
}

export default defineUi({
  id: 'habitat',
  title: ru.nav.habitat,
  sigil: 'spade',
  Screen: HabitatScreen,
  commands: () => [{ id: 'habitat.open-exam', title: 'Среда: экзамен ключей', keywords: 'среда ключи экзамен обучение s3x system', run: () => void habitat.examRun().catch((e: unknown) => notify(errorText(e), 'warn')) }],
});
