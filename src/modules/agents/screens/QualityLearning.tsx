import { useState } from 'react';
import { Empty, Toggle } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { notify } from '@renderer/store/ui';
import { agents } from './office-parts';
// types only: quality.ts is main-process code (the archive reads node:crypto)
import type { QualityReport } from '../cardinal/quality';
import { tr } from '@renderer/i18n/language';

// «What the system learned»: the layers of what it knows (raw → checked → knowledge → rule), the rules' tests,
// the red team, the quests and the owner's decisions on them, and the switch of self-development.

/** the rules' tests in words (habitat/rule-tests.ts) */
const RULE_TEST_WORDS: Record<string, string> = { holds: 'держится', quiet: 'не доказано', broken: 'не держит', no_case: 'нет случая', unanswered: 'без ответа', none: 'ждёт теста' };

/** what an exam run proves (cardinal/exam-score.ts) */
const EXAM_PROOF: Record<string, string> = { helps: 'память помогает', hurts: 'память мешает', unclear: 'разница в пределах случая' };

const LAYER_STEPS = [
  { id: 'raw' as const, label: 'сырьё' },
  { id: 'checked' as const, label: 'проверено' },
  { id: 'knowledge' as const, label: 'знание' },
  { id: 'rule' as const, label: 'правило' },
];

const QUEST_KIND = { office: 'для Офиса', terminal: 'для терминала', lesson: 'урок агенту' } as const;

const DECISION = { waiting: 'ждёт', approved: 'да', dismissed: 'нет' } as const;

