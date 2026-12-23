import { useState, type ReactNode } from 'react';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { uiLocale } from '@renderer/i18n/language';
import type { DayKey } from '@shared/dates';
import { agentsContract, type DossierChange, type DossierClaim, type LetterDossier as Dossier } from '../contract';
import './dossier.css';

/**
 * The dossier of one letter, on the Altar and in the mail queue (23.12): a strip that says at a glance what the letter
 * stands on — one mark per fact, the address, who let it go — and opens to the whole record, section by section, in the
 * order a reviewer asks it. Every line comes from what the base keeps; a fact the check never saw is marked so, not guessed.
 */

const agents = api(agentsContract);

const CLAIM: Record<string, string> = {
  cert: 'сертификат',
  no_https: 'нет HTTPS',
  raw_code: 'код виден как текст',
  placeholder: 'текст-заглушка шаблона',
  broken_media: 'не грузятся картинки',
  broken_links: 'ссылка ведёт на ошибку',
  no_booking: 'нет записи онлайн',
  slow: 'медленный на телефоне',
  field_slow: 'медленный у реальных посетителей',
  no_mobile: 'не подстроен под телефон',
  dated: 'старый год в подвале',
  no_tel: 'телефон нельзя нажать',
  unreachable: 'сайт не открывается',
  flash: 'сайт на Flash',
  outdated_cms: 'устаревшее ПО',
  quote: 'цитата со страницы',
  unread: 'факт, который нечем проверить',
};

const STATE: Record<DossierClaim['state'], string> = { proven: 'доказано', stale: 'цифры сдвинулись', unproven: 'не доказано' };

const SOURCE: Record<DossierClaim['source'], string> = {
  browser: 'браузер, есть снимок',
  code: 'только код страницы',
  pagespeed: 'Google PageSpeed',
  crux: 'Google, реальные посетители',
  words: 'слова записаны проверкой',
  none: 'источника нет',
};

const MAILBOX: Record<string, string> = { ok: 'ящик существует', risky: 'ящик под вопросом', unknown: 'ящик не проверен', bad: 'ящика нет', blocked: 'ящик отбивал письма' };

const APPROVED: Record<string, string> = { owner: 'ты', trust: 'доверие автора', code: 'правило кода', '': 'ещё никто' };

const CHANGE: Record<DossierChange['what'], string> = { to: 'адрес', subject: 'тема', figures: 'цифры скорости', links: 'ссылки', text: 'текст' };

const STATUS: Record<Dossier['status'], string> = { ready: 'ждёт окна отправки', held: 'ждёт тебя', sent: 'отправлено', failed: 'не ушло', skipped: 'снято' };

const day = (d: string | null): string => (d ? formatDay(d as DayKey) : '');

function Dot({ state }: { state: DossierClaim['state'] | 'ok' | 'warn' | 'off' }) {
  return <i className={cx('dossier__dot', `dossier__dot--${state}`)} aria-hidden />;
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="dossier__sec">
      <div className="dossier__label">{label}</div>
      <div className="dossier__val">{children}</div>
    </div>
  );
}

function Fact({ c }: { c: DossierClaim }) {
  return (
    <div className="dossier__fact">
      <div className="dossier__facthead">
        <Dot state={c.state} />
        <b>{CLAIM[c.claim] ?? c.claim}</b>
        <span className={cx('dossier__state', `dossier__state--${c.state}`)}>{STATE[c.state]}</span>
        <span className="dossier__dim">{SOURCE[c.source]}</span>
        {c.at && <span className="dossier__dim mono">{day(c.at)}</span>}
        {c.detail && c.claim !== 'quote' && <span className="dossier__dim mono">{c.detail}</span>}
      </div>
      {c.sentence && c.claim !== 'quote' && <div className="dossier__quote">{c.sentence}</div>}
      {c.claim === 'quote' && <div className="dossier__quote">«{c.sentence}»</div>}
    </div>
  );
}

function Change({ c }: { c: DossierChange }) {
  return (
    <div className="dossier__change">
      <span className="dossier__chtag">{CHANGE[c.what]}</span>
      {c.before && <span className="dossier__was">{c.before}</span>}
      {c.before && c.after && <span className="dossier__dim">→</span>}
      {c.after && <span className="dossier__now">{c.after}</span>}
    </div>
  );
}

