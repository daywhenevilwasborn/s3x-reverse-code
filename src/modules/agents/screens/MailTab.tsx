import { useState } from 'react';
import { ProofShot } from '@renderer/components/ProofShot';
import { Badge, Button, Empty, Field, Input, Panel, Toggle } from '@renderer/components/ui';
import { formatDay } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { type MailboxInfo, type OutboxItem } from '../contract';
import { agents, run } from './office-parts';
import { LetterDossier } from './LetterDossier';

// The mail tab: the mailboxes (presets, limits, check) and the outbox of letters waiting or sent.

const MAIL_PRESETS: Record<string, { host: string; port: number; secure: boolean; note: string }> = {
  proton: { host: '127.0.0.1', port: 1025, secure: false, note: 'Proton Mail Bridge на этом компьютере (нужен платный план Proton и запущенный Bridge). Логин и пароль берутся из окна Bridge, а не от сайта Proton.' },
  outlook: { host: 'smtp-mail.outlook.com', port: 587, secure: false, note: 'Outlook.com: нужен пароль приложения (в аккаунте Microsoft включи двухэтапную проверку и создай пароль приложения).' },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, note: 'Gmail: пароль приложения (двухэтапная проверка включена).' },
  wp: { host: 'smtp.wp.pl', port: 465, secure: true, note: 'WP Poczta: в настройках ящика включи доступ для программ (IMAP/SMTP); логин = полный адрес, пароль от ящика' },
  interia: { host: 'poczta.interia.pl', port: 465, secure: true, note: 'Interia: в настройках включи доступ по IMAP/SMTP; логин = полный адрес' },
  onet: { host: 'smtp.poczta.onet.pl', port: 465, secure: true, note: 'Onet Poczta: включи доступ для программ (IMAP/SMTP) в настройках ящика; логин = полный адрес' },
  gmx: { host: 'mail.gmx.com', port: 587, secure: false, note: 'GMX (gmx.com): в настройках ящика (Settings → POP3 & IMAP) включи доступ для программ; логин = полный адрес, пароль от ящика.' },
  aol: { host: 'smtp.aol.com', port: 465, secure: true, note: 'AOL: включи двухэтапную проверку и создай пароль приложения (Account Security → Generate app password); логин = полный адрес.' },
  yahoo: { host: 'smtp.mail.yahoo.com', port: 465, secure: true, note: 'Yahoo: нужен пароль приложения (Account Security → Generate app password); у новых аккаунтов его может не быть.' },
  custom: { host: '', port: 587, secure: false, note: 'Любой SMTP: хост, порт, логин, пароль.' },
};

const boxTitle = (box: MailboxInfo): string => {
  const n = box.id.split('.')[1];
  return `${box.region === 'us' ? 'США' : 'Польша'}${n ? ` · ящик ${n}` : ''}${box.fromEmail ? ` · ${box.fromEmail}` : ''}`;
};

const OUTBOX_LABEL: Record<string, string> = { ready: 'готово к отправке', held: 'держу: есть замечания', sent: 'отправлено', failed: 'не ушло', skipped: 'пропущено' };

