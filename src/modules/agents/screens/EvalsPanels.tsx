/**
 * The «Оценка» part of the quality screen: the office measuring its own judges. The keys sit the same frozen
 * exam every week, so a line over the runs is a real trend, not a mood; calibration says whether their «70 %» means
 * 70 %; the misses carry the key's own words; each letter check gets a precision from what the reviewers did with it.
 * Colours are the screen's: right = --q-useful, wrong = --q-failed, the pass bar dashed in --dim.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Empty } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { formatDay } from '@renderer/lib/format';
import { toDayKey } from '@shared/dates';
import type { ExamPoint, QualityEvals } from '../cardinal/evals';

const pc = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)} %`);
const day = (iso: string): string => formatDay(toDayKey(new Date(iso)));

/** Accuracy of the pair per run, the pass bar dashed; a new question set starts a new line (runs compare within a set). */
function ExamLine({ exams, bar }: { exams: ExamPoint[]; bar: number }) {
  // drawn in real pixels of its box: a stretched viewBox blew the axis labels up on a narrow window
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={box}>{W > 0 && <ExamLineSvg exams={exams} bar={bar} W={W} />}</div>;
}

function ExamLineSvg({ exams, bar, W }: { exams: ExamPoint[]; bar: number; W: number }) {
  const H = 140;
  const L = 34;
  const R = 10;
  const T = 12;
  const B = 24;
  const x = (i: number): number => (exams.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (exams.length - 1));
  const y = (v: number): number => T + (1 - v) * (H - T - B);
  // one polyline per question set
  const sets: { set: number; pts: [number, number][] }[] = [];
  exams.forEach((e, i) => {
    if (e.pair === null) return;
    const last = sets[sets.length - 1];
    if (!last || last.set !== e.set) sets.push({ set: e.set, pts: [] });
    sets[sets.length - 1]!.pts.push([x(i), y(e.pair)]);
  });
  return (
    <svg className="q-eval__line" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="точность пары ключей по экзаменам">
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line className="q-gridline" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text className="q-axis" x={L - 6} y={y(v) + 4} textAnchor="end">
            {Math.round(v * 100)}
          </text>
        </g>
      ))}
      <line className="q-eval__bar" x1={L} x2={W - R} y1={y(bar)} y2={y(bar)} />
      <text className="q-eval__barlabel" x={L + 4} y={y(bar) - 4}>
        допуск {Math.round(bar * 100)}
      </text>
      {sets.map((s) => (
        <polyline key={s.set} className="q-eval__path" points={s.pts.map((p) => p.join(',')).join(' ')} />
      ))}
      {exams.map((e, i) =>
        e.pair === null ? null : (
          <g key={e.run}>
            <circle className={cx('q-eval__dot', e.pair >= bar ? 'is-good' : 'is-bad')} cx={x(i)} cy={y(e.pair)} r={4.5}>
              <title>{`экзамен №${e.run} (${day(e.at)}, набор ${e.set}): пара ${pc(e.pair)} из ${e.n}, Брайер ${e.brier === null ? '—' : e.brier.toFixed(2)}`}</title>
            </circle>
            <text className="q-axis" x={x(i)} y={H - 6} textAnchor="middle">
              {day(e.at)}
            </text>
          </g>
        ),
      )}
    </svg>
  );
}

/** Reliability diagram: a dot per fifth of the probability scale at (what they said, what was), sized by count. */
function Calibration({ c }: { c: NonNullable<QualityEvals['calibration']> }) {
  const S = 140;
  const P = 18;
  const at = (v: number): number => P + v * (S - 2 * P);
  const max = Math.max(1, ...c.bins.map((b) => b.n));
  return (
    <div className="q-eval__cal">
      <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label="калибровка последнего экзамена">
        <rect className="q-eval__frame" x={P} y={P} width={S - 2 * P} height={S - 2 * P} />
        <line className="q-eval__diag" x1={at(0)} y1={S - at(0)} x2={at(1)} y2={S - at(1)} />
        {c.bins
          .filter((b) => b.n > 0)
          .map((b) => (
            <circle key={b.lo} className={cx('q-eval__dot', Math.abs(b.said - b.was) <= 0.2 ? 'is-good' : 'is-bad')} cx={at(b.said)} cy={S - at(b.was)} r={3 + 5 * Math.sqrt(b.n / max)}>
              <title>{`говорили ~${pc(b.said)} → было «да» ${pc(b.was)} (${b.n})`}</title>
            </circle>
          ))}
        <text className="q-axis" x={S / 2} y={S - 3} textAnchor="middle">
          говорили
        </text>
        <text className="q-axis" x={6} y={S / 2} textAnchor="middle" transform={`rotate(-90 6 ${S / 2})`}>
          было
        </text>
      </svg>
      <div className="q-eval__calrows">
        {c.bins
          .filter((b) => b.n > 0)
          .map((b) => (
            <div key={b.lo} className="q-eval__calrow mono">
              <span>
                {Math.round(b.lo * 100)}–{Math.round(b.hi * 100)}
              </span>
              <span>→ {pc(b.was)}</span>
              <small>{b.n}</small>
            </div>
          ))}
        <p className="q-eval__hint">точки на диагонали: ключи уверены ровно настолько, насколько правы</p>
      </div>
    </div>
  );
}

