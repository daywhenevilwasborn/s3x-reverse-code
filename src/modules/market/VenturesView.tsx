import { useState } from 'react';
import { Badge, Button, Empty, Input, Textarea } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { uiLocale } from '@renderer/i18n/language';
import { notify } from '@renderer/store/ui';
import type { DayKey } from '@shared/dates';
import { marketContract, type ChannelTruth, type VentureBoard, type VentureCell, type VentureExperiment, type VentureOpportunity } from './contract';

/**
 * Opportunity → Experiment → Business cell, on the Market screen (23.12). On top, the truth of the two channels as they
 * stand; then the tests under way and the lines of work they gave; then every kind of request the market keeps sending,
 * ranked by demand per competitor, each with what is known, what is not, and the cheapest test of it. The owner's click
 * starts a test; nothing goes out from here.
 */

const market = api(marketContract);

interface FamilyText {
  title: string;
  who: string;
  pain: string;
  unknown: string;
  bet: string;
}

const FAMILY: Record<string, FamilyText> = {
  'human-to-auto': {
    title: 'Работа «для человека», которую можно автоматизировать',
    who: 'фирмы, которые ищут ассистента, оператора чата, продавца, обзвон',
    pain: 'нужен человек на рутину: ответы клиентам, заявки, таблицы',
    unknown: 'заказчик ищет человека: возьмёт ли он автоматизацию вместо него, не знаем; бюджеты маленькие',
    bet: 'Часть тех, кто ищет человека на рутину, заплатит за автоматизацию, которая делает эту рутину сама и стоит меньше месяца работы человека.',
  },
  marketplace: {
    title: 'Интеграции Allegro, BaseLinker, XML',
    who: 'магазины, которые продают на Allegro и берут товары из файлов поставщиков',
    pain: 'товары, цены и остатки переносят руками',
    unknown: 'бюджет назван лишь у немногих заказов',
    bet: 'Магазины на Allegro заплатят за готовый перенос товаров из XML поставщика в черновики объявлений, с ценами и остатками.',
  },
  'ai-seo': {
    title: 'SEO и видимость в ChatGPT',
    who: 'магазины и фирмы, которых не находят в Google и в ответах ИИ',
    pain: 'клиенты ищут, а находят конкурентов',
    unknown: 'результат SEO виден через месяцы: заплатят ли до результата',
    bet: 'Фирмы заплатят за аудит видимости в Google и в ответах ChatGPT с планом правок по фиксированной цене.',
  },
  'ai-in-process': {
    title: 'ИИ внутри процесса фирмы',
    who: 'фирмы, которые хотят поставить ИИ в свою работу: тексты, ответы, документы',
    pain: 'не знают, с чего начать и как не сломать процесс',
    unknown: 'часть заказчиков против работы, сделанной с ИИ; запросы очень разные',
    bet: 'Фирмы заплатят за одну рабочую ИИ-цепочку под их процесс, сданную за неделю, вместо консультаций.',
  },
  shop: {
    title: 'Интернет-магазин',
    who: 'малый бизнес, который хочет продавать онлайн',
    pain: 'магазина нет или старый не продаёт',
    unknown: 'на каждый заказ очень много конкурентов',
    bet: 'Малый бизнес заплатит за быстрый магазин с оплатой и доставкой, если показать готовый пример его отрасли.',
  },
  webapp: {
    title: 'Веб-приложение, панель, CRM',
    who: 'фирмы, у которых процесс живёт в таблицах и письмах',
    pain: 'данные разбросаны, нет одной панели',
    unknown: 'объём часто неясен заранее',
    bet: 'Фирмы с процессом в таблицах заплатят за одну панель под этот процесс, если первый этап маленький и с ценой.',
  },
  automation: {
    title: 'Автоматизация (n8n, Make, Zapier)',
    who: 'фирмы, у которых данные ходят между сервисами руками',
    pain: 'одно и то же копируют из системы в систему',
    unknown: 'многие заказы — починить чужой готовый сценарий',
    bet: 'Фирмы заплатят за сценарий, который убирает одну ручную пересылку данных, с ценой за сценарий.',
  },
  'wp-care': {
    title: 'Правки и уход за WordPress',
    who: 'владельцы сайтов на WordPress',
    pain: 'сломалось, устарело, надо поправить',
    unknown: 'заказы мелкие, конкурентов очень много',
    bet: 'Владельцы сайтов на WordPress заплатят за быстрые правки с ценой за правку и сроком в днях.',
  },
  landing: {
    title: 'Лендинг или сайт-визитка',
    who: 'фирмы и мастера без сайта или со старым',
    pain: 'нужно место, куда вести клиентов',
    unknown: 'здесь больше всего конкурентов на заказ',
    bet: 'Фирмы без сайта заплатят за лендинг, если показать готовый черновик с их данными до оплаты.',
  },
  'ai-assistant': {
    title: 'ИИ-помощник для клиентов',
    who: 'фирмы, которые отвечают клиентам в чате и мессенджерах',
    pain: 'одни и те же вопросы съедают часы',
    unknown: 'прямых заказов мало: спрос прячется в заказах «нужен оператор»',
    bet: 'Фирмы заплатят за помощника, который отвечает на частые вопросы клиентов и передаёт сложные человеку.',
  },
};