function MailboxCard({ box }: { box: MailboxInfo }) {
  const title = boxTitle(box);
  const ref = { id: box.id };
  const [f, setF] = useState({ preset: box.preset, host: box.host, port: String(box.port), secure: box.secure, user: box.user, fromName: box.fromName, fromEmail: box.fromEmail, perDay: String(box.perDay), enabled: box.enabled });
  const [pass, setPass] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const pick = (name: string) => {
    const p = MAIL_PRESETS[name]!;
    setF((x) => ({ ...x, preset: name, host: p.host || x.host, port: String(p.port), secure: p.secure }));
  };
  const save = () =>
    run(
      () => agents.mailboxSave({ id: box.id, preset: f.preset, host: f.host, port: Number(f.port) || 587, secure: f.secure, user: f.user, fromName: f.fromName, fromEmail: f.fromEmail, perDay: Math.max(0, Math.min(100, Number(f.perDay) || 0)), enabled: f.enabled, ...(pass ? { password: pass } : {}) }).then(() => setPass('')),
      '> ящик сохранён: соединение нужно проверить заново',
    );
  const act = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    await run(fn, ok);
    setBusy(null);
  };
  const preset = MAIL_PRESETS[f.preset] ?? MAIL_PRESETS['custom']!;
  return (
    <Panel title={`${title} · ${box.verifiedAt ? 'соединение проверено' : 'соединение не проверено'}`}>
      <div className="tagrow">
        {Object.keys(MAIL_PRESETS).map((k) => (
          <Button key={k} small variant={f.preset === k ? 'primary' : 'ghost'} onClick={() => pick(k)}>{k === 'custom' ? 'свой SMTP' : k}</Button>
        ))}
      </div>
      <p className="dim" style={{ margin: '8px 0' }}>{preset.note}</p>
      <div className="mailgrid">
        <Field label="Хост"><Input value={f.host} onChange={(e) => set('host', e.target.value)} /></Field>
        <Field label="Порт"><Input value={f.port} onChange={(e) => set('port', e.target.value)} /></Field>
        <Field label="Логин"><Input value={f.user} onChange={(e) => set('user', e.target.value)} /></Field>
        <Field label="Адрес отправителя"><Input value={f.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} /></Field>
        <Field label="Имя отправителя"><Input value={f.fromName} onChange={(e) => set('fromName', e.target.value)} /></Field>
        <Field label="Писем в день (максимум)"><Input value={f.perDay} onChange={(e) => set('perDay', e.target.value)} /></Field>
      </div>
      <Input value={pass} onChange={(e) => setPass(e.target.value)} placeholder={box.hasPassword ? 'пароль сохранён (введи новый, чтобы заменить)' : 'пароль ящика (не показывается)'} type="password" />
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Toggle checked={f.secure} onChange={(v) => set('secure', v)} label="SSL сразу (порт 465)" />
        <Toggle checked={f.enabled} onChange={(v) => set('enabled', v)} label="Ящик включён" />
      </div>
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Button small variant="primary" onClick={() => void save()}>сохранить</Button>
        <Button small busy={busy === 'verify'} disabled={!box.hasPassword} onClick={() => void act('verify', () => agents.mailboxVerify(ref), '> соединение проверено')}>проверить соединение</Button>
        {box.hasPassword && <Button small variant="ghost" onClick={() => void run(() => agents.mailboxClearPassword(ref), '> пароль удалён')}>удалить пароль</Button>}
        {!box.main && <Button small variant="ghost" onClick={() => void run(() => agents.mailboxRemove(ref), '> ящик удалён')}>убрать ящик</Button>}
      </div>
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="тест на адрес (например, свой)" />
        <Button small busy={busy === 'test'} disabled={!box.verifiedAt || !testTo.includes('@')} onClick={() => void act('test', () => agents.mailboxTest({ ...ref, to: testTo }), '> тестовое письмо ушло')}>тест</Button>
        <Button small busy={busy === 'copy'} disabled={!box.verifiedAt || !testTo.includes('@')} onClick={() => void act('copy', () => agents.placementTest({ ...ref, to: testTo.trim() }), '> копия последнего письма ушла: посмотри, в какой она папке')}>копия письма</Button>
      </div>
      <PlacementRow box={box} />
      <div style={{ marginTop: 10 }}>
        <Toggle
          checked={box.auto}
          disabled={!box.verifiedAt || !box.enabled}
          onChange={(on) => void run(() => agents.mailboxAuto({ ...ref, on }), on ? '> автоотправка включена' : '> автоотправка выключена')}
          label={`Автоотправка: ${box.window}`}
        />
        {box.standing > 0 && <p style={{ margin: '6px 0 0', color: 'var(--glitch)' }}>Готовых писем стоит: {box.standing}. Уйдут сами, когда включишь автоотправку.</p>}
        <p className="dim" style={{ margin: '6px 0 0' }}>
          Сегодня отправлено {box.sentToday} из {box.capToday} (разгон ящика: 6 в день первые 3 дня, 10 с 4-го, 15 со 2-й недели, 20 с 3-й, 25 с 4-й; не больше твоего максимума {box.perDay}). У этого ящика свой автор писем ({box.main ? (box.region === 'us' ? 'Автор писем · США' : 'Автор писем · Польша') : `Автор писем · ${box.region === 'us' ? 'США' : 'Польша'} ${box.id.split('.')[1]}`}, отдел «Рассылка {box.region === 'us' ? 'США' : 'Польша'}»): он пишет только для этого ящика, со своим уровнем и потолком. Ящики страны работают одновременно: каждый автор сразу бронирует лида, которого взял, поэтому два автора никогда не пишут одному бизнесу; каждый ящик отправляет свои письма с паузой 3–4 минуты. Уходят только письма без замечаний по стилю, одному лиду одно письмо, с паузой 3–4 минуты между письмами одного ящика; 3 сбоя подряд выключают автоотправку этого ящика.
        </p>
        {box.lastError && <p className="dim" style={{ margin: '6px 0 0', color: 'var(--glitch)' }}>последняя ошибка: {box.lastError}</p>}
      </div>
    </Panel>
  );
}