export function ExamPanel({ e }: { e: QualityEvals }) {
  if (e.exams.length === 0) return <Empty>экзамен ключей ещё не проходили: он идёт сам раз в неделю в «Среде»</Empty>;
  const last = e.exams[e.exams.length - 1]!;
  const prev = [...e.exams].reverse().find((x) => x.run !== last.run && x.set === last.set) ?? null;
  return (
    <div className="q-eval">
      <div className="q-eval__nums">
        <div className="q-eval__num">
          <span>пара ключей</span>
          <b className={cx('mono', last.pair !== null && (last.pair >= e.gate.pair ? 'is-good' : 'is-bad'))}>{pc(last.pair)}</b>
          <small>{prev ? `было ${pc(prev.pair)}` : `из ${last.n} вопросов`}</small>
        </div>
        <div className="q-eval__num">
          <span>Лливель · Глаз</span>
          <b className="mono">
            {pc(last.llivel)} · {pc(last.eye)}
          </b>
          <small>каждому нужно ≥ {Math.round(e.gate.each * 100)}</small>
        </div>
        <div className="q-eval__num">
          <span>Брайер</span>
          <b className="mono">{last.brier === null ? '—' : last.brier.toFixed(2)}</b>
          <small>0 идеально · 0,25 монетка</small>
        </div>
        <div className="q-eval__num">
          <span>без ответа</span>
          <b className={cx('mono', last.silent > 0 && 'is-bad')}>{last.silent}</b>
          <small>из {last.asked * 2} вопросов</small>
        </div>
      </div>
      <div className="q-eval__charts">
        <ExamLine exams={e.exams} bar={e.gate.pair} />
        {e.calibration && <Calibration c={e.calibration} />}
      </div>
    </div>
  );
}

export function MissesPanel({ e }: { e: QualityEvals }) {
  if (!e.calibration) return <Empty>ошибок пока не по чему считать</Empty>;
  if (e.misses.length === 0) return <Empty>в последнем экзамене пара ни разу не ошиблась</Empty>;
  return (
    <div className="q-list">
      {e.misses.map((m, i) => (
        <div key={i} className="q-item">
          <span className="q-item__head mono">
            <span className="q-verdict is-bad">✕</span> {m.domain === 'letter' ? 'письмо' : 'задача'}: сказали «да» на {pc(m.p)}, было «{m.truth ? 'да' : 'нет'}»
          </span>
          {m.reason && <span className="q-item__text">{m.reason}</span>}
        </div>
      ))}
    </div>
  );
}

export function ChecksPanel({ e }: { e: QualityEvals }) {
  return (
    <>
      {e.checks.length === 0 ? (
        <Empty>за период проверки писем никто не подтверждал и не отменял</Empty>
      ) : (
        <div className="q-ranks">
          {e.checks.map((c) => {
            const n = c.upheld + c.overruled;
            return (
              <div key={c.kind} className="q-rank q-rank--prec" title={`${c.kind}: снято с ней ${c.upheld}, отпущено вопреки ей ${c.overruled}`}>
                <span className="q-rank__name">
                  {c.doubtful && <span className="q-eval__warn">сомнительна · </span>}
                  {c.kind}
                </span>
                <span className="q-eval__split">
                  <i className="is-good" style={{ flexGrow: c.upheld }} />
                  <i className="is-bad" style={{ flexGrow: c.overruled }} />
                </span>
                <b className="mono">{pc(c.precision)}</b>
                <small className="mono">{n}</small>
              </div>
            );
          })}
        </div>
      )}
      <p className="q-eval__hint">
        <span className="q-eval__key is-good" /> письмо сняли с этим замечанием (проверка права) · <span className="q-eval__key is-bad" /> отпустили вопреки ему
      </p>
      <div className="q-eval__reviews">
        {e.reviews ? (
          <span className="mono">
            коммиты: Глаз проверил {e.reviews.reviewed}, нашёл что-то в {e.reviews.issues} (ошибки — {e.reviews.bugs}), ждут {e.reviews.waiting}
          </span>
        ) : (
          <span className="mono">коммиты за период не проверялись: проверка Глазом включается в Настройках → REVERSE</span>
        )}
      </div>
    </>
  );
}