const STATUS: Record<VentureOpportunity['status'], string> = { open: 'открыта', testing: 'идёт тест', cell: 'направление', closed: 'закрыта', dismissed: 'не наше' };
const EXP_STATUS: Record<VentureExperiment['status'], string> = { running: 'идёт', confirmed: 'подтверждено', refuted: 'не подтвердилось', stopped: 'остановлен' };
const CHANNEL: Record<ChannelTruth['channel'], string> = { useme: 'Оферты Useme', letters: 'Первые письма' };

const num = (n: number | null): string => (n === null ? '—' : n.toLocaleString(uiLocale()));
const pct = (x: number): string => `${(x * 100).toLocaleString(uiLocale(), { maximumFractionDigits: 1 })} %`;
const day = (iso: string | null): string => (iso ? formatDay(iso.slice(0, 10) as DayKey) : '—');

function useAct(reload: () => void) {
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await f();
      notify(done);
      reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return { busy, act };
}

function Truth({ c }: { c: ChannelTruth }) {
  return (
    <div className={cx('vtruth', c.won === 0 && c.answered === 0 && c.closed > 0 && 'vtruth--cold')}>
      <div className="vtruth__name">{CHANNEL[c.channel]}</div>
      <div className="vtruth__nums">
        <Num v={num(c.tries)} label="отправлено" />
        <Num v={num(c.answered)} label="с ответом" />
        <Num v={num(c.won)} label="с заказом" />
      </div>
      {c.below !== null && (
        <div className="vtruth__note">
          <span>ни одного из</span> <span className="mono">{num(c.closed)}</span>: <span>настоящая доля, скорее всего, ниже</span> <span className="mono">{pct(c.below)}</span>
        </div>
      )}
    </div>
  );
}

function Num({ v, label, sub }: { v: string; label: string; sub?: string }) {
  return (
    <div className="vnum">
      <b className="mono">{v}</b>
      <span>{label}</span>
      {sub && <i>{sub}</i>}
    </div>
  );
}