const PLACE_LABEL = { inbox: 'Входящие', promo: 'Промоакции', spam: 'Спам' } as const;

/** Where a copy of this mailbox's real letter landed: asks until it is marked, then keeps the answer in sight. */
function PlacementRow({ box }: { box: MailboxInfo }) {
  const p = box.placement;
  if (!p) return <p className="dim" style={{ margin: '6px 0 0' }}>Куда попадают письма, ещё не проверяли: впиши свой адрес и нажми «копия письма».</p>;
  return (
    <div className="tagrow" style={{ marginTop: 6 }}>
      <span className="dim">Копия письма, {formatDay(p.at.slice(0, 10))}, {p.service}:</span>
      {p.where ? (
        <Badge tone={p.where === 'inbox' ? 'ok' : 'warn'}>{PLACE_LABEL[p.where]}</Badge>
      ) : (
        <>
          <span className="dim">куда она попала?</span>
          {(['inbox', 'promo', 'spam'] as const).map((w) => (
            <Button key={w} small variant="ghost" onClick={() => void run(() => agents.placementMark({ id: box.id, at: p.at, where: w }), '> записала: агенты теперь это знают')}>{PLACE_LABEL[w]}</Button>
          ))}
        </>
      )}
    </div>
  );
}

function OutboxRow({ it }: { it: OutboxItem }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const photo = useQuery(() => (open ? agents.outboxPhoto({ id: it.id }) : Promise.resolve(null)), [open, it.id], []);
  const send = async () => {
    setBusy(true);
    await run(() => agents.outboxSend({ id: it.id }), '> письмо отправлено');
    setBusy(false);
  };
  const open_ = it.status === 'ready' || it.status === 'held' || it.status === 'failed';
  return (
    <div className="outrow">
      <div className="outrow__head">
        <Badge tone={it.status === 'sent' ? 'ok' : it.status === 'held' || it.status === 'failed' ? 'warn' : 'default'}>{OUTBOX_LABEL[it.status]}</Badge>
        <b>{it.leadName}</b>
        <span className="dim">{it.region === 'us' ? 'США' : 'Польша'}{it.mailbox?.includes('.') ? ` · ящик ${it.mailbox.split('.')[1]!.split('~')[0]}` : ''} · {it.to}</span>
      </div>
      <div>{it.subject}</div>
      {it.issues.length > 0 && <div className="dim">замечания: {it.issues.join('; ')}</div>}
      {it.error && <div className="dim" style={{ color: 'var(--glitch)' }}>{it.error}</div>}
      <div className="tagrow">
        <Button small variant="ghost" onClick={() => setOpen((v) => !v)}>{open ? 'скрыть' : 'прочитать'}</Button>
        <Button small variant="ghost" onClick={() => void navigator.clipboard.writeText(`${it.subject}

${it.body}`).then(() => notify('> скопировано: тема и текст', 'ok'))}>копировать</Button>
        {open_ && <Button small variant="primary" busy={busy} onClick={() => void send()}>отправить сейчас</Button>}
        {(it.status === 'held' || it.status === 'failed') && <Button small variant="ghost" onClick={() => void run(() => agents.outboxRelease({ id: it.id }), '> разрешила автоотправку этого письма')}>разрешить автоотправку</Button>}
        {open_ && <Button small variant="ghost" onClick={() => void run(() => agents.outboxRewrite({ id: it.id, note: '' }), '> вернула автору: напишет заново')}>переписать</Button>}
        {open_ && <Button small variant="ghost" onClick={() => void run(() => agents.outboxSkip({ id: it.id }), '> письмо снято с очереди')}>не отправлять</Button>}
      </div>
      {open && <LetterDossier id={it.id} />}
      {open && <ProofShot photo={photo.data} />}
      {open && <pre className="outrow__body">{it.body}</pre>}
    </div>
  );
}

