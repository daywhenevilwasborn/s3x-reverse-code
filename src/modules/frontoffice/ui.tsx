import { useRef, useState } from 'react';
import { Badge, Button, Chip, Empty, Input, ScreenHeader, Select, Tabs } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { shellContract } from '@shared/contracts/core';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { openBrowser } from '@renderer/components/BrowserPanel';
import { useNav } from '@renderer/store/nav';
import type { ScreenProps } from '@renderer/module-types';
import { agentsContract, type AgentInfo } from '@modules/agents/contract';
import { CallerDesk } from './caller';
import { FO_STATUSES, frontofficeContract, type FoProspect, type FoStatus } from './contract';
import { callSheet, demoUrl, FO_CITIES, FO_NICHES, FO_OFFERS, nicheOf } from './logic';
import { callerPage } from './desk-page';
import { NICHE_NOTES, type NicheNote } from './niches';
import './frontoffice.css';

const fo = api(frontofficeContract);
const agentsApi = api(agentsContract);
// the system clipboard through the main process: the page's own clipboard is refused when the window is not focused
const shell = api(shellContract);

const STATUS: Record<FoStatus, string> = { new: 'новая', call: 'позвонить', callback: 'перезвонить', interested: 'интересно', demo: 'демо отправлено', won: 'клиент', no: 'отказ' };
const SIGNALS: [keyof FoProspect['signals'], string][] = [
  ['h24', '24/7'],
  ['booking', 'запись'],
  ['chat', 'чат'],
  ['schema', 'разметка'],
  ['faq', 'FAQ'],
];