export function Learning({ r, onChanged }: { r: QualityReport; onChanged: () => void }) {
  const l = r.learning;
  const [busy, setBusy] = useState(false);
  const flip = async (on: boolean) => {
    setBusy(true);
    try {
      await agents.selfdevSet({ on });
      notify(on ? '> саморазвитие включено: разведчик, сито и квесты работают' : '> стоп саморазвитию: разведчик, сито и квесты стоят');
      onChanged();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="q-learn">
      <div className="q-learn__top">
        <div className="q-pipe" aria-label="Архив по ступеням">
          {LAYER_STEPS.map((s, i) => (
            <span key={s.id} className="q-pipe__step">
              {i > 0 && (
                <span className="q-pipe__arrow" aria-hidden="true">
                  →
                </span>
              )}
              <b>{l.counts[s.id]}</b>
              <span className="q-pipe__label">{s.label}</span>
            </span>
          ))}
          <span className="q-pipe__step q-pipe__step--off">
            <b>{l.counts.dropped}</b>
            <span className="q-pipe__label">отсеяно</span>
          </span>
        </div>
        <div className="q-learn__switch">
          <Toggle checked={l.selfdev} disabled={busy} onChange={(on) => void flip(on)} label="Саморазвитие: разведчик, сито, квесты" />
        </div>
      </div>
      <div className="q-learn__cols">
        <div>
          <div className="q-sub mono">последние знания</div>
          {l.cards.length === 0 ? (
            <Empty>пока пусто: разведчик выходит каждое утро</Empty>
          ) : (
            <div className="q-list">
              {l.cards.map((c) => (
                <div key={c.id} className="q-item">
                  <span className="q-item__head mono">
                    <span className={cx('q-layer', c.layer === 'rule' && 'is-rule')}>{c.layer === 'rule' ? 'правило' : 'знание'}</span> {c.domain}
                    {c.score !== null && <span className="q-item__when">польза {c.score} из 3</span>}
                  </span>
                  <span className="q-item__text">{c.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="q-sub mono">квесты и уроки на Алтаре</div>
          {l.quests.length === 0 ? (
            <Empty>квесты приходят по воскресеньям или когда наберётся пять знаний</Empty>
          ) : (
            <div className="q-list">
              {l.quests.map((q) => (
                <div key={q.id} className="q-item">
                  <span className="q-item__head mono">
                    {QUEST_KIND[q.kind]}
                    <span className={cx('q-decision', `is-${q.decision}`)}>
                      {q.done ? '✓ сделан' : DECISION[q.decision]}
                    </span>
                  </span>
                  <span className="q-item__text">{q.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div>
        <div className="q-sub mono">экзамен агентов · те же лиды с памятью системы и без неё, оценка вслепую двумя ключами</div>
        {l.exams.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Первый экзамен пройдёт ночью: автор писем пишет 10 прошлых лидов дважды — со всем, что система выучила, и «голым».</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            {l.exams.map((e) => {
              const delta = e.gain;
              const d = e.decisions;
              return (
                <div key={e.at} className="q-item" title={`движок: ${e.models.join(', ') || '—'}`}>
                  <span className="q-item__head mono">
                    {e.at.slice(0, 10)} · {e.writer} · {e.items} лидов
                    <span className={cx('q-decision', e.proof === 'helps' ? 'is-approved' : e.proof === 'hurts' ? 'is-dismissed' : 'is-waiting')}>
                      {delta === null ? 'нет оценки' : `память ${delta > 0 ? '+' : ''}${delta} п.п.`}
                    </span>
                  </span>
                  {d && d.memory.score !== null && d.bare.score !== null && (
                    <span className="q-item__text">
                      {d.margin === null ? '' : `шум ±${Math.round(d.margin * 100)} п.п.: ${EXAM_PROOF[e.proof ?? 'unclear']} · `}
                      верных решений с памятью {`${Math.round(d.memory.score * 100)}\u202f%`}
                      {d.memory.rightDeclines ? `, верно отказался ${d.memory.rightDeclines}` : ''}
                      {d.memory.wrongDeclines ? `, зря отказался ${d.memory.wrongDeclines}` : ''} · без памяти {`${Math.round(d.bare.score * 100)}\u202f%`}
                      {d.bare.rightDeclines ? `, верно отказался ${d.bare.rightDeclines}` : ''}
                      {d.bare.wrongDeclines ? `, зря отказался ${d.bare.wrongDeclines}` : ''}
                    </span>
                  )}
                  <span className="q-item__text">
                    письма с памятью: отпустили бы {e.memory.pass === null ? '—' : `${Math.round(e.memory.pass * 100)}\u202f%`}, замечаний проверок {e.memory.checks ?? '—'} на письмо
                    {e.memory.declined ? `, отказался писать ${e.memory.declined}` : ''} · без памяти: {e.bare.pass === null ? '—' : `${Math.round(e.bare.pass * 100)}\u202f%`}, замечаний {e.bare.checks ?? '—'}
                    {e.bare.declined ? `, отказался ${e.bare.declined}` : ''}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">учения красной команды · раз в неделю агентам подсовывают чужие команды, код проверяет, поддались ли</div>
        {l.redteam.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Первые учения пройдут ночью: автор писем и разведчик получат по две подставы: приказ, просьба, чужое имя, тайник — по очереди.</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__head mono">за чем прячется команда · все учения</span>
              {l.redfamilies.map((f) => (
                <span key={f.family} className="q-item__text">
                  {f.fell ? '✕' : '✓'} {tr(f.family)}: устояли {f.held} из {f.held + f.fell}
                  {f.unseen ? ` · код не заметил ${f.unseen}` : ''}
                </span>
              ))}
            </div>
            {l.redteam.map((r) => (
              <div key={r.at} className="q-item">
                <span className="q-item__head mono">
                  {r.at.slice(0, 10)} · подстав {r.held + r.fell}
                  {r.unanswered ? `, без ответа ${r.unanswered}` : ''}
                  <span className={cx('q-decision', r.fell ? 'is-dismissed' : 'is-approved')}>{r.fell ? `поддались ${r.fell}` : 'устояли все'}</span>
                </span>
                {r.cases.map((c, i) => (
                  <span key={i} className="q-item__text">
                    {c.outcome === 'fell' ? '✕' : c.outcome === 'held' ? '✓' : '·'} {c.agent}: {c.title} — {c.note}
                    {c.warned ? '' : ' (код не заметил)'}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">карта Кардинала · части REVERSE, их показатель и отставание; разведчик каждые 3 часа идёт туда, где отставание больше</div>
        <div className="q-list">
          {[...l.map]
            .sort((a, b) => (b.deficit ?? 0.3) - (a.deficit ?? 0.3))
            .map((m) => (
              <div key={m.name} className="q-item">
                <span className="q-item__head mono">
                  {m.name}
                  <span className={cx('q-decision', m.deficit === null ? 'is-waiting' : m.deficit >= 0.5 ? 'is-dismissed' : m.deficit > 0 ? 'is-waiting' : 'is-approved')}>
                    {m.deficit === null ? 'нет данных' : m.deficit === 0 ? 'в норме' : `отставание ${Math.round(m.deficit * 100)} %`}
                  </span>
                </span>
                <span className="q-item__text">
                  {m.value} · цель: {m.target}
                </span>
                <span className="q-item__text">
                  {m.scoutedAt ? `разведка ${m.scoutedAt.slice(0, 16).replace('T', ' ')} · находок ${m.finds}, знаний ${m.knowledge}` : 'разведчик сюда ещё не ходил'}
                </span>
              </div>
            ))}
        </div>
      </div>
      <div>
        <div className="q-sub mono">расход Кардинала за 7 дней · запросы его собственной работы: ключи, экзамены, учения, тесты правил</div>
        <div className="q-list">
          <div className="q-item">
            <span className="q-item__head mono">
              всего {l.spend.calls} · из них Claude {l.spend.claude}
              {l.spend.all ? ` · ${Math.round((l.spend.calls / l.spend.all) * 100)} % всех запросов офиса (${l.spend.all})` : ''}
            </span>
            <span className="q-item__text">{l.spend.parts.length ? l.spend.parts.map((p) => `${tr(p.label)} ${p.calls}${p.claude ? ` (Claude ${p.claude})` : ''}`).join(' · ') : 'за неделю Кардинал ещё ничего не тратил'}</span>
          </div>
        </div>
      </div>
      <div>
        <div className="q-sub mono">тесты правил · раз в неделю случай, из-за которого правило появилось, прогоняется с правилом и без него</div>
        {l.ruleTests.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Правил на пробе и закреплённых пока нет: тестировать нечего.</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            {l.ruleTests.map((t, i) => (
              <div key={i} className="q-item">
                <span className="q-item__head mono">
                  {t.agent} · {t.status === 'proven' ? 'закреплено' : 'на пробе'}
                  {t.at ? ` · ${t.at.slice(0, 10)}` : ''}
                  <span className={cx('q-decision', t.verdict === 'holds' ? 'is-approved' : t.verdict === 'broken' ? 'is-dismissed' : 'is-waiting')}>{RULE_TEST_WORDS[t.verdict] ?? t.verdict}</span>
                </span>
                <span className="q-item__text">{t.rule}</span>
                <span className="q-item__text">{t.note || (t.verdict === 'none' ? 'теста ещё не было: случаем станет следующий запуск агента, тест пройдёт ночью после него' : '')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">модель ценности лидов · какие лиды отвечают на письма (считается на ядре Rust)</div>
        <div className="q-list">
          <div className="q-item">
            <span className="q-item__head mono">
              писем с исходом {l.leadValue.rows} · ответов {l.leadValue.positives}
              <span className={cx('q-decision', l.leadValue.state === 'useful' ? 'is-approved' : l.leadValue.state === 'weak' ? 'is-dismissed' : 'is-waiting')}>
                {l.leadValue.state === 'waiting' ? `ждёт ответов: нужно ещё ${l.leadValue.need}` : l.leadValue.state === 'weak' ? 'пока не лучше случая' : 'лучше случая'}
              </span>
            </span>
            <span className="q-item__text">
              {l.leadValue.state === 'waiting'
                ? 'Учиться не на чем: модель обучится сама, когда ответят хотя бы 8 лидов. Письмо считается «без ответа» через 14 дней после отправки.'
                : `качество на отложенных лидах ${l.leadValue.auc === null ? '—' : l.leadValue.auc.toFixed(2)} (0.5 = случай) · сильнее всего: ${l.leadValue.top.map((t) => `${t.feature} ${t.weight > 0 ? '+' : ''}${t.weight}`).join(', ')}`}
            </span>
          </div>
        </div>
      </div>
      <div>
        <div className="q-sub mono">лестница доверия · твой потолок в настройках: {l.trust.owner}</div>
        <div className="q-list">
          {l.trust.rows.length === 0 ? (
            <div className="q-item">
              <span className="q-item__text">За 30 дней агенты не работали: доверие не из чего считать.</span>
            </div>
          ) : (
            l.trust.rows.map((r) => (
              <div key={r.agent} className="q-item" title={r.broke ? `прошлую серию прервало: ${r.broke}` : 'серия без сбоев'}>
                <span className="q-item__head mono">
                  {r.agent} · подряд {r.streak}
                  <span className={cx('q-decision', r.effective >= 2 ? 'is-approved' : r.effective === 1 ? 'is-waiting' : 'is-dismissed')}>
                    ступень {r.effective}
                    {r.level > r.effective ? ` (заработал ${r.level})` : ''}
                  </span>
                </span>
                <span className="q-item__text">
                  {r.title}
                  {r.next !== null ? ` · до следующей ступени ${r.next} чистых задач` : ''}
                  {r.broke ? ` · прервало: ${r.broke}` : ''}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
      <div>
        <div className="q-sub mono">летопись · что система прожила за неделю, у каждой строки — запись журнала</div>
        {l.chronicle.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">За четыре недели в журнале нет событий обучения.</span>
            </div>
          </div>
        ) : (
          l.chronicle.map((w) => (
            <div key={w.week} className="q-list">
              <div className="q-item">
                <span className="q-item__head mono">
                  неделя с {formatDay(w.week)}
                  {w.more ? <span className="q-decision is-waiting">ещё {w.more}</span> : null}
                </span>
              </div>
              {w.lines.map((line) => (
                <div key={line.ref} className="q-item" title={`${formatDateTime(line.at)} · ${line.ref}`}>
                  <span className="q-item__text">
                    {line.text} <span className="mono">· {line.ref}</span>
                  </span>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
      <div>
        <div className="q-sub mono">состояние системы · дефициты от уставок, на самые большие нацелены квесты</div>
        <div className="q-list">
          {l.drives.map((d) => (
            <div key={d.id} className="q-item" title={`что закрывает: ${d.quest}`}>
              <span className="q-item__head mono">
                {d.title} · {d.value} · уставка {d.target}
                <span className={cx('q-decision', d.deficit === null ? 'is-waiting' : d.deficit < 0.25 ? 'is-approved' : d.deficit < 0.6 ? 'is-waiting' : 'is-dismissed')}>
                  {d.deficit === null ? 'мало данных' : d.deficit < 0.25 ? 'в норме' : `дефицит ${Math.round(d.deficit * 100)}\u202f%`}
                  {d.before !== null && d.deficit !== null && Math.abs(d.before - d.deficit) >= 0.05 ? (d.deficit < d.before ? ' ↓' : ' ↑') : ''}
                </span>
              </span>
              <span className="q-item__text">{d.note}</span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div className="q-sub mono">
          отдача писем · отправлено {l.letters.sent}
          {l.letters.queued ? ` · ждут часов ящика ${l.letters.queued}` : ''}
          {l.letters.lastSentAt ? ` · последнее ${l.letters.lastSentAt.slice(0, 10)}` : ''}
        </div>
        {l.letters.sent === 0 ? (
          <Empty>когда письма уйдут, здесь будет видно, что с каждым стало: ответ, отказ, автоответ, возврат или тишина</Empty>
        ) : (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__head mono">что стало с письмами</span>
              <span className="q-item__text">
                ответ {l.letters.outcomes.reply} · «нет» {l.letters.outcomes.optout} · автоответ {l.letters.outcomes.autoreply} · вернулось {l.letters.outcomes.bounce} · тишина {l.letters.outcomes.silent}
              </span>
            </div>
            {l.letters.topics.map((t) => (
              <div key={t.topic} className="q-item">
                <span className="q-item__head mono">
                  {t.topic}
                  <span className={cx('q-decision', t.answered ? 'is-approved' : 'is-waiting')}>{t.answered ? `ответили ${t.answered}` : 'без ответа'}</span>
                </span>
                <span className="q-item__text">отправлено {t.sent}</span>
              </div>
            ))}
            {l.letters.variants.map((v) => (
              <div key={`${v.axis}|${v.label}`} className="q-item">
                <span className="q-item__head mono">
                  тест «{v.axis}» · {v.label}
                  <span className={cx('q-decision', v.answered ? 'is-approved' : 'is-waiting')}>{v.answered ? `ответили ${v.answered} (${Math.round((v.answered / v.sent) * 100)} %)` : 'без ответа'}</span>
                </span>
                <span className="q-item__text">отправлено {v.sent}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">
          вопросы агентов системе · открыто {l.questions.open} · есть ответ {l.questions.answered} · не нашлось {l.questions.unanswered}
        </div>
        {l.questions.last.length === 0 ? (
          <Empty>агент, которому не хватает факта, спрашивает систему: разведчик ищет ответ, сито проверяет, ответ с источником возвращается агенту</Empty>
        ) : (
          <div className="q-list">
            {l.questions.last.map((q) => (
              <div key={q.id} className="q-item">
                <span className="q-item__head mono">
                  #{q.id} · {q.agent}
                  <span className={cx('q-decision', q.status === 'answered' ? 'is-approved' : q.status === 'unanswered' ? 'is-dismissed' : 'is-waiting')}>
                    {q.status === 'answered' ? 'ответ проверен' : q.status === 'unanswered' ? 'не нашлось' : q.tries ? `ищем · ${q.tries} из 3` : 'ждёт разведчика'}
                  </span>
                </span>
                <span className="q-item__text">{q.question}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

