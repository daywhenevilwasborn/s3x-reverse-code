import { Fragment, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Empty, Tabs } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { formatDateTime, formatTime } from '@renderer/lib/format';
import { FORMS, HABITAT_MODES, KEYS, KEY_TITLE, MODE_TITLE, RULE_STATUS_TITLE, type ExamScore, type FormCheck, type FormId, type FormScore, type HabitatKey, type HabitatLesson, type HabitatMode, type HabitatRule, type HabitatState, type KeyWordView } from './contract';
import { Count } from './UnitWindow';
import { SigilSvg } from './World';

/** «вчера» or «09.12» over an event's time when it is not from today (local days); nothing for today */
function dayMark(at: string, now: string): string {
  const d = new Date(at);
  const n = new Date(now);
  const day = (x: Date): number => Math.floor((x.getTime() - x.getTimezoneOffset() * 60_000) / 86_400_000);
  const back = day(n) - day(d);
  if (back <= 0) return '';
  if (back === 1) return 'вчера';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const pct = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `${Math.round(v * 100)} %`);

// ---- the mode ----

export function ModeSwitch({ mode, busy, onSet }: { mode: HabitatMode; busy: boolean; onSet: (m: HabitatMode) => void }) {
  return (
    <div className="hab-modes" role="radiogroup" aria-label="Кто решает уроки">
      {HABITAT_MODES.map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} className={cx(mode === m && 'is-on')} disabled={busy} onClick={() => onSet(m)}>
          {MODE_TITLE[m]}
        </button>
      ))}
    </div>
  );
}

// ---- the loop ----

function Node({ i, title, value, sub, hot }: { i: number; title: string; value: number; sub: ReactNode; hot: boolean }) {
  return (
    <div className={cx('hab-node', hot && 'is-hot')} style={{ '--i': i } as CSSProperties}>
      <span className="hab-node__title">{title}</span>
      <span className="hab-node__value">
        <Count value={value} />
      </span>
      <span className="hab-node__sub">{sub}</span>
    </div>
  );
}

const Wire = ({ live }: { live: boolean }) => <span className={cx('hab-wire', live && 'is-live')} aria-hidden="true" />;

/** The learning loop of the week as one line: work → outcome → lesson → the two keys → trial → what stayed. */
export function LoopStrip({ state }: { state: HabitatState }) {
  const l = state.loop;
  const kept = l.proven + l.rolled + l.vetoed;
  return (
    <section className="hab-loop" aria-label="Цикл обучения за 7 дней">
      <header className="hab-sec__head">
        <span className="hab-sec__title">ЦИКЛ · 7 ДНЕЙ</span>
        <span className="hab-sec__hint">каждое число — настоящие строки REVERSE; свет бежит там, где цикл живой</span>
      </header>
      <div className="hab-loop__line">
        <Node i={0} title="ЗАДАЧИ" value={l.tasks} sub="с ответом модели" hot={l.tasks > 0} />
        <Wire live={l.tasks > 0} />
        <Node
          i={1}
          title="ИСХОДЫ"
          value={l.useful}
          sub={
            <>
              <i className="hab-dot is-u" />с толком · <i className="hab-dot is-e" />
              {l.empty} · <i className="hab-dot is-f" />
              {l.failed}
            </>
          }
          hot={l.useful > 0}
        />
        <Wire live={l.lessons > 0} />
        <Node i={2} title="УРОКИ" value={l.lessons} sub="рефлектор после сорванных" hot={l.lessons > 0} />
        <Wire live={l.reviewed > 0} />
        <Node i={3} title="ДВА КЛЮЧА" value={l.reviewed} sub={`да ${l.accepted} · нет ${l.rejected} · спор ${l.split}`} hot={l.reviewed > 0} />
        <Wire live={l.trials > 0} />
        <Node i={4} title="ПРОБА" value={l.trials} sub={`страж смотрит ${5} задач`} hot={l.trials > 0} />
        <Wire live={kept > 0} />
        <Node i={5} title="ИТОГ" value={l.proven} sub={`закреплено · откат ${l.rolled} · снято тобой ${l.vetoed}`} hot={l.proven > 0} />
      </div>
    </section>
  );
}

