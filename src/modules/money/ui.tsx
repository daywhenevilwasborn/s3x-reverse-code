import { useState } from 'react';
import { Badge, Button, ConfirmButton, Empty, Field, Input, Meter, Modal, NumberInput, Panel, ScreenHeader, Select, Textarea } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { CATEGORIES, moneyContract, type Category, type MoneyItem, type MoneyItemInput, type MonthTotal } from './contract';
import { useChanged } from '@renderer/lib/use-changed';

const money = api(moneyContract);

const usd = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`);
const amt = (n: number, cur: string): string => `${n.toFixed(2)} ${cur}`;
const CAT: Record<Category, string> = { ai: 'ИИ', mail: 'почта', tools: 'инструменты', domain: 'домен', work: 'работа', other: 'прочее' };
const PERIOD = { month: 'в месяц', year: 'в год', once: 'разово' } as const;
const short = (iso: string): string => new Date(iso).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const kTok = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

const blank = (today: string): MoneyItemInput => ({ kind: 'expense', name: '', amount: 0, currency: 'PLN', period: 'month', startOn: today, priceChangeOn: null, after: null, endOn: null, category: 'other', notes: '' });
const toInput = (i: MoneyItem): MoneyItemInput => ({ kind: i.kind, name: i.name, amount: i.amount, currency: i.currency, period: i.period, startOn: i.startOn, priceChangeOn: i.priceChangeOn, after: i.after, endOn: i.endOn, category: i.category, notes: i.notes });

function ItemModal({ open, item, today, onClose }: { open: boolean; item: MoneyItem | null; today: string; onClose: () => void }) {
  const [f, setF] = useState<MoneyItemInput>(blank(today));
  // opening the modal (or another item, or a new day) fills the form again
  const opened = useChanged(open ? (item ?? 'new') : null, true);
  const dayChanged = useChanged(today);
  if ((opened || dayChanged) && open) setF(item ? toInput(item) : blank(today));
  if (!open) return null;
  const set = <K extends keyof MoneyItemInput>(k: K, v: MoneyItemInput[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = () =>
    money
      .save({ id: item?.id ?? null, item: f })
      .then(() => {
        notify(ru.common.saved, 'ok');
        onClose();
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  return (
    <Modal open wide title={item ? item.name : 'Новая запись'} onClose={onClose} footer={<Button variant="primary" disabled={!f.name.trim()} onClick={() => void save()}>{ru.common.save}</Button>}>
      <div className="stack">
        <div className="grid-2">
          <Field label="Название">
            <Input value={f.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Тип">
            <Select value={f.kind} options={[{ value: 'expense', label: 'расход' }, { value: 'income', label: 'доход' }]} onChange={(v) => set('kind', v)} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label="Сумма">
            <NumberInput value={f.amount} min={0} step={0.01} onChange={(v) => set('amount', v ?? 0)} />
          </Field>
          <Field label="Валюта (USD, PLN, EUR…)">
            <Input mono value={f.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label="Как часто">
            <Select value={f.period} options={[{ value: 'month', label: 'каждый месяц' }, { value: 'year', label: 'каждый год' }, { value: 'once', label: 'один раз' }]} onChange={(v) => set('period', v)} />
          </Field>
          <Field label="Первое списание (ГГГГ-ММ-ДД)">
            <Input mono value={f.startOn} onChange={(e) => set('startOn', e.target.value)} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label="С какого дня новая цена" hint="вводная цена закончится">
            <Input mono placeholder="—" value={f.priceChangeOn ?? ''} onChange={(e) => set('priceChangeOn', e.target.value.trim() || null)} />
          </Field>
          <Field label="Новая цена">
            <NumberInput value={f.after} min={0} step={0.01} onChange={(v) => set('after', v)} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label="Отменено с (последний день)" hint="пусто = идёт дальше">
            <Input mono placeholder="—" value={f.endOn ?? ''} onChange={(e) => set('endOn', e.target.value.trim() || null)} />
          </Field>
          <Field label="Категория">
            <Select value={f.category} options={CATEGORIES.map((c) => ({ value: c, label: CAT[c] }))} onChange={(v) => set('category', v)} />
          </Field>
        </div>
        <Field label="Заметка">
          <Textarea rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function Month({ title, m }: { title: string; m: MonthTotal }) {
  return (
    <Panel title={`${title} · ${m.key}`}>
      <div className="stack" style={{ gap: 6 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">расход за месяц (план)</span>
          <span className="mono">{usd(m.expenseUsd)}</span>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">уже списано</span>
          <span className="mono">{usd(m.spentUsd)}</span>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">доход{m.projectsUsd ? ` (проекты ${usd(m.projectsUsd)})` : ''}</span>
          <span className="mono">{usd(m.incomeUsd)}</span>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span>итог</span>
          <Badge tone={m.net >= 0 ? 'ok' : 'warn'}>{usd(m.net)}</Badge>
        </div>
        {m.unconverted.length > 0 && <span className="mono warn" style={{ fontSize: 11 }}>нет курса: {m.unconverted.join(', ')}</span>}
      </div>
    </Panel>
  );
}

function MoneyScreen() {
  const q = useQuery(() => money.summary(), [], ['money', 'projects', 'agents']);
  const [editing, setEditing] = useState<MoneyItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const s = q.data;
  const refresh = () => {
    setBusy(true);
    money
      .refreshRates()
      .then((r) => notify(`> курс NBP ${r.onDate}: 1 USD = ${r.pln?.toFixed(2) ?? '—'} zł`, 'ok'))
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(false));
  };

  return (
    <div className="screen">
      <ScreenHeader
        title="Деньги"
        meta={s ? `курс NBP ${s.rates.onDate ?? '—'}: 1 USD = ${s.rates.pln?.toFixed(2) ?? '—'} zł · 1 EUR = ${s.rates.eur ? (1 / s.rates.eur).toFixed(3) : '—'} USD` : '…'}
        actions={
          <div className="row" style={{ gap: 8 }}>
            <Button busy={busy} onClick={refresh}>
              Обновить курс
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              + запись
            </Button>
          </div>
        }
      />
      {!s ? (
        <Empty>{q.error ? errorText(q.error) : '> считаю…'}</Empty>
      ) : (
        <div className="screen__body">
          <div className="stack">
          <div className="grid-2">
            <Month title="Этот месяц" m={s.month} />
            <Month title="Следующий" m={s.nextMonth} />
          </div>

          <Panel title={`Всего ушло${s.spentTotal.from ? ` с ${s.spentTotal.from}` : ''}`}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="dim">{s.spentTotal.charges} списаний · по сегодняшнему курсу</span>
              <span className="mono">{usd(s.spentTotal.usd)}</span>
            </div>
          </Panel>

          <Panel title="Списания в ближайший месяц">
            {s.upcoming.length === 0 ? (
              <Empty>{'> ничего'}</Empty>
            ) : (
              <table className="table">
                <tbody>
                  {s.upcoming.map((u) => (
                    <tr key={`${u.on}${u.name}`}>
                      <td className="mono">{u.on}</td>
                      <td>{u.name}</td>
                      <td className="mono">{amt(u.amount, u.currency)}</td>
                      <td className="mono">{usd(u.usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel title="Подписки, расходы и доходы">
            <table className="table">
              <thead>
                <tr>
                  <th>название</th>
                  <th>цена</th>
                  <th>$ в месяц</th>
                  <th>следующее</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.items.map((i) => (
                  <tr key={i.id} onClick={() => setEditing(i)} style={{ cursor: 'pointer' }} title={i.notes}>
                    <td>
                      <Badge tone={i.kind === 'income' ? 'ok' : 'default'}>{i.kind === 'income' ? 'доход' : CAT[i.category]}</Badge> {i.name}
                    </td>
                    <td className="mono">
                      {amt(i.amount, i.currency)} {PERIOD[i.period]}
                      {i.priceChangeOn && i.after !== null && <span className="dim"> → {amt(i.after, i.currency)} с {i.priceChangeOn}</span>}
                    </td>
                    <td className="mono">{usd(i.monthlyUsd)}</td>
                    <td className="mono">{i.next ? `${i.next.on} · ${usd(i.next.usd)}` : i.endOn ? 'отменено' : '—'}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <ConfirmButton onConfirm={() => void money.remove({ id: i.id }).catch((e: unknown) => notify(errorText(e), 'warn'))}>×</ConfirmButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title="Лимиты Claude (Pro)">
            {s.claude.length === 0 ? (
              <Empty>{'> нет данных: строка состояния Claude Code пишет их в D:\\claude-eye\\usage после первого ответа в сессии'}</Empty>
            ) : (
              <div className="stack">
                {s.claude.map((c) => (
                  <div key={c.account} className="stack" style={{ gap: 4 }}>
                    <span>
                      {c.account === 'eye' ? 'Глаз 𓂀' : c.account === 'llivel' ? 'Лливель ♠' : c.account} <span className="dim mono">· обновлено {c.at ? short(c.at) : '—'}</span>
                    </span>
                    {c.fiveHour && <Meter label={`5 часов · сброс ${short(c.fiveHour.resetsAt)}`} value={c.fiveHour.pct} max={100} />}
                    {c.week && <Meter label={`неделя · сброс ${short(c.week.resetsAt)}`} value={c.week.pct} max={100} />}
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Движки агентов · сегодня и за месяц">
            <table className="table">
              <thead>
                <tr>
                  <th>движок</th>
                  <th>запросы сегодня</th>
                  <th>токены сегодня</th>
                  <th>за месяц</th>
                  <th>состояние</th>
                </tr>
              </thead>
              <tbody>
                {s.engines.map((e) => (
                  <tr key={e.slot} className={e.enabled ? '' : 'dim'}>
                    <td>
                      {e.slot} · {e.name}
                      <div className="mono dim" style={{ fontSize: 11 }}>{e.model}</div>
                    </td>
                    <td>{e.caps.req > 0 ? <Meter label="" value={e.today.req} max={e.caps.req} /> : <span className="mono">{e.today.req}</span>}</td>
                    <td>{e.caps.tokens > 0 ? <Meter label="" value={Math.round(e.today.tokens / 1000)} max={Math.round(e.caps.tokens / 1000)} /> : <span className="mono">{kTok(e.today.tokens)}</span>}</td>
                    <td className="mono">
                      {e.month.req} · {kTok(e.month.tokens)}
                    </td>
                    <td title={e.lastError}>{!e.enabled ? <Badge>выключен</Badge> : e.resting ? <Badge tone="warn">отдыхает до {short(e.resting)}</Badge> : <Badge tone="ok">готов</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mono dim" style={{ fontSize: 11, paddingTop: 8 }}>токены в тысячах; потолки задаются в «Офис агентов → Движки»</div>
          </Panel>

          <Panel title="Направления · затраты и результат за 30 дней">
            <table className="table">
              <thead>
                <tr>
                  <th>направление</th>
                  <th>задач</th>
                  <th>запросы · токены</th>
                  <th>время агентов</th>
                  <th>результат</th>
                  <th>токенов на результат</th>
                </tr>
              </thead>
              <tbody>
                {s.directions.map((d) => (
                  <tr key={d.key} className={d.tasks === 0 && d.results.every((r) => r.value === 0) ? 'dim' : ''}>
                    <td>{d.name}</td>
                    <td className="mono">{d.tasks}</td>
                    <td className="mono">
                      {d.req} · {kTok(d.tokens)}
                    </td>
                    <td className="mono">{d.minutes >= 60 ? `${Math.floor(d.minutes / 60)} ч ${d.minutes % 60} мин` : `${d.minutes} мин`}</td>
                    <td className="mono">{d.results.length ? d.results.map((r) => `${r.label} ${r.value}`).join(' · ') : '—'}</td>
                    <td className="mono">{d.perResult !== null ? kTok(d.perResult) : d.mainLabel ? <span className="dim">пока нет ({d.mainLabel})</span> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mono dim" style={{ fontSize: 11, paddingTop: 8 }}>
              затраты по журналу задач (каждый ответ движка с токенами); время = от старта задачи до итога, не больше часа на задачу. Instagram и ручная работа сюда не попадают.
            </div>
          </Panel>
          </div>
        </div>
      )}
      <ItemModal open={adding || editing !== null} item={editing} today={s?.today ?? ''} onClose={() => { setAdding(false); setEditing(null); }} />
    </div>
  );
}

export default defineUi({ id: 'money', title: ru.nav.money, sigil: 'diamond', Screen: MoneyScreen });