function Opportunity({ o, onChange }: { o: VentureOpportunity; onChange: () => void }) {
  const f = FAMILY[o.family] ?? { title: o.family, who: '', pain: '', unknown: '', bet: '' };
  const [form, setForm] = useState(false);
  const [bet, setBet] = useState(f.bet);
  const [offers, setOffers] = useState('10');
  const [days, setDays] = useState('21');
  const [hours, setHours] = useState('8');
  const { busy, act } = useAct(onChange);
  const s = o.stats;
  const off = o.status === 'dismissed';
  return (
    <div className={cx('vcard', off && 'vcard--off', o.status === 'testing' && 'vcard--live')}>
      <div className="vcard__head">
        <b>{f.title}</b>
        {o.status !== 'open' && <Badge tone={o.status === 'testing' || o.status === 'cell' ? 'ok' : 'default'}>{STATUS[o.status]}</Badge>}
        {o.few && <Badge tone="warn">мало данных</Badge>}
      </div>
      <div className="vcard__who">
        {f.who}
        {f.pain && <span className="dim"> — {f.pain}</span>}
      </div>
      <div className="vcard__nums">
        <Num v={num(s.perMonth)} label="заказов в месяц" />
        <Num v={s.budget === null ? '—' : `${num(s.budget)} zł`} label="бюджет, середина" sub={s.budgets ? `n = ${s.budgets}` : undefined} />
        <Num v={num(s.competitors)} label="оферт на заказ" />
        <Num v={`${num(s.bids)} / ${num(s.won)}`} label="наших оферт / заказов" />
      </div>
      <div className="vcard__room">
        <span className="dim">спрос на одного конкурента ≈</span> <b className="mono">{num(o.room)} zł</b> <span className="dim">в месяц, грубо</span>
      </div>
      {f.unknown && (
        <div className="vcard__unk">
          <span className="vcard__tag">неизвестно</span> {f.unknown}
        </div>
      )}
      {o.ourBelow !== null && (
        <div className="vcard__unk">
          <span className="vcard__tag">наш опыт</span> <span>закрыто оферт:</span> <span className="mono">{num(s.lost)}</span>, <span>заказов 0; наша доля, скорее всего, ниже</span> <span className="mono">{pct(o.ourBelow)}</span>
        </div>
      )}
      {form && (
        <div className="vcard__form">
          <div className="dim">гипотеза: кто заплатит и за что</div>
          <Textarea rows={3} value={bet} onChange={(e) => setBet(e.target.value)} />
          <div className="vcard__limits">
            <label>
              <span>оферт не больше</span>
              <Input mono value={offers} onChange={(e) => setOffers(e.target.value.replace(/\D/g, ''))} />
            </label>
            <label>
              <span>дней</span>
              <Input mono value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
            </label>
            <label>
              <span>часов моей работы</span>
              <Input mono value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} />
            </label>
          </div>
          <div className="dim vcard__rule">подтвердит только оплаченный заказ; опровергнет тишина на все оферты или конец срока. Оферты уходят, как всегда, после твоего «да».</div>
          <Button
            small
            variant="primary"
            busy={busy}
            disabled={bet.trim().length < 10}
            onClick={() =>
              void act(async () => {
                await market.ventureStart({ family: o.family, hypothesis: bet, maxOffers: Number(offers) || 10, maxHours: Number(hours) || 8, days: Number(days) || 21 });
                setForm(false);
              }, '> эксперимент запущен')
            }
          >
            запустить эксперимент
          </Button>
        </div>
      )}
      <div className="vcard__acts">
        {o.status === 'open' && !form && (
          <Button small onClick={() => setForm(true)}>
            проверить спрос
          </Button>
        )}
        {form && (
          <Button small variant="ghost" onClick={() => setForm(false)}>
            не сейчас
          </Button>
        )}
        {o.status === 'open' && (
          <Button small variant="ghost" busy={busy} onClick={() => void act(() => market.ventureDecide({ family: o.family, status: 'dismissed' }), '> отмечено: не наше')}>
            не наше
          </Button>
        )}
        {(o.status === 'dismissed' || o.status === 'closed') && (
          <Button small variant="ghost" busy={busy} onClick={() => void act(() => market.ventureDecide({ family: o.family, status: 'open' }), '> снова открыта')}>
            вернуть
          </Button>
        )}
      </div>
    </div>
  );
}

function Experiment({ e, onChange }: { e: VentureExperiment; onChange: () => void }) {
  const { busy, act } = useAct(onChange);
  const [offer, setOffer] = useState(e.hypothesis);
  const f = FAMILY[e.family];
  const share = Math.min(1, e.offers / Math.max(1, e.maxOffers));
  return (
    <div className={cx('vexp', `vexp--${e.status}`)}>
      <div className="vcard__head">
        <b>{f?.title ?? e.family}</b>
        <Badge tone={e.status === 'confirmed' ? 'ok' : e.status === 'running' ? 'accent' : 'default'}>{EXP_STATUS[e.status]}</Badge>
        <span className="dim mono">
          {day(e.startsOn)} → {day(e.endsOn)}
        </span>
      </div>
      <div className="vexp__bet">{e.hypothesis}</div>
      <div className="vexp__bar" aria-hidden>
        <i style={{ width: `${share * 100}%` }} />
      </div>
      <div className="vexp__nums">
        <span>
          <span className="dim">оферт</span> <b className="mono">{e.offers}</b>
          <span className="dim mono"> / {e.maxOffers}</span>
        </span>
        <span>
          <span className="dim">ответов</span> <b className="mono">{e.answered}</b>
        </span>
        <span>
          <span className="dim">оплачено</span> <b className="mono">{e.won}</b>
        </span>
        <span>
          <span className="dim">часов не больше</span> <b className="mono">{e.maxHours}</b>
        </span>
      </div>
      {e.verdict && <div className={cx('vexp__verdict', e.status === 'confirmed' && 'vexp__verdict--ok')}>{e.verdict}</div>}
      {e.status === 'confirmed' && <Textarea rows={2} value={offer} onChange={(x) => setOffer(x.target.value)} />}
      <div className="vcard__acts">
        {e.status === 'running' && (
          <Button small variant="ghost" busy={busy} onClick={() => void act(() => market.ventureStop({ id: e.id }), '> эксперимент остановлен')}>
            остановить
          </Button>
        )}
        {e.status === 'confirmed' && (
          <Button small variant="primary" busy={busy} onClick={() => void act(() => market.ventureCell({ experimentId: e.id, offer }), '> новое направление')}>
            сделать направлением
          </Button>
        )}
      </div>
    </div>
  );
}

