import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cx } from '@renderer/lib/cx';
import { formatDateTime } from '@renderer/lib/format';
import type { HabitatState, HabitatUnit, Outcome } from './contract';
import { bandOf, classCode, unitCode, type Band } from './glyph';
import { SigilSvg } from './World';

/**
 * The window of one unit (the owner's reference: a system window over an object — its id, its class, its durability —
 * glowing in the air). Ours carries the agent's real record in REVERSE's own chrome: the code made from its slug, its
 * pixel sigil, how steady its work is (the share of runs that came to something, as the dispatcher counts it), its
 * class (department and role), the rules it carries and the rhythm of its last runs. The core has the same window
 * for the whole system.
 */
const OUTCOME_TITLE: Record<Outcome, string> = { u: 'с толком', e: 'пусто', f: 'сорвалось' };

/** A number that runs up to its new value (instantly with reduced motion). */
export function useCount(value: number, ms = 650): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const reduced = document.documentElement.dataset['motion'] === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || from.current === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number): void => {
      const k = Math.min(1, (t - start) / ms);
      const eased = 1 - (1 - k) ** 3;
      setShown(Math.round(a + (value - a) * eased));
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      from.current = value;
    };
  }, [value, ms]);
  return shown;
}

export function Count({ value, suffix = '' }: { value: number; suffix?: string }) {
  const n = useCount(value);
  return (
    <>
      {n}
      {suffix}
    </>
  );
}

export function Strip({ strip }: { strip: readonly Outcome[] }) {
  if (strip.length === 0) return <span className="hab-strip hab-strip--empty">нет задач с моделью за 30 дней</span>;
  return (
    <span className="hab-strip" role="img" aria-label={`последние задачи: ${strip.map((o) => OUTCOME_TITLE[o]).join(', ')}`}>
      {strip.map((o, i) => (
        <i key={i} className={`is-${o}`} title={OUTCOME_TITLE[o]} />
      ))}
    </span>
  );
}

function Row({ i, tile, tone, label, sub, fill }: { i: number; tile: ReactNode; tone?: Band | 'chrome'; label: string; sub: ReactNode; fill?: number | null }) {
  return (
    <div className="unitwin__row" style={{ '--i': i } as CSSProperties}>
      <div className={cx('unitwin__tile', tone && `is-${tone}`)}>{tile}</div>
      <div className="unitwin__bar">
        {fill !== undefined && fill !== null && <span className="unitwin__fill" style={{ '--fill': `${Math.round(Math.max(0.02, fill) * 100)}%` } as CSSProperties} />}
        <span className="unitwin__label">{label}</span>
        <span className="unitwin__sub">{sub}</span>
      </div>
    </div>
  );
}

/** The circuit traces along an edge: parallel lines with 45° bends, a pulse of light running along them. */
function Traces({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 180 64" aria-hidden="true">
      {[0, 6, 12, 18].map((o) => {
        const d = `M0 ${40 + o} H${54 - o} L${82 - o} ${12 + o} H180`;
        return (
          <g key={o}>
            <path className="unitwin__trace" d={d} />
            <path className="unitwin__trace unitwin__trace--pulse" d={d} style={{ '--o': `${o * 90}ms` } as CSSProperties} />
          </g>
        );
      })}
    </svg>
  );
}

const DOTS = Array.from({ length: 36 }, (_, i) => i);

function Portrait({ seed, band, n = 7 }: { seed: string; band: Band | 'chrome'; n?: number }) {
  return (
    <svg className={cx('unitwin__portrait', `is-${band}`)} viewBox="-50 -50 100 100" aria-hidden="true">
      {DOTS.map((i) => {
        // a ring of dots, broken like the reference's arc: a gap on the lower left
        const a = (i / DOTS.length) * Math.PI * 2 - Math.PI / 2;
        if (i > 21 && i < 27) return null;
        return <rect key={i} className="unitwin__dot" x={Math.cos(a) * 42 - 1.3} y={Math.sin(a) * 42 - 1.3} width={2.6} height={i % 3 === 0 ? 5 : 2.6} transform={`rotate(${(a * 180) / Math.PI + 90} ${Math.cos(a) * 42} ${Math.sin(a) * 42})`} />;
      })}
      <circle className="unitwin__ring" r={34} />
      <SigilSvg seed={seed} n={n} cell={6.4} className="unitwin__sigil" />
    </svg>
  );
}

function deptTitle(state: HabitatState, id: string): string {
  return state.departments.find((d) => d.id === id)?.title ?? id;
}