export function Mail() {
  const boxes = useQuery(() => agents.mailboxes(), [], ['agents']);
  const outbox = useQuery(() => agents.outbox(), [], ['agents']);
  const items = outbox.data ?? [];
  return (
    <div className="mailtab">
      <Panel title="Как это работает">
        <p className="dim" style={{ margin: 0 }}>
          У каждой страны до четырёх ящиков, и у каждого ящика свой автор писем (отделы «Рассылка США» и «Рассылка Польша» в офисе). Все ящики страны работают одновременно: авторы пишут параллельно и бронируют лидов, чтобы не писать одному бизнесу дважды, а ящики отправляют каждый своё с паузой 3–4 минуты между своими письмами. Польша работает так же в свои часы. Пароли вводишь только ты, они хранятся в зашифрованном виде и не показываются. Письмо уходит только с того ящика, для которого его написал автор. Письма с замечаниями по стилю уходят только когда ты нажмёшь «отправить сейчас» или «разрешить автоотправку».
        </p>
        <div className="tagrow" style={{ marginTop: 8 }}>
          {(['us', 'pl'] as const).map((r) => (
            <Button key={r} small disabled={(boxes.data ?? []).filter((b) => b.region === r).length >= 4} onClick={() => void run(() => agents.mailboxAdd({ region: r }), '> ящик добавлен: заполни его и проверь соединение')}>
              + ящик {r === 'us' ? 'США' : 'Польши'}
            </Button>
          ))}
        </div>
      </Panel>
      <div className="mailtab__boxes">{(boxes.data ?? []).map((b) => <MailboxCard key={`${b.id}-${b.verifiedAt ?? ''}-${b.hasPassword}`} box={b} />)}</div>
      <Panel title={`Очередь писем · ${items.filter((i) => i.status === 'ready' || i.status === 'held').length}`}>
        {items.some((i) => i.status === 'held' && i.issues.length === 0) && (
          <div style={{ marginBottom: 8 }}>
            <Button small onClick={() => void run(() => agents.outboxReleaseClean(), '> отпустила все чистые письма')}>
              отпустить чистые ({items.filter((i) => i.status === 'held' && i.issues.length === 0).length}): у проверок нет замечаний
            </Button>
          </div>
        )}
        {items.length === 0 ? <Empty>очередь пуста: письма появятся после работы авторов писем</Empty> : items.map((it) => <OutboxRow key={it.id} it={it} />)}
      </Panel>
    </div>
  );
}