function Body({ d }: { d: Dossier }) {
  const box = d.outcome.mailbox?.includes('.') ? d.outcome.mailbox.split('.')[1]!.split('~')[0] : '';
  return (
    <div className="dossier__body">
      <Section label="задача">
        {d.task ? (
          <>
            <span>{d.task.title}</span>
            <span className="dossier__dim mono">#{d.task.id}</span>
            <span className="dossier__dim mono">{formatDateTime(d.task.at)}</span>
          </>
        ) : (
          <span className="dossier__dim">задача не записана</span>
        )}
      </Section>
      <Section label="автор">
        <span>{d.task?.agent ?? '—'}</span>
        {d.engine && (
          <>
            {d.engine.name && <span className="dossier__dim">{d.engine.name}</span>}
            {d.engine.model && <span className="dossier__chip mono">{d.engine.model}</span>}
            {d.engine.calls > 0 && <span className="dossier__dim mono">{d.engine.calls} × движок</span>}
            {d.engine.tokens > 0 && <span className="dossier__dim mono">{d.engine.tokens.toLocaleString(uiLocale())} ток.</span>}
          </>
        )}
      </Section>
      <Section label="прочитано">
        {d.site.url ? <span className="mono">{d.site.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span> : <span className="dossier__dim">своего сайта нет</span>}
        {d.site.checkedAt && (
          <>
            <span className="dossier__dim">проверен</span>
            <span className="dossier__dim mono">{day(d.site.checkedAt)}</span>
          </>
        )}
        {d.site.url && <span className={cx(d.site.checkedAt ? 'dossier__dim' : 'dossier__warn')}>{!d.site.checkedAt ? 'сайт не проверялся' : d.site.browser ? 'глазами браузера' : 'только по коду'}</span>}
        {d.read.tools > 0 && <span className="dossier__dim mono">{d.read.tools} × чтение</span>}
        {d.read.tainted ? (
          <span className="dossier__warn">
            <Dot state="warn" />
            читала чужой текст
          </span>
        ) : null}
      </Section>
      <Section label="факты">
        {d.claims.length === 0 ? <span className="dossier__dim">письмо не утверждает фактов о сайте</span> : d.claims.map((c, i) => <Fact key={i} c={c} />)}
      </Section>
      <Section label="адрес">
        <span className="mono">{d.address.to}</span>
        <span className={cx(d.address.state === 'ok' ? 'dossier__ok' : d.address.state === 'bad' || d.address.state === 'blocked' ? 'dossier__bad' : 'dossier__dim')}>{MAILBOX[d.address.state] ?? d.address.state}</span>
        {d.address.checkedAt && <span className="dossier__dim mono">{day(d.address.checkedAt)}</span>}
        {d.address.ownDomain && <span className="dossier__dim">на домене сайта</span>}
        {d.address.catchAll && <span className="dossier__warn">сервер принимает любой адрес</span>}
      </Section>
      <Section label="одобрение">
        <span className={cx(d.approval.by === 'owner' && 'dossier__ok')}>{APPROVED[d.approval.by]}</span>
        {d.approval.at && <span className="dossier__dim mono">{formatDateTime(d.approval.at)}</span>}
        {d.approval.by && !d.approval.known && <span className="dossier__dim">по отметкам до 23.12</span>}
        {d.overridden.length > 0 && <span className="dossier__dim">поверх замечаний: {d.overridden.length}</span>}
        {d.approval.changes.length > 0 && (
          <div className="dossier__changes">
            <div className="dossier__dim">после одобрения изменилось:</div>
            {d.approval.changes.map((c, i) => (
              <Change key={i} c={c} />
            ))}
          </div>
        )}
        {d.approval.by && d.approval.known && d.approval.changes.length === 0 && <span className="dossier__dim">текст тот же, что одобрен</span>}
      </Section>
      <Section label="итог">
        <span className={cx(d.status === 'sent' ? 'dossier__ok' : d.status === 'held' || d.status === 'failed' ? 'dossier__warn' : 'dossier__dim')}>{STATUS[d.status]}</span>
        {d.outcome.sentAt && <span className="dossier__dim mono">{formatDateTime(d.outcome.sentAt)}</span>}
        {box && <span className="dossier__dim mono">ящик {box}</span>}
        {d.outcome.error && d.status !== 'sent' && <div className="dossier__err">{d.outcome.error}</div>}
      </Section>
    </div>
  );
}

export function LetterDossier({ id, open: initial = false }: { id: number; open?: boolean }) {
  const q = useQuery(() => agents.outboxDossier({ id }), [id], ['agents']);
  const [open, setOpen] = useState(initial);
  const d = q.data;
  if (!d) return null;
  const proven = d.claims.filter((c) => c.state === 'proven').length;
  const weak = d.claims.length - proven;
  return (
    <div className={cx('dossier', open && 'dossier--open')}>
      <button type="button" className="dossier__strip" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="dossier__title">досье</span>
        <span className="dossier__marks">
          {d.claims.map((c, i) => (
            <Dot key={i} state={c.state} />
          ))}
        </span>
        <span className="dossier__sum">
          {d.claims.length === 0 ? (
            <span className="dossier__dim">фактов нет</span>
          ) : (
            <>
              <span className="mono">{proven}</span>
              <span className="dossier__dim">из</span>
              <span className="mono">{d.claims.length}</span>
              <span className="dossier__dim">доказано</span>
            </>
          )}
          {weak > 0 && <span className="dossier__warn">есть слабое место</span>}
        </span>
        <span className="dossier__sum">
          <Dot state={d.address.state === 'ok' && !d.address.catchAll ? 'ok' : d.address.state === 'bad' || d.address.state === 'blocked' ? 'unproven' : 'warn'} />
          <span className="dossier__dim">адрес</span>
        </span>
        <span className="dossier__sum">
          <Dot state={d.approval.by ? 'ok' : 'off'} />
          <span className="dossier__dim">{d.approval.by ? APPROVED[d.approval.by] : 'не одобрено'}</span>
          {d.approval.changes.length > 0 && <span className="dossier__warn">изменено после</span>}
        </span>
        <span className="dossier__grow" />
        {d.engine?.model && <span className="dossier__chip mono">{d.engine.model}</span>}
        <span className="dossier__chev">{open ? '▴' : '▾'}</span>
      </button>
      {open && <Body d={d} />}
    </div>
  );
}