function UnitBody({ u, state }: { u: HabitatUnit; state: HabitatState }) {
  const band = bandOf(u.stability);
  const dept = deptTitle(state, u.department);
  const code = unitCode(u.slug, u.id);
  return (
    <>
      <div className="unitwin__type">
        <span className="unitwin__typeicon" aria-hidden="true">
          ◇
        </span>
        ТИП: АГЕНТ / {dept.toUpperCase()}
      </div>
      <div className="unitwin__body" key={u.id}>
        <div className="unitwin__id">
          <span className="unitwin__idlabel">UNIT ID:</span>
          <span className="unitwin__code" style={{ '--n': code.length + 2 } as CSSProperties}>
            [{code}]
          </span>
          <Portrait seed={u.slug} band={band} />
          <span className="unitwin__name">{u.name}</span>
          <span className="unitwin__model">{u.model ? `модель: ${u.model}` : 'модель: —'}</span>
        </div>
        <div className="unitwin__rows">
          <Row
            i={0}
            tone={band}
            tile={
              u.runs14 ? (
                <span className="unitwin__frac">
                  <b>
                    <Count value={u.useful14} />
                  </b>
                  <b>
                    <Count value={u.runs14} />
                  </b>
                </span>
              ) : (
                <span className="unitwin__big">—</span>
              )
            }
            label="УСТОЙЧИВОСТЬ"
            fill={u.stability}
            sub={u.stability === null ? `задач за 14 дней: ${u.runs14} — мало, чтобы судить` : `с толком ${Math.round(u.stability * 100)}\u202f% · пусто ${u.empty14} · сорвалось ${u.failed14}${u.bad14 ? ` · твоё «плохо» ${u.bad14}` : ''}`}
          />
          <Row i={1} tone="chrome" tile={<span className="unitwin__big unitwin__big--word">{classCode(dept)}</span>} label={`КЛАСС · ${dept.toUpperCase()}`} sub={u.role || '—'} />
          <Row
            i={2}
            tone={u.rules.trial ? 'mid' : 'chrome'}
            tile={
              <span className="unitwin__big">
                <Count value={u.rules.proven} />
                <small>·</small>
                <Count value={u.rules.trial} />
              </span>
            }
            label="ПРАВИЛА"
            sub={`закреплено системой ${u.rules.proven} · на пробе ${u.rules.trial} · твоих поправок ${u.rules.owner}`}
          />
          <Row
            i={3}
            tone={u.running ? 'high' : 'chrome'}
            tile={
              <span className="unitwin__big">
                <Count value={u.runs7} />
              </span>
            }
            label="РИТМ · 7 ДНЕЙ"
            sub={<Strip strip={u.strip} />}
          />
          <Row
            i={4}
            tone={u.bad14 ? 'low' : 'chrome'}
            tile={
              <span className="unitwin__big">
                <Count value={u.bad14} />
              </span>
            }
            label="ТВОИ ОЦЕНКИ · 14 ДНЕЙ"
            sub={u.bad14 ? `«плохо» от тебя: ${u.bad14}; на пробе правила две такие отметки снимают его` : 'ты не ставил «плохо» его задачам'}
          />
        </div>
        <div className="unitwin__foot">
          <p>
            <span className="unitwin__k">{u.running ? 'СЕЙЧАС' : 'ПОКОЙ'}</span>
            {u.running ? u.current : u.lastAt ? `последняя работа ${formatDateTime(u.lastAt)}` : 'ещё не работал с моделью'}
          </p>
          <p>
            <span className="unitwin__k">ПОСЛЕДНИЙ УРОК</span>
            {u.lastLesson ? `${u.lastLesson.text} (${u.lastLesson.state})` : 'уроков не было'}
          </p>
        </div>
      </div>
    </>
  );
}