function ProspectRow({ p, onChange }: { p: FoProspect; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const set = async (status: FoStatus) => {
    setBusy(true);
    try {
      await fo.setStatus({ id: p.id, status });
      onChange();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const ai = p.aiAsked === 0 ? <span className="dim">—</span> : <Badge tone={p.aiMentioned === 0 ? 'warn' : p.aiMentioned < p.aiAsked ? 'accent' : 'ok'}>{`${p.aiMentioned}/${p.aiAsked}`}</Badge>;
  return (
    <>
      <tr className={p.status === 'no' ? 'fo__off' : ''}>
        <td>
          <button type="button" className="fo__name" onClick={() => setOpen(!open)} title="открыть разбор">
            {p.name}
          </button>
          <div className="dim fo__sub">
            <a href={p.website} onClick={(e) => (e.preventDefault(), void openBrowser(p.website))}>
              {p.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
            </a>
            {' · '}
            {nicheOf(p.niche)?.ru ?? p.niche}, {p.city}
          </div>
        </td>
        <td className="mono fo__phone">{p.phone}</td>
        <td title="сколько раз ИИ-ассистент назвал эту компанию из всех вопросов">{ai}</td>
        <td className="mono">
          <span className={p.need >= 7 ? 'fo__hot' : ''}>{p.need}</span>
        </td>
        <td className="fo__signals">
          {SIGNALS.map(([k, label]) => (
            <span key={k} className={p.signals[k] ? 'fo__yes' : 'fo__no'}>
              {label}
            </span>
          ))}
          {p.signals.answering && <span className="fo__warn">уже есть служба ответа</span>}
        </td>
        <td>
          <Select<FoStatus> value={p.status} disabled={busy} options={FO_STATUSES.map((s) => ({ value: s, label: STATUS[s] }))} onChange={(s) => void set(s)} />
        </td>
        <td>
          <Button small variant="ghost" busy={busy} onClick={() => void fo.remove({ id: p.id }).then(onChange)} title="убрать из списка">
            ✕
          </Button>
        </td>
      </tr>
      {open && (
        <tr className="fo__detail">
          <td colSpan={7}>
            {p.flag && (
              <div className="fo__flag">
                Агент отметил «не для звонка»: {p.flag}{' '}
                <Button small variant="ghost" onClick={() => void fo.unflag({ id: p.id }).then(onChange)}>
                  вернуть в список
                </Button>
              </div>
            )}
            {p.brief && (
              <div className={`fo__brief fo__brief--${p.briefState || 'none'}`}>
                <div className="dim fo__sub">
                  шпаргалка {p.briefBy ? `· ${p.briefBy === 'fo-coach' ? 'Суфлёр' : p.briefBy}` : ''} · {p.briefState === 'draft' ? 'ждёт проверки' : p.briefState === 'ok' ? 'проверена' : p.briefState === 'bad' ? 'отклонена' : ''}
                </div>
                <div>{p.brief}</div>
                {p.briefState === 'draft' && (
                  <div className="row">
                    <Button small onClick={() => void fo.judgeBrief({ id: p.id, ok: true }).then(onChange)}>
                      ✓ верно
                    </Button>
                    <Button small variant="ghost" onClick={() => setWhy(why === null ? '' : null)}>
                      ✕ ошибка
                    </Button>
                  </div>
                )}
                {p.briefState === 'draft' && why !== null && (
                  <div className="row">
                    <Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="что не так (Суфлёр учится на этом)" />
                    <Button small onClick={() => void fo.judgeBrief({ id: p.id, ok: false, why }).then(() => (setWhy(null), onChange()))}>
                      отклонить
                    </Button>
                  </div>
                )}
              </div>
            )}
            {p.leadId && <div className="dim fo__sub">есть в общих лидах (#{p.leadId}): статусы связаны</div>}
            <div>
              Предлагать: <b>{FO_OFFERS[p.offer.main].ru}</b> — {p.offer.whyRu}; запасное: {FO_OFFERS[p.offer.backup].ru}
            </div>
            {p.gapsRu && <div>Чего не хватает: {p.gapsRu}</div>}
            {p.competitors.length > 0 && <div>ИИ советует вместо них: {p.competitors.join(', ')}</div>}
            <div className="fo__pitch">{p.pitch}</div>
            <div>
              Их демо-ресепшн:{' '}
              <a href={demoUrl(p)} onClick={(e) => (e.preventDefault(), void openBrowser(demoUrl(p)))}>
                открыть
              </a>{' '}
              <Button small variant="ghost" onClick={() => void shell.copyText({ text: demoUrl(p) }).then(() => notify('ссылка на демо скопирована'), (e: unknown) => notify(errorText(e), 'warn'))}>
                копировать ссылку
              </Button>
            </div>
            {p.email && <div className="dim">почта: {p.email}</div>}
          </td>
        </tr>
      )}
    </>
  );
}

function AuditTab({ q }: { q: ReturnType<typeof useBoard> }) {
  const [niche, setNiche] = useState('carpet');
  const [city, setCity] = useState('Tampa');
  const [limit, setLimit] = useState('15');
  const [busy, setBusy] = useState<'' | 'run' | 'ask'>('');
  const [filter, setFilter] = useState<FoStatus | 'all' | 'here'>('here');
  const b = q.data;

  const go = async (what: 'run' | 'ask') => {
    setBusy(what);
    try {
      if (what === 'run') {
        const r = await fo.run({ niche, city, limit: Math.max(3, Math.min(40, Number(limit) || 15)) });
        notify(`ИИ спрошен ${r.asked}×, назвал ${r.recommended.length}; сайтов найдено ${r.found}, добавлено ${r.added}${r.skipped ? `, уже были ${r.skipped}` : ''}${r.errors.length ? ` · ${r.errors[0]}` : ''}`, r.errors.length && !r.added ? 'warn' : undefined);
      } else {
        const r = await fo.ask({ niche, city });
        notify(`ИИ спрошен ${r.asked}×, назвал: ${r.recommended.slice(0, 6).join(', ') || 'никого'}`);
      }
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy('');
    }
  };

  const all = b?.prospects ?? [];
  const rows = all.filter((p) => (filter === 'all' ? true : filter === 'here' ? p.niche === niche && p.city === city : p.status === filter));
  const market = b?.markets.find((m) => m.niche === niche && m.city === city);
  const copy = async () => {
    const list = rows.filter((p) => !p.flag && (p.status === 'new' || p.status === 'call' || p.status === 'callback'));
    if (!list.length) return notify('в списке нет компаний для звонка', 'warn');
    await shell.copyText({ text: callSheet(list) });
    notify(`скопировано для друга: ${list.length}`);
  };
  /** One HTML file for the friend who has no REVERSE: tap-to-call cards, the script, marks and notes kept in his browser. */
  const savePage = () => {
    const list = rows.filter((p) => !p.flag && p.phone && ['new', 'call', 'callback', 'interested', 'demo'].includes(p.status));
    if (!list.length) return notify('в списке нет компаний для звонка', 'warn');
    list.sort((a, b) => a.city.localeCompare(b.city) || a.niche.localeCompare(b.niche) || b.need - a.need);
    const url = URL.createObjectURL(new Blob([callerPage(list, new Date())], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `call-desk-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    notify(`страница для друга: ${list.length} компаний, файл в «Загрузках»`);
  };

  return (
    <>
      <p className="dim fo__about">
          Местные сервисы США (Флорида). ИИ-ассистент с поиском в интернете (Groq) отвечает на вопросы клиента вроде «кого вызвать сегодня ночью»; мы находим компании ниши, читаем их сайты и отмечаем, кого ИИ не называет и чего на сайте нет. Друг звонит по списку, сделка закрывается через Useme. Ничего не отправляется само.
        </p>
        {b && !b.hasEngine && <div className="fo__err">Нет ключа Groq в движках офиса — ревизор ИИ не сможет спросить ассистента.</div>}

        <div className="row row--wrap fo__controls">
          <Select value={niche} options={FO_NICHES.map((n) => ({ value: n.id, label: n.ru }))} onChange={setNiche} />
          <Select value={FO_CITIES.includes(city) ? city : 'Tampa'} options={FO_CITIES.map((c) => ({ value: c, label: c }))} onChange={setCity} />
          <Input className="fo__limit" value={limit} onChange={(e) => setLimit(e.target.value)} title="сколько новых сайтов проверить за раз" />
          <Button variant="primary" busy={busy === 'run'} disabled={!!busy} onClick={() => void go('run')}>
            Полный круг
          </Button>
          <Button busy={busy === 'ask'} disabled={!!busy} onClick={() => void go('ask')}>
            Спросить ИИ заново
          </Button>
          <Button variant="ghost" onClick={() => void copy()}>
            Скопировать для друга
          </Button>
          <Button variant="ghost" onClick={savePage} title="Один файл: карточки с номерами, по которым можно нажать, сценарий и отметки. Перешли другу, он откроет на телефоне или компьютере">
            Страница для друга
          </Button>
        </div>
        {busy === 'run' && <div className="dim fo__sub">Идёт круг: 3 вопроса ассистенту, 3 поиска, чтение сайтов — около минуты.</div>}

        {market && (
          <div className="fo__market">
            <div className="dim fo__sub">ИИ отвечал {formatDateTime(market.at)}</div>
            {market.answers.map((a) => (
              <div key={a.prompt} className="fo__answer">
                <div className="fo__q">«{a.prompt}»</div>
                <div>{a.names.length ? a.names.join(' · ') : <span className="dim">никого не назвал по имени</span>}</div>
                {a.sources.length > 0 && (
                  <div className="dim fo__sub">
                    источники:{' '}
                    {a.sources.slice(0, 5).map((s, i) => (
                      <a key={s.url} href={s.url} onClick={(e) => (e.preventDefault(), void openBrowser(s.url))}>
                        {i ? ' · ' : ''}
                        {s.title.slice(0, 40) || s.url}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="row row--wrap fo__filters">
          <Chip active={filter === 'here'} onClick={() => setFilter('here')} count={all.filter((p) => p.niche === niche && p.city === city).length}>
            эта ниша и город
          </Chip>
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={all.length}>
            все
          </Chip>
          {FO_STATUSES.filter((s) => s !== 'new').map((s) => (
            <Chip key={s} active={filter === s} onClick={() => setFilter(s)} count={b?.counts[s] ?? 0}>
              {STATUS[s]}
            </Chip>
          ))}
        </div>

        {!b ? (
          <Empty>{ru.common.loading}</Empty>
        ) : !rows.length ? (
          <Empty>Пока пусто: выбери нишу и город и нажми «Полный круг».</Empty>
        ) : (
          <div className="fo__wrap">
            <table className="fo__table">
              <thead>
                <tr>
                  <th>Компания</th>
                  <th>Телефон</th>
                  <th>ИИ назвал</th>
                  <th>Нужда</th>
                  <th>На сайте</th>
                  <th>Статус</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <ProspectRow key={p.id} p={p} onChange={q.reload} />
                ))}
              </tbody>
            </table>
          </div>
        )}
    </>
  );
}

const useBoard = () => useQuery(() => fo.board(), [], ['frontoffice', 'agents']);

/**
 * The online caller's desk: the friend's link and the last exchange. REVERSE pushes the list and takes his marks
 * every 3 minutes by itself; the button only does it now.
 */
function OnlineDesk({ onChange }: { onChange: () => void }) {
  const q = useQuery(() => fo.deskState(), [], ['frontoffice']);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  if (!d) return null;
  const now = async () => {
    setBusy(true);
    try {
      const r = await fo.deskSync();
      if (r.lastError) notify(r.lastError, 'warn');
      else notify(`кабинет: список ${r.pushed}, отметок друга принято всего ${r.took}`);
      q.reload();
      onChange();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  if (!d.configured)
    return (
      <div className="fo__deskline dim">
        Кабинет друга онлайн ({d.url}) не подключён: нужен секрет кабинета в Настройках → Ключи (тот же, что DESK_SECRET на Cloudflare).
      </div>
    );
  return (
    <div className="fo__deskline">
      <span>
        Кабинет друга онлайн · {d.lastAt ? `обмен ${formatDateTime(d.lastAt)}` : 'ещё не было обмена'} · в списке {d.pushed} · отметок принято {d.took}
        {d.lastError && <span className="fo__err"> · {d.lastError}</span>}
      </span>
      <Button small onClick={() => void shell.copyText({ text: d.link }).then(() => notify('ссылка для друга скопирована: отправь её ему одну, лично'), (e: unknown) => notify(errorText(e), 'warn'))}>
        ссылка для друга
      </Button>
      <Button small variant="ghost" busy={busy} onClick={() => void now()}>
        обменяться сейчас
      </Button>
    </div>
  );
}

const BUSY_TEXT = (a: AgentInfo): string => {
  // `open` counts the waiting tasks too: they are not in the queue
  const queued = a.open - a.waiting - a.running;
  return a.running ? 'работает' : queued > 0 ? `в очереди ${queued}` : a.waitingOwner ? `ждёт «да» ${a.waitingOwner}` : 'свободен';
};

/** The front office's own agents (they live in the general office): state, a quick job, and the way to their room. */
function AgentsStrip({ coach }: { coach: { ok: number; bad: number; trusted: boolean; waiting: number } | undefined }) {
  const q = useQuery(() => agentsApi.overview(), [], ['agents']);
  const mine = (q.data ?? []).filter((a) => a.department === 'frontoffice');
  const [busy, setBusy] = useState(0);
  const go = useNav((s) => s.go);
  const quick: Record<string, { title: string; brief: string }> = {
    'fo-hunter': { title: 'Круг фронт-офиса: новые компании для звонков', brief: 'Две пары ниша+город, которых не было за неделю.' },
    'fo-coach': { title: 'Шпаргалки к звонкам', brief: 'fo_board; до 8 компаний с нуждой 7+ без шпаргалки: fo_brief, неподходящие — fo_flag с причиной.' },
    'fo-auditor': { title: 'Ревизия ИИ-ответов', brief: 'Рынки старше недели: спросить заново и сказать, кто вошёл и кто выпал.' },
  };
  const give = async (a: AgentInfo) => {
    const t = quick[a.slug];
    if (!t) return;
    setBusy(a.id);
    try {
      await agentsApi.taskCreate({ agentId: a.id, title: t.title, brief: t.brief });
      notify(`${a.name}: задача поставлена`);
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(0);
    }
  };
  if (!mine.length) return null;
  return (
    <div className="fo__agents">
      {mine.map((a) => (
        <div key={a.id} className="fo__agent">
          <div className="fo__agentname">{a.name}</div>
          <div className="dim fo__sub">{a.role}</div>
          <div className="fo__agentstate">
            <span className={a.running ? 'fo__live' : 'dim'}>{BUSY_TEXT(a)}</span>
            <span className="dim">· сделано {a.done}{a.failed ? `, сбоев ${a.failed}` : ''}</span>
            {a.slug === 'fo-coach' && coach && <span className="dim">· доверие {coach.trusted ? 'есть — шпаргалки идут без проверки' : `${coach.ok}/10 проверенных подряд${coach.bad ? `, ошибок ${coach.bad}` : ''}`}</span>}
          </div>
          <div className="row">
            <Button small busy={busy === a.id} onClick={() => void give(a)}>
              Поручить
            </Button>
            <Button small variant="ghost" onClick={() => go('agents', { id: a.id })}>
              в офис →
            </Button>
          </div>
        </div>
      ))}
      <div className="fo__agent fo__agent--pipe">
        <div className="fo__agentname">Конвейер «Фронт-офис: круг»</div>
        <div className="dim fo__sub">Охотник → Суфлёр → итог. Запуск и ход — в «Конвейерах» офиса.</div>
        <div className="row">
          <Button small variant="ghost" onClick={() => go('agents', { tab: 'pipes' })}>
            к конвейерам →
          </Button>
        </div>
      </div>
    </div>
  );
}

const FIT: [NicheNote['fit'], string, string][] = [
  ['top', 'Главные: срочные звонки', 'пропущенный звонок = потерянный заказ, клиент сразу звонит следующему'],
  ['good', 'Хорошие: владелец весь день на работе', 'подписки и мастера-одиночки: звонок уходит в автоответчик'],
  ['later', 'Запасные', 'заказы мельче или у многих уже есть администратор'],
];

/** Why each trade needs the front desk: the same notes the caller reads on his desk, in Russian. */
function NichesTab({ prospects }: { prospects: FoProspect[] }) {
  const live = (id: string) => prospects.filter((p) => p.niche === id && !p.flag && !['won', 'no'].includes(p.status)).length;
  return (
    <div className="fo-niches">
      <p className="fo__about muted">
        Общий принцип: владелец или бригада на выезде, телефон звонит, ответить некому, клиент звонит следующей фирме. Наш ресепшн ($297 в месяц) окупается одним спасённым заказом в месяц. Суммы заказов — примерные, по рынку США. Те же заметки на английском друг видит в кабинете справа.
      </p>
      {FIT.map(([fit, title, hint]) => (
        <section key={fit} className="fo-niches__group">
          <h3>
            {title} <span className="muted">· {hint}</span>
          </h3>
          <div className="fo-niches__grid">
            {Object.entries(NICHE_NOTES)
              .filter(([, n]) => n.fit === fit)
              .map(([id, n]) => (
                <article key={id} className={`fo-niche fo-niche--${fit}`}>
                  <header>
                    <b>{n.ru.name}</b>
                    <span className="muted">{live(id) ? `в списке ${live(id)}` : 'ещё не собраны'}</span>
                  </header>
                  <p>{n.ru.what}</p>
                  <p>
                    <span className="muted">Почему нужен ресепшн: </span>
                    {n.ru.why}
                  </p>
                  <p>
                    <span className="muted">Заказ: </span>
                    {n.ru.worth}
                  </p>
                  <p className="fo-niche__ask">«{n.ru.ask}»</p>
                </article>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * The guide for the owner: why the caller's desk holds two kinds of cards, what the filters are for, and how a
 * mark travels. The friend's own guide (English) travels with the list: GUIDE in script.ts.
 */
function GuideTab() {
  const block = (title: string, items: React.ReactNode[]) => (
    <section className="fo-guide__block">
      <h3>{title}</h3>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </section>
  );
  return (
    <div className="fo-guide">
      {block('Зачем две дорожки', [
        <>
          <b>Крупные</b> — компании «Фронт-офиса» во Флориде, где главное предложение ИИ-ресепшн ($497 + $297 в месяц). Это самые дорогие клиенты, и
          тратить их на первые, ещё сырые звонки жалко.
        </>,
        <>
          <b>Мелкие работы</b> — все лиды США с телефоном из общей базы (кафе, салоны, стоматологии, студии…). Им предлагаем одну починку сайта по
          прайсу писем (от $39), запись онлайн или новый сайт. Ставки низкие, ответ быстрый: на них друг учится разговору — первые слова, пауза,
          «пришлите на почту», что заставляет владельца сказать «расскажите подробнее».
        </>,
        <>Когда мелкие звонки начинают стабильно заканчиваться «интересно», друг переходит на крупные — сильные клиенты не сгорят на тренировке.</>,
      ])}
      {block('Что видит друг на сайте', [
        <>
          Ссылка та же (кнопка «ссылка для друга» во вкладке «Рабочее место»). Сверху закреплённая панель: Все / Крупные / Мелкие, поиск и меню
          <b>Статус, Предложение, Ниша, Штат, Город, Писали, Сортировка</b> (в длинных — свой поиск); выбранное видно чипами, «Clear all» сбрасывает.
        </>,
        <>
          <b>✉ Писали</b> — если письмо или сообщение в Instagram уже ушло, на карточке дата и тема, а если ответили — «they replied». Друг может
          сказать «мы вам писали» — звонок получается теплее, и мы не выглядим так, будто не знаем о своём же письме.
        </>,
        <>
          <b>Время у них</b> — лиды теперь по всем США, на карточке часы компании; красное значит «вне 9–17 в будни, позвони позже». Фраза «я местный,
          из Орландо» — только для Флориды.
        </>,
        <>
          <b>Цвета предложений</b>: синий — ИИ-ресепшн, фиолетовый — видимость в ИИ, оранжевый — починка сайта, зелёный — новый сайт, серый —
          «ничего не сломано» (тренировочный звонок). Панель «Why they need it» справа — заметки по нишам для крупных карточек; её можно свернуть.
        </>,
        <>
          <b>Готово</b> — «согласился», «не интересно», «не звонить»: карточка получает плашку и уходит из «Позвонить», висит неделю во вкладке
          «Готово» и потом пропадает из списка.
        </>,
      ])}
      {block('Как отметка доходит до REVERSE', [
        <>Каждые 3 минуты REVERSE забирает отметки с сайта и отправляет обновлённый список: новые лиды, новые письма, статусы.</>,
        <>
          Компания «Фронт-офиса» — как раньше: статус здесь, во вкладке «Ревизор и список». Лид из общей базы — отметка пишется в сам лид: заметка
          «[звонок дата] звонящий: …», «интересно / пример отправлен» → статус «звонок» (письма ему больше не пишутся), «не интересно / не звонить» →
          «отказ» и «не писать», «согласился» → «клиент».
        </>,
        <>«Интересно», «демо» и «согласился» сразу приходят тостом — тёплый звонок остывает за часы.</>,
      ])}
      {block('Одна база', [
        <>
          Все компании «Фронт-офиса» теперь есть и в общих лидах (канал «другое», город с «, FL»), связаны по сайту или телефону. Письма им сами не
          пишутся: авторы берут только лидов с почтой. Каталоги и продавцы заявок (с флагом агента) в базу не попадают.
        </>,
        <>Статусы ходят в обе стороны: закрыл лида в общем списке — компания закрывается во «Фронт-офисе», и наоборот.</>,
        <>На сайте одна карточка на номер: если лид совпадает по телефону с компанией «Фронт-офиса», остаётся карточка «Фронт-офиса».</>,
      ])}
    </div>
  );
}

function FrontOfficeScreen({ params }: ScreenProps) {
  const q = useBoard();
  const [tab, setTab] = useState<'audit' | 'desk' | 'niches' | 'guide'>(params.tab === 'desk' ? 'desk' : params.tab === 'niches' ? 'niches' : params.tab === 'guide' ? 'guide' : 'audit');
  const b = q.data;
  const toCall = (b?.prospects ?? []).filter((p) => !p.flag && ['new', 'call', 'callback', 'interested', 'demo'].includes(p.status)).length;
  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['audit', 'desk', 'niches', 'guide']);
  return (
    <div className="screen fo">
      <ScreenHeader
        title={ru.nav.frontoffice}
        meta={b ? `${b.prospects.length} компаний · к звонку ${toCall} · клиентов ${b.counts.won}${b.coach.waiting ? ` · шпаргалок ждут проверки ${b.coach.waiting}` : ''}` : undefined}
        actions={
          <Button small variant="ghost" onClick={() => useNav.getState().go('agents', { tab: 'office' })}>
            офис агентов →
          </Button>
        }
      />
      <div className="screen__toolbar">
        <Tabs
          tabs={[
            { id: 'audit' as const, label: 'Ревизор и список' },
            { id: 'desk' as const, label: 'Рабочее место звонящего', count: toCall },
            { id: 'niches' as const, label: 'Ниши: почему им это нужно' },
            { id: 'guide' as const, label: 'Гайд: зачем и как' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="screen__body" ref={swapRef}>
        <AgentsStrip coach={b?.coach} />
        {tab === 'desk' ? (
          <>
            <OnlineDesk onChange={q.reload} />
            <CallerDesk prospects={b?.prospects ?? []} onChange={q.reload} />
          </>
        ) : tab === 'guide' ? (
          <GuideTab />
        ) : tab === 'niches' ? (
          <NichesTab prospects={b?.prospects ?? []} />
        ) : (
          <AuditTab q={q} />
        )}
      </div>
    </div>
  );
}

export default defineUi({ id: 'frontoffice', title: ru.nav.frontoffice, sigil: 'ring', Screen: FrontOfficeScreen });
