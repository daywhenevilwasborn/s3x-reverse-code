import { useEffect, useMemo, useRef, useState } from 'react';
import { actionsContract } from '@shared/contracts/core';
import { ProofShot } from '@renderer/components/ProofShot';
import { Badge, Button, Chip, Empty, Input, ScreenHeader, Tabs, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { agentsContract } from '@modules/agents/contract';
import { LetterDossier } from '@modules/agents/ui-api';
import { altarContract, type AltarEntry, type AltarItem } from './contract';
import './altar.css';
import { useChanged } from '@renderer/lib/use-changed';

const altar = api(altarContract);
const agents = api(agentsContract);
const actions = api(actionsContract);
const t = ru.altar;
const REFRESH = ['altar', 'agents', 'actions'];

type Tab = 'wait' | 'publish' | 'niches' | 'archive';
type Source = 'all' | AltarEntry['source'];
type Verdict = 'approve' | 'reject' | 'redo';

const keyOf = (e: AltarEntry) => `${e.source}:${e.id}`;

/** A decision goes through the module the entry belongs to, so each keeps its own rules. */
async function decide(e: AltarEntry, verdict: Verdict, note: string): Promise<void> {
  if (e.source === 'altar') await altar.decide({ id: e.id, verdict, note });
  else if (e.source === 'letter') await (verdict === 'approve' ? agents.outboxRelease({ id: e.id }) : verdict === 'redo' ? agents.outboxRewrite({ id: e.id, note }) : agents.outboxSkip({ id: e.id }));
  else if (e.source === 'proposal') await agents.proposalAct({ id: e.id, approve: verdict === 'approve' });
  else await (verdict === 'approve' ? actions.confirm({ id: e.id }) : actions.reject({ id: e.id }));
}

function Detail({ entry, onDone }: { entry: AltarEntry; onDone: () => void }) {
  const full = useQuery(() => (entry.source === 'altar' ? altar.get({ id: entry.id }) : Promise.resolve(null)), [keyOf(entry)], REFRESH);
  const photo = useQuery(() => (entry.source === 'letter' ? agents.outboxPhoto({ id: entry.id }) : Promise.resolve(null)), [keyOf(entry)], []);
  const [redo, setRedo] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const item = full.data;
  const canRedo = entry.source === 'altar' || entry.source === 'letter';

  // another entry: start without a redo note
  if (useChanged(`${entry.source}:${entry.id}`)) {
    setRedo(false);
    setNote('');
  }

  const act = async (v: Verdict) => {
    if (v === 'redo' && !redo) return setRedo(true);
    if (v === 'redo' && !note.trim()) return notify(t.redoNeed, 'warn');
    setBusy(true);
    try {
      await decide(entry, v, note.trim());
      notify(v === 'approve' ? t.approved : v === 'reject' ? t.rejected : t.redone);
      onDone();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  // keyboard: Y / N / R, while not typing
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey || busy) return;
      const k = ev.key.toLowerCase();
      if (k === 'y' || k === 'н') void act('approve');
      else if (k === 'n' || k === 'т') void act('reject');
      else if ((k === 'r' || k === 'к') && canRedo) {
        ev.preventDefault();
        void act('redo');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const body = item?.body ?? entry.preview;
  return (
    <div className="altar__detail">
      <div className="altar__badges">
        <Badge tone="accent">{t.kinds[entry.kind] ?? entry.kind}</Badge>
        {entry.niche && <Badge>{entry.niche}</Badge>}
        {entry.pipeline && <Badge>{entry.pipeline}</Badge>}
        {item?.price != null && <Badge tone="ok">{t.price(item.price, item.currency)}</Badge>}
        {entry.agent && <span className="dim">{t.by(entry.agent)}</span>}
        <span className="dim mono">{formatDateTime(entry.createdAt)}</span>
      </div>
      <h2 className="altar__title">{entry.title}</h2>
      {entry.issues.length > 0 && (
        <div className="altar__issues">
          <div className="dim">{t.issues}</div>
          {entry.issues.map((i, n) => (
            <div key={n}>· {i}</div>
          ))}
        </div>
      )}
      {entry.source === 'letter' && <LetterDossier key={`dossier:${keyOf(entry)}`} id={entry.id} />}
      <ProofShot key={keyOf(entry)} photo={photo.data} />
      <pre className="altar__body">{body}</pre>
      {item && item.files.length > 0 && (
        <div className="altar__files">
          <div className="dim">{t.files}</div>
          {item.files.map((f, n) => (
            <button key={f} type="button" className="altar__file mono" onClick={() => void altar.openFile({ id: item.id, index: n }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
              {f}
            </button>
          ))}
        </div>
      )}
      {entry.source === 'letter' && <div className="dim altar__hint">{t.letterNote}</div>}
      {entry.source === 'action' && <div className="dim altar__hint">{t.actionNote}</div>}
      {redo && <Textarea autoFocus rows={3} placeholder={t.redoHint} value={note} onChange={(e) => setNote(e.target.value)} />}
      <div className="row altar__actions">
        {entry.kind === 'question' &&
          (entry.options ?? []).map((o) => (
            <Button
              key={o}
              busy={busy}
              onClick={() => {
                setBusy(true);
                void agents
                  .proposalAnswer({ id: entry.id, choice: o })
                  .then(() => {
                    notify(`ответ: ${o}`);
                    onDone();
                  })
                  .catch((e: unknown) => notify(errorText(e), 'warn'))
                  .finally(() => setBusy(false));
              }}
            >
              {o}
            </Button>
          ))}
        <Button variant="primary" busy={busy} onClick={() => void act('approve')} shortcut="Y">
          {t.yes}
        </Button>
        {canRedo && (
          <Button busy={busy} onClick={() => void act('redo')} shortcut="R">
            {t.redo}
          </Button>
        )}
        <Button busy={busy} onClick={() => void act('reject')} shortcut="N">
          {t.no}
        </Button>
      </div>
    </div>
  );
}

function WaitTab() {
  const q = useQuery(() => altar.board(), [], REFRESH);
  const [source, setSource] = useState<Source>('all');
  const [niche, setNiche] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const all = useMemo(() => q.data?.entries ?? [], [q.data]);
  const niches = useMemo(() => [...new Set(all.map((e) => e.niche).filter(Boolean))].sort(), [all]);
  const shown = all.filter((e) => (source === 'all' || e.source === source) && (niche === null || e.niche === niche));
  const current = shown.find((e) => keyOf(e) === sel) ?? shown[0] ?? null;

  // ↑ ↓ move through the list
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const i = current ? shown.indexOf(current) : -1;
      const next = shown[Math.max(0, Math.min(shown.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        ev.preventDefault();
        setSel(keyOf(next));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!q.data) return <Empty>{ru.common.loading}</Empty>;
  const c = q.data.counts;
  const total = c.altar + c.letter + c.proposal + c.action;
  if (!total) return <Empty>{t.empty}</Empty>;

  const after = () => {
    // after a decision the next entry is shown, not the first one
    const i = current ? shown.indexOf(current) : -1;
    const next = shown[i + 1] ?? shown[i - 1];
    setSel(next ? keyOf(next) : null);
    q.reload();
  };

  return (
    <div className="altar__wait">
      <div className="row row--wrap altar__filters">
        <Chip active={source === 'all'} onClick={() => setSource('all')} count={total}>
          {t.sources.all}
        </Chip>
        {(['altar', 'letter', 'proposal', 'action'] as const).map((s) =>
          c[s] ? (
            <Chip key={s} active={source === s} onClick={() => setSource(s)} count={c[s]}>
              {t.sources[s]}
            </Chip>
          ) : null,
        )}
        {niches.length > 0 && <span className="altar__sep" />}
        {niches.map((n) => (
          <Chip key={n} active={niche === n} onClick={() => setNiche(niche === n ? null : n)}>
            {n}
          </Chip>
        ))}
      </div>
      <div className="altar__split">
        <div className="altar__list">
          {shown.map((e) => (
            <button key={keyOf(e)} type="button" className={cx('altar__row', current && keyOf(current) === keyOf(e) && 'altar__row--on')} onClick={() => setSel(keyOf(e))}>
              <span className="altar__kind mono">{t.kinds[e.kind] ?? e.kind}</span>
              <span className="altar__rowtitle">{e.title}</span>
              <span className="altar__rowmeta dim">{[e.niche, e.pipeline].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
        {current ? <Detail entry={current} onDone={after} /> : <Empty>{t.pick}</Empty>}
      </div>
      <div className="dim mono altar__keys">{t.keys}</div>
    </div>
  );
}

function PublishRow({ item, onDone }: { item: AltarItem; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const out = async () => {
    setBusy(true);
    try {
      await altar.published({ id: item.id, url: url.trim() });
      notify(t.out);
      onDone();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="altar__pub">
      <div className="altar__badges">
        <Badge tone="accent">{t.kinds[item.kind] ?? item.kind}</Badge>
        {item.niche && <Badge>{item.niche}</Badge>}
        {item.pipeline && <Badge>{item.pipeline}</Badge>}
        {item.price != null && <Badge tone="ok">{t.price(item.price, item.currency)}</Badge>}
      </div>
      <div className="altar__rowtitle">{item.title}</div>
      {item.files.map((f, n) => (
        <button key={f} type="button" className="altar__file mono" onClick={() => void altar.openFile({ id: item.id, index: n })}>
          {f}
        </button>
      ))}
      <div className="row">
        <Input placeholder={t.urlPlaceholder} value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button variant="primary" busy={busy} onClick={() => void out()}>
          {t.wentOut}
        </Button>
      </div>
    </div>
  );
}

function PublishTab() {
  const q = useQuery(() => altar.board(), [], REFRESH);
  const items = q.data?.toPublish ?? [];
  if (!q.data) return <Empty>{ru.common.loading}</Empty>;
  if (!items.length) return <Empty>{t.toPublishEmpty}</Empty>;
  return (
    <div className="altar__pubs">
      {items.map((i) => (
        <PublishRow key={i.id} item={i} onDone={q.reload} />
      ))}
    </div>
  );
}

function NichesTab() {
  const q = useQuery(() => altar.stats(), [], REFRESH);
  if (!q.data) return <Empty>{ru.common.loading}</Empty>;
  if (!q.data.length) return <Empty>{t.nichesEmpty}</Empty>;
  const h = t.nicheCols;
  return (
    <table className="altar__table">
      <thead>
        <tr>
          <th>{h.niche}</th>
          <th>{h.pipeline}</th>
          <th>{h.waiting}</th>
          <th>{h.approved}</th>
          <th>{h.published}</th>
          <th>{h.redo}</th>
          <th>{h.rejected}</th>
        </tr>
      </thead>
      <tbody>
        {q.data.map((s) => (
          <tr key={`${s.niche}|${s.pipeline}`}>
            <td>{s.niche || <span className="dim">{t.noNiche}</span>}</td>
            <td className="dim">{s.pipeline}</td>
            <td>{s.waiting}</td>
            <td>{s.approved}</td>
            <td>{s.published}</td>
            <td>{s.redo}</td>
            <td>{s.rejected}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ArchiveTab() {
  const q = useQuery(() => altar.list({}), [], REFRESH);
  const items = (q.data ?? []).filter((i) => i.status !== 'waiting');
  if (!q.data) return <Empty>{ru.common.loading}</Empty>;
  if (!items.length) return <Empty>{t.nichesEmpty}</Empty>;
  return (
    <div className="altar__archive">
      {items.map((i) => (
        <div key={i.id} className="altar__arow">
          <Badge tone={i.status === 'published' ? 'ok' : i.status === 'rejected' ? 'warn' : 'default'}>{t.statuses[i.status]}</Badge>
          <span className="altar__kind mono">{t.kinds[i.kind]}</span>
          <span className="altar__rowtitle">{i.title}</span>
          <span className="dim">{[i.niche, i.pipeline].filter(Boolean).join(' · ')}</span>
          {i.note && <span className="dim altar__note">«{i.note}»</span>}
          {i.url && (
            <a className="mono" href={i.url} target="_blank" rel="noreferrer">
              ↗
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

function AltarScreen() {
  const [tab, setTab] = useState<Tab>('wait');
  const q = useQuery(() => altar.board(), [], REFRESH);
  const c = q.data?.counts;
  const waiting = c ? c.altar + c.letter + c.proposal + c.action : 0;
  const toPublish = q.data?.toPublish.length ?? 0;
  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['wait', 'publish', 'niches', 'archive']);
  return (
    <div className="screen altar">
      <ScreenHeader title={t.title} meta={q.data ? t.meta(waiting, toPublish) : undefined} />
      <div className="screen__body" ref={swapRef}>
        <Tabs
          tabs={[
            { id: 'wait', label: t.tabs.wait, count: waiting },
            { id: 'publish', label: t.tabs.publish, count: toPublish },
            { id: 'niches', label: t.tabs.niches },
            { id: 'archive', label: t.tabs.archive },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'wait' && <WaitTab />}
        {tab === 'publish' && <PublishTab />}
        {tab === 'niches' && <NichesTab />}
        {tab === 'archive' && <ArchiveTab />}
      </div>
    </div>
  );
}

export default defineUi({ id: 'altar', title: ru.nav.altar, sigil: 'fleur', Screen: AltarScreen });