function CoreBody({ state }: { state: HabitatState }) {
  const useful = state.loop.tasks ? state.loop.useful / state.loop.tasks : null;
  const band = bandOf(useful);
  const proven = state.rules.filter((r) => r.status === 'proven').length;
  const trial = state.rules.filter((r) => r.status === 'trial').length;
  const rolled = state.rules.filter((r) => r.status === 'rolled').length;
  const alive = state.units.filter((u) => u.runs7 > 0).length;
  const exam = state.exam.history.length ? state.exam.history[state.exam.history.length - 1]! : null;
  return (
    <>
      <div className="unitwin__type">
        <span className="unitwin__typeicon" aria-hidden="true">
          ◇
        </span>
        ТИП: СИСТЕМА / ЯДРО
      </div>
      <div className="unitwin__body" key="core">
        <div className="unitwin__id">
          <span className="unitwin__idlabel">UNIT ID:</span>
          <span className="unitwin__code" style={{ '--n': 12 } as CSSProperties}>
            [S3X·CORE]
          </span>
          <Portrait seed="S3X://SYSTEM" band="chrome" />
          <span className="unitwin__name">S3X://SYSTEM</span>
          <span className="unitwin__model">{state.resting ?? (state.phase === 'night' ? 'ночь: после 3:00 — сон' : 'бодрствует')}</span>
        </div>
        <div className="unitwin__rows">
          <Row
            i={0}
            tone={band}
            tile={
              state.loop.tasks ? (
                <span className="unitwin__frac">
                  <b>
                    <Count value={state.loop.useful} />
                  </b>
                  <b>
                    <Count value={state.loop.tasks} />
                  </b>
                </span>
              ) : (
                <span className="unitwin__big">—</span>
              )
            }
            label="УСТОЙЧИВОСТЬ"
            fill={useful}
            sub={useful === null ? 'задач с моделью за 7 дней не было' : `с толком ${Math.round(useful * 100)}\u202f% задач за 7 дней · пусто ${state.loop.empty} · сорвалось ${state.loop.failed}`}
          />
          <Row i={1} tone="chrome" tile={<span className="unitwin__big unitwin__big--word">ЯДРО</span>} label="КЛАСС · S3X://SYSTEM" sub={`единиц ${state.units.length}, живы за неделю ${alive}, отделов ${state.departments.length}`} />
          <Row
            i={2}
            tone={trial ? 'mid' : 'chrome'}
            tile={
              <span className="unitwin__big">
                <Count value={proven} />
                <small>·</small>
                <Count value={trial} />
              </span>
            }
            label="ПРАВИЛА"
            sub={`закреплено ${proven} · на пробе ${trial} · откатов стража ${rolled}`}
          />
          <Row
            i={3}
            tone={state.autonomy.on && state.mode === 'auto' ? 'high' : 'mid'}
            tile={<span className="unitwin__big unitwin__big--word">{state.mode === 'auto' && state.autonomy.on ? 'САМИ' : state.mode === 'off' ? 'ВЫКЛ' : 'УЧАТ'}</span>}
            label="КЛЮЧИ"
            sub={state.mode === 'off' ? 'цикл выключен: уроки ждут тебя на Алтаре' : state.autonomy.why}
          />
          <Row
            i={4}
            tone={exam && exam.pair !== null ? (exam.pair >= state.exam.gate.pair ? 'high' : 'mid') : 'none'}
            tile={
              <span className="unitwin__big">
                {exam && exam.pair !== null ? (
                  <>
                    <Count value={Math.round(exam.pair * 100)} />
                    <small>%</small>
                  </>
                ) : (
                  '—'
                )}
              </span>
            }
            label="ЭКЗАМЕН КЛЮЧЕЙ"
            fill={exam?.pair ?? null}
            sub={
              exam
                ? `пара угадала ${exam.pair === null ? '—' : `${Math.round(exam.pair * 100)} %`} из ${exam.n} прошлых решений · Брайер ${exam.brier === null ? '—' : exam.brier.toFixed(2)}`
                : `экзамена ещё не было · вопросов готово: писем ${state.exam.items.letter}, задач ${state.exam.items.task}`
            }
          />
        </div>
        <div className="unitwin__foot">
          <p>
            <span className="unitwin__k">СОН</span>
            {state.sleep.lastAt ? `${formatDateTime(state.sleep.lastAt)} — ${state.sleep.lines.join('; ')}` : 'ещё не спала: первый сон после 3:00'}
          </p>
          <p>
            <span className="unitwin__k">АРХИВ</span>
            {`сырьё ${state.archive.raw} · проверено ${state.archive.checked} · знания ${state.archive.knowledge} · правила ${state.archive.rule}`}
          </p>
        </div>
      </div>
    </>
  );
}

export function UnitWindow({ unit, state }: { unit: HabitatUnit | null; state: HabitatState }) {
  return (
    <section className={cx('unitwin', unit?.running && 'is-live')} aria-label={unit ? `Окно единицы: ${unit.name}` : 'Окно ядра S3X://SYSTEM'}>
      <svg className="unitwin__frame" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon className="unitwin__edge" points="5,0 100,0 100,95 95,100 0,100 0,5" vectorEffect="non-scaling-stroke" />
        <polygon className="unitwin__edge unitwin__edge--inner" points="6.2,1.4 98.6,1.4 98.6,94 94,98.6 1.4,98.6 1.4,6.2" vectorEffect="non-scaling-stroke" />
      </svg>
      <Traces className="unitwin__traces unitwin__traces--tl" />
      <Traces className="unitwin__traces unitwin__traces--br" />
      <span className="unitwin__barcode" aria-hidden="true" />
      {unit ? <UnitBody u={unit} state={state} /> : <CoreBody state={state} />}
    </section>
  );
}