function Cell({ c, onChange }: { c: VentureCell; onChange: () => void }) {
  const { busy, act } = useAct(onChange);
  return (
    <div className={cx('vexp', c.status === 'active' ? 'vexp--confirmed' : 'vexp--stopped')}>
      <div className="vcard__head">
        <b>{FAMILY[c.family]?.title ?? c.family}</b>
        <Badge tone={c.status === 'active' ? 'ok' : 'default'}>{c.status === 'active' ? 'работает' : 'закрыто'}</Badge>
        <span className="dim mono">{formatDateTime(c.createdAt)}</span>
      </div>
      <div className="vexp__bet">{c.offer}</div>
      <div className="vexp__nums">
        <span>
          <span className="dim">цена</span> <b className="mono">{c.price === null ? '—' : `${num(c.price)} zł`}</b>
        </span>
        <span>
          <span className="dim">оферт с начала</span> <b className="mono">{c.offers}</b>
        </span>
        <span>
          <span className="dim">заказов</span> <b className="mono">{c.won}</b>
        </span>
        <span>
          <span className="dim">выручка</span> <b className="mono">{num(c.revenue)} zł</b>
        </span>
      </div>
      {c.status === 'active' && (
        <div className="vcard__acts">
          <Button small variant="ghost" busy={busy} onClick={() => void act(() => market.ventureCellClose({ id: c.id }), '> направление закрыто')}>
            закрыть направление
          </Button>
        </div>
      )}
    </div>
  );
}

function Fresh({ b }: { b: VentureBoard }) {
  return (
    <div className="dim ventures__fresh">
      <span>окно</span> <span className="mono">{b.windowDays}</span>{' '}
      {b.dataUntil ? (
        <>
          <span>дней; заказы Useme прочитаны по</span> <span className="mono">{day(b.dataUntil)}</span>
        </>
      ) : (
        <span>дней; заказов Useme ещё нет: их читает лента заказов</span>
      )}
      {b.wallSince && (
        <>
          {'. '}
          <span>С</span> <span className="mono">{day(b.wallSince)}</span> <span>сайт закрыт для программ: новые заказы видны только через браузер</span>
        </>
      )}
    </div>
  );
}

export function VenturesView() {
  const q = useQuery(() => market.ventures(), [], ['market']);
  const b = q.data;
  if (!b) return <Empty>…</Empty>;
  const live = b.experiments.filter((e) => e.status === 'running' || e.status === 'confirmed');
  const past = b.experiments.filter((e) => e.status === 'refuted' || e.status === 'stopped');
  return (
    <div className="ventures">
      <div className="ventures__truth">
        {b.truth.map((c) => (
          <Truth key={c.channel} c={c} />
        ))}
      </div>
      <Fresh b={b} />

      {(live.length > 0 || b.cells.length > 0) && (
        <section className="ventures__sec">
          <h3 className="ventures__h">эксперименты и направления</h3>
          {b.cells.map((c) => (
            <Cell key={`c${c.id}`} c={c} onChange={q.reload} />
          ))}
          {live.map((e) => (
            <Experiment key={e.id} e={e} onChange={q.reload} />
          ))}
        </section>
      )}

      <section className="ventures__sec">
        <h3 className="ventures__h">возможности: что рынок просит снова и снова</h3>
        <p className="dim ventures__about">Сверху — где на одного конкурента приходится больше спроса. Цифры из заказов Useme и наших оферт; бюджет назван не у всех заказов.</p>
        <div className="ventures__grid">
          {b.opportunities.map((o) => (
            <Opportunity key={o.family} o={o} onChange={q.reload} />
          ))}
        </div>
      </section>

      {past.length > 0 && (
        <section className="ventures__sec">
          <h3 className="ventures__h">проверено и закрыто</h3>
          {past.map((e) => (
            <Experiment key={e.id} e={e} onChange={q.reload} />
          ))}
        </section>
      )}
    </div>
  );
}