// ---- the keys ----

function Gauge({ value, gate, label }: { value: number | null; gate: number; label: string }) {
  return (
    <div className="hab-gauge" role="img" aria-label={`${label}: ${pct(value)}, порог ${pct(gate)}`}>
      <span className="hab-gauge__track">
        <span className={cx('hab-gauge__fill', value !== null && value >= gate && 'is-pass')} style={{ '--fill': `${Math.round((value ?? 0) * 100)}%` } as CSSProperties} />
        <span className="hab-gauge__gate" style={{ '--gate': `${Math.round(gate * 100)}%` } as CSSProperties} />
      </span>
      <span className="hab-gauge__label">{label}</span>
      <span className="hab-gauge__value">{pct(value)}</span>
    </div>
  );
}

export function KeyCard({ k, gate, i, twin = false }: { k: HabitatKey; gate: number; i: number; twin?: boolean }) {
  return (
    <section className="hab-key" style={{ '--i': i } as CSSProperties} aria-label={k.title}>
      <header className="hab-key__head">
        <svg className="hab-key__sigil" viewBox="-12 -12 24 24" aria-hidden="true">
          <SigilSvg seed={`key:${k.id}`} cell={4} />
        </svg>
        <span className="hab-key__title">{k.title.toUpperCase()}</span>
        <span className="hab-key__model" title="модель, что ответила последней">
          {k.model ?? 'ещё не отвечал'}
        </span>
      </header>
      <p className="hab-key__about">{k.about}</p>
      {twin && (
        <p className="hab-key__warn">
          отвечает той же моделью, что Ключ Глаза: другой семьи моделей среди готовых движков сейчас нет. Взгляд у ключей разный, но независимость слабее, пока не вернётся второй движок.
        </p>
      )}
      <div className="hab-key__nums">
        <span>
          <b>
            <Count value={k.reviewed} />
          </b>
          уроков
        </span>
        <span>
          <b>
            <Count value={k.accepts} />
          </b>
          «да»
        </span>
        <span>
          <b>
            <Count value={k.rejects} />
          </b>
          «нет»
        </span>
        <span title="уроки, которые потом решал ты: совпал со мной / нет">
          <b>
            {k.withOwner}/{k.withOwner + k.againstOwner}
          </b>
          как ты
        </span>
      </div>
      <Gauge value={k.exam?.agree ?? null} gate={gate} label="на экзамене угадал" />
      {k.exam && <span className="hab-key__brier">Брайер {k.exam.brier === null ? '—' : k.exam.brier.toFixed(2)} · вопросов {k.exam.n} (0 — точно, 0,25 — монетка)</span>}
      <div className="hab-key__recent">
        <span className="hab-key__recenthead">ПОСЛЕДНИЕ СЛОВА</span>
        {k.recent.length === 0 ? (
          <span className="hab-key__quiet">уроков ещё не смотрел</span>
        ) : (
          <ul>
            {k.recent.map((r, j) => (
              <li key={`${r.at}:${j}`} title={r.reason || undefined} style={{ '--i': j } as CSSProperties}>
                <span className={cx('hab-word', r.verdict === 'accept' ? 'is-yes' : 'is-no')}>
                  {r.verdict === 'accept' ? 'да' : 'нет'}
                  {r.p !== null ? ` ${Math.round(r.p * 100)}` : ''}
                </span>
                <span className="hab-key__lesson">{r.title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Spark({ points }: { points: { pair: number | null }[] }) {
  const vals = points.map((p) => p.pair).filter((v): v is number => v !== null);
  if (vals.length < 2) return null;
  const w = 160;
  const h = 34;
  const xs = (i: number): number => (i / (vals.length - 1)) * w;
  const ys = (v: number): number => h - v * h;
  return (
    <svg className="hab-spark" viewBox={`-2 -2 ${w + 4} ${h + 4}`} role="img" aria-label={`экзамены по неделям: ${vals.map((v) => pct(v)).join(', ')}`}>
      <line className="hab-spark__gate" x1={0} x2={w} y1={ys(0.8)} y2={ys(0.8)} />
      <polyline className="hab-spark__line" points={vals.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join(' ')} />
      {vals.map((v, i) => (
        <circle key={i} className="hab-spark__dot" cx={xs(i)} cy={ys(v)} r={2.2} />
      ))}
    </svg>
  );
}

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className={cx('hab-check', ok ? 'is-ok' : 'is-no')}>
      <span aria-hidden="true">{ok ? '◆' : '◇'}</span>
      {children}
    </li>
  );
}

/** Which way the keys err, in a word. */
function examLean(yes: [number, number], no: [number, number]): string {
  if (!yes[1] || !no[1]) return '';
  const d = yes[0] / yes[1] - no[0] / no[1];
  if (Math.abs(d) < 0.2) return 'Ошибаются в обе стороны поровну.';
  return d < 0 ? 'Они строже тебя: держат то, что ты отпускаешь.' : 'Они мягче тебя: пропускают то, что ты снимаешь.';
}

const FORM_TITLE: Record<FormId, string> = { order: 'другой порядок списков', longer: 'длиннее, смысл тот же', rough: 'с опечатками' };

/** Whether the look of a lesson moves the keys more than their own noise does. */
function FormsLine({ forms }: { forms: FormCheck | null }) {
  if (!forms) return <p className="hab-exam__set">Смотрят ли ключи на вид текста, ещё не проверено: те же уроки в другом виде пойдут вслед за следующим экзаменом.</p>;
  const sum = (list: readonly FormScore[]): { n: number; flips: number } => ({ n: list.reduce((s, x) => s + x.n, 0), flips: list.reduce((s, x) => s + x.flips, 0) });
  const both = (form: FormId): { n: number; flips: number } => sum(KEYS.map((k) => forms.forms[k][form]));
  const all = sum(FORMS.map(both).map((x) => ({ ...x, shift: null })));
  const again = sum(KEYS.map((k) => forms.again[k]));
  return (
    <p className="hab-exam__set" title="Решённые уроки, каждый спрошен дважды: как был и в другом виде. Вид меняет код, смысл остаётся. Рядом собственный шум ключей: тот же вопрос без правок в следующий раз.">
      Тот же урок в другом виде, вердикт сменился:{' '}
      {FORMS.map((f) => (
        <Fragment key={f}>
          {FORM_TITLE[f]} {both(f).flips} из {both(f).n}
          {f === 'rough' ? '. ' : ' · '}
        </Fragment>
      ))}
      {again.n === 0
        ? 'Собственный шум ключей станет виден со второго раза.'
        : all.flips / Math.max(1, all.n) - again.flips / again.n >= 0.15
          ? 'Вид текста их сбивает.'
          : 'Сильнее собственного шума вид их не сбивает.'}
      {again.n > 0 && (
        <>
          {' '}
          Без правок: {again.flips} из {again.n}.
        </>
      )}
    </p>
  );
}

/** The pair's score of the last finished exam, kept in the history when the newest run is still going or failed. */
function lastPair(state: HabitatState): ExamScore | null {
  const h = state.exam.history.at(-1);
  if (!h) return null;
  return { n: h.n, agree: h.pair, brier: h.brier };
}

export function ExamCard({ state, busy, onRun }: { state: HabitatState; busy: boolean; onRun: () => void }) {
  const e = state.exam;
  const run = e.latest;
  // the last finished run decides: a run going on now or one that found no engine does not wipe its numbers
  const done = run?.status === 'done' ? run.summary : null;
  const last = done ?? (state.keys[0]?.exam ? { pair: lastPair(state) } : null);
  const pair: ExamScore | null = last?.pair ?? null;
  const running = run?.status === 'running';
  const each = state.keys.every((k) => (k.exam?.agree ?? 0) >= e.gate.each);
  return (
    <section className="hab-exam" aria-label="Экзамен ключей">
      <header className="hab-sec__head">
        <span className="hab-sec__title">ЭКЗАМЕН КЛЮЧЕЙ</span>
        <Button small busy={busy || running} disabled={running} onClick={onRun}>
          {running ? 'идёт…' : 'экзамен сейчас'}
        </Button>
      </header>
      <div className="hab-exam__top">
        <span className="hab-exam__big">{pct(pair?.agree)}</span>
        <span className="hab-exam__what">
          пара угадала прошлых решений
          <br />
          {pair ? `вопросов ${pair.n} · Брайер ${pair.brier === null ? '—' : pair.brier.toFixed(2)}` : 'экзамена ещё не было'}
        </span>
        <Spark points={e.history} />
      </div>
      {pair?.yes && pair.no && (
        <p className="hab-exam__set" title="Каппа — согласие сверх случайного: 0 — как монетка, 1 — всегда. На двух десятках вопросов она шумная.">
          Твоё «да» узнали {pair.yes[0]} из {pair.yes[1]}, твоё «нет» {pair.no[0]} из {pair.no[1]}
          {pair.kappa === null || pair.kappa === undefined ? '' : ` · каппа ${pair.kappa.toFixed(2)}`}. {examLean(pair.yes, pair.no)}
        </p>
      )}
      <FormsLine forms={e.forms} />
      {running && run && (
        <div className="hab-exam__progress" role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
          <span style={{ '--fill': `${run.total ? Math.round((run.done / run.total) * 100) : 0}%` } as CSSProperties} />
          <em>
            ответов {run.done} из {run.total}
          </em>
        </div>
      )}
      <p className="hab-exam__set">
        Вопросы — настоящие прошлые решения, выбраны один раз и не меняются: писем {e.items.letter} (отпущено или снято), твоих оценок задач {e.items.task}. Каждый ключ отвечает вслепую.
      </p>
      <ul className="hab-exam__gate">
        <Check ok={(pair?.n ?? 0) >= e.gate.items}>вопросов с ответом обоих ключей не меньше {e.gate.items}</Check>
        <Check ok={(pair?.agree ?? 0) >= e.gate.pair}>пара угадывает не меньше {pct(e.gate.pair)}</Check>
        <Check ok={pair !== null && each}>каждый ключ не меньше {pct(e.gate.each)}</Check>
        <Check ok={state.overrides14 < e.gate.overrides}>
          твоих поправок ключей за 14 дней меньше {e.gate.overrides} (сейчас {state.overrides14})
        </Check>
      </ul>
      <p className={cx('hab-exam__verdict', state.autonomy.on ? 'is-on' : 'is-off')}>{state.autonomy.on ? `Ключи решают уроки сами: ${state.autonomy.why}.` : `Пока ключи только сортируют, решаешь ты: ${state.autonomy.why}.`}</p>
    </section>
  );
}

// ---- the codex: rules and lessons ----

function Words({ words }: { words: readonly KeyWordView[] }) {
  if (words.length === 0) return <span className="hab-words hab-words--none">ключи ещё не смотрели</span>;
  return (
    <span className="hab-words">
      {words.map((w) => (
        <span key={w.key} className={cx('hab-word', w.verdict === 'accept' ? 'is-yes' : 'is-no')} title={`${KEY_TITLE[w.key]} (${w.model || 'модель —'}): ${w.reason || 'без пояснения'}`}>
          {w.key === 'llivel' ? 'Л' : 'Г'} {w.verdict === 'accept' ? 'да' : 'нет'} {Math.round(w.p * 100)}
        </span>
      ))}
    </span>
  );
}

function TrialDots({ runs }: { runs: number }) {
  return (
    <span className="hab-trialdots" role="img" aria-label={`задач на пробе: ${Math.min(runs, 5)} из 5`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} className={cx(i < runs && 'is-on')} />
      ))}
    </span>
  );
}

function RuleRow({ r, onAct, busy }: { r: HabitatRule; onAct: (id: number, act: 'veto' | 'pin' | 'retry') => void; busy: boolean }) {
  const rate = r.runs ? r.useful / r.runs : null;
  const base = r.base.runs >= 3 ? r.base.useful / r.base.runs : null;
  return (
    <li className={cx('hab-rule', `is-${r.status}`)}>
      <div className="hab-rule__top">
        <span className="hab-rule__status">{r.status === 'trial' && r.decidedBy === 'guard' ? 'под вопросом' : RULE_STATUS_TITLE[r.status]}</span>
        <span className="hab-rule__agent">{r.agent}</span>
        <Words words={r.words} />
        <span className="hab-rule__by">{r.source === 'owner' ? 'твоё' : 'от ключей'}</span>
      </div>
      <p className="hab-rule__text">{r.text}</p>
      <div className="hab-rule__meta">
        {r.status === 'trial' && <TrialDots runs={r.runs} />}
        <span>
          {r.runs ? `после правила ${r.useful}/${r.runs} с толком (${pct(rate)})` : 'задач после правила ещё не было'}
          {base !== null ? ` · до него ${pct(base)}` : ''}
          {r.bad ? ` · твоё «плохо» ${r.bad}` : ''}
          {r.repeats ? ` · ошибка повторилась при нём ${r.repeats} из 2` : ''}
        </span>
        {r.note && <span className="hab-rule__note">{r.note}</span>}
        {(r.status === 'trial' || r.status === 'proven') && (
          <span className={cx('hab-rule__test', r.test?.verdict === 'broken' && 'is-bad', (r.test?.verdict === 'holds' || r.test?.verdict === 'quiet') && 'is-ok')} title={r.test?.note || undefined}>
            {r.test ? `тест ${r.test.at.slice(8, 10)}.${r.test.at.slice(5, 7)}: ${r.test.word}` : 'тест ещё не проводился'}
          </span>
        )}
        <span className="hab-rule__acts">
          {(r.status === 'trial' || r.status === 'proven') && (
            <Button small variant="ghost" disabled={busy} onClick={() => onAct(r.id, 'veto')} title="убрать правило из брифа агента">
              снять
            </Button>
          )}
          {r.status === 'trial' && (
            <Button small variant="ghost" disabled={busy} onClick={() => onAct(r.id, 'pin')} title="закрепить без пробы">
              закрепить
            </Button>
          )}
          {(r.status === 'rolled' || r.status === 'vetoed' || r.status === 'idle' || r.status === 'merged' || (r.status === 'trial' && r.decidedBy === 'guard')) && (
            <Button small variant="ghost" disabled={busy} onClick={() => onAct(r.id, 'retry')} title="снова на пробу">
              на пробу
            </Button>
          )}
        </span>
      </div>
    </li>
  );
}

const LESSON_STATE: Record<HabitatLesson['status'], string> = { waiting: 'ждёт', approved: 'принят', dismissed: 'отпущен' };

function LessonRow({ l, onRestore, busy }: { l: HabitatLesson; onRestore: (id: number) => void; busy: boolean }) {
  const who = l.decidedBy === 'keys' ? 'ключами' : l.decidedBy === 'owner' ? 'тобой' : '';
  const pair = l.pair === 'accept' ? 'оба за' : l.pair === 'reject' ? 'оба против' : l.pair === 'split' ? 'спор — решаешь ты' : 'ключи ещё смотрят';
  return (
    <li className={cx('hab-rule', `is-lesson-${l.status}`)}>
      <div className="hab-rule__top">
        <span className="hab-rule__status">
          {LESSON_STATE[l.status]}
          {who ? ` ${who}` : ''}
        </span>
        <span className="hab-rule__agent">{l.agent}</span>
        <Words words={l.words} />
        <span className="hab-rule__by">{pair}</span>
      </div>
      <p className="hab-rule__text">{l.text}</p>
      <div className="hab-rule__meta">
        <span>откуда: {l.why || '—'}</span>
        {l.agreed !== null && <span className="hab-rule__note">{l.agreed ? 'ты решил как ключи' : 'ты решил иначе — ключи учтут'}</span>}
        <span className="hab-rule__acts">
          {l.status === 'dismissed' && l.decidedBy === 'keys' && (
            <Button small variant="ghost" disabled={busy} onClick={() => onRestore(l.proposalId)} title="урок всё-таки нужен: на пробу">
              вернуть
            </Button>
          )}
          {l.status === 'waiting' && <span className="hab-rule__note">решить можно на Алтаре</span>}
        </span>
      </div>
    </li>
  );
}

type CodexTab = 'trial' | 'proven' | 'lessons' | 'out';

export function Codex({
  state,
  busy,
  onAct,
  onRestore,
  onTests,
}: {
  state: HabitatState;
  busy: boolean;
  onAct: (id: number, act: 'veto' | 'pin' | 'retry') => void;
  onRestore: (id: number) => void;
  onTests: () => void;
}) {
  const groups = useMemo(
    () => ({
      trial: state.rules.filter((r) => r.status === 'trial'),
      proven: state.rules.filter((r) => r.status === 'proven'),
      out: state.rules.filter((r) => r.status !== 'trial' && r.status !== 'proven'),
    }),
    [state.rules],
  );
  const [tab, setTab] = useState<CodexTab>(() => (groups.trial.length ? 'trial' : 'lessons'));
  return (
    <section className="hab-codex" aria-label="Свод правил">
      <header className="hab-sec__head">
        <span className="hab-sec__title">СВОД ПРАВИЛ</span>
        <Tabs
          tabs={[
            { id: 'trial' as const, label: 'на пробе', count: groups.trial.length },
            { id: 'proven' as const, label: 'закреплены', count: groups.proven.length },
            { id: 'lessons' as const, label: 'уроки', count: state.lessons.length },
            { id: 'out' as const, label: 'сняты', count: groups.out.length },
          ]}
          value={tab}
          onChange={setTab}
        />
        {groups.trial.length + groups.proven.length > 0 && (
          <Button small variant="ghost" disabled={busy} onClick={onTests} title="прогнать каждое правило на его случае: с правилом и без него">
            прогнать тесты
          </Button>
        )}
      </header>
      <ul className="hab-codex__list" key={tab}>
        {tab === 'lessons'
          ? state.lessons.map((l) => <LessonRow key={l.proposalId} l={l} onRestore={onRestore} busy={busy} />)
          : groups[tab].map((r) => <RuleRow key={r.id} r={r} onAct={onAct} busy={busy} />)}
      </ul>
      {(tab === 'lessons' ? state.lessons.length : groups[tab].length) === 0 && (
        <Empty>
          {tab === 'trial'
            ? 'на пробе пусто: правило появится, когда оба ключа примут урок'
            : tab === 'proven'
              ? 'закреплённых пока нет: страж закрепляет после 5 задач на пробе'
              : tab === 'lessons'
                ? 'уроков за 2 недели нет: рефлектор пишет их после сорванных задач'
                : 'снятых нет'}
        </Empty>
      )}
    </section>
  );
}

// ---- the stream ----

const KIND_GLYPH: Record<string, string> = {
  keys: '◈',
  split: '⇄',
  trial: '◇',
  proven: '◆',
  rolled: '↺',
  dismiss: '◌',
  owner: '♠',
  veto: '✕',
  pin: '◆',
  restore: '↻',
  exam: '▣',
  sleep: '☾',
  mode: '⟡',
};

export function Stream({ state, busy, onSleep }: { state: HabitatState; busy: boolean; onSleep: () => void }) {
  return (
    <section className="hab-stream" aria-label="Поток среды">
      <header className="hab-sec__head">
        <span className="hab-sec__title">ПОТОК</span>
        <Button small variant="ghost" busy={busy} onClick={onSleep} title="ночная сводка сейчас: страж, склейка повторов, отложенные пробы">
          сон сейчас
        </Button>
      </header>
      <div className="hab-sleep">
        <span className="hab-sleep__k">☾ СОН</span>
        <span className="hab-sleep__v">{state.sleep.lastAt ? `${formatDateTime(state.sleep.lastAt)} — ${state.sleep.lines.join('; ')}` : 'ещё не было: каждый день после 3:00'}</span>
      </div>
      {state.events.length === 0 ? (
        <Empty>поток пуст: первые записи появятся, когда ключи посмотрят урок или пройдёт экзамен</Empty>
      ) : (
        <ol className="hab-stream__list">
          {state.events.map((e, i) => (
            <li key={e.id} className={cx('hab-ev', `is-${e.kind}`)} style={{ '--i': Math.min(i, 12) } as CSSProperties}>
              <time className="hab-ev__time" dateTime={e.at} title={formatDateTime(e.at)}>
                {dayMark(e.at, state.now) && <small>{dayMark(e.at, state.now)}</small>}
                {formatTime(e.at)}
              </time>
              <span className="hab-ev__glyph" aria-hidden="true">
                {KIND_GLYPH[e.kind] ?? '·'}
              </span>
              <span className="hab-ev__text">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
