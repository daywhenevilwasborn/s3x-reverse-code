import { useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Badge, Button, Chip, Empty, Field, Input, Modal, ScreenHeader, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { GATE_MIN_SCORE, USEME_DESC_MAX, USEME_TITLE_MAX, PAGES_LIMIT, WORK_TYPES, worksContract, type Work, type WorkType } from './contract';
import { useChanged } from '@renderer/lib/use-changed';

const works = api(worksContract);
const shell = api(shellContract);
const z = ru.works;

interface Form {
  slug: string;
  name: string;
  url: string;
  niche: string;
  kind: WorkType;
  shows: string;
  folder: string;
  cover: string;
  usemeTitle: string;
  descPl: string;
  descEn: string;
  notes: string;
}

const blank: Form = { slug: '', name: '', url: '', niche: '', kind: 'site', shows: '', folder: '', cover: '', usemeTitle: '', descPl: '', descEn: '', notes: '' };
const toForm = (w: Work): Form => ({ slug: w.slug, name: w.name, url: w.url, niche: w.niche, kind: w.kind, shows: w.shows, folder: w.folder, cover: w.cover, usemeTitle: w.usemeTitle, descPl: w.descPl, descEn: w.descEn, notes: w.notes });
const scoreTone = (n: number) => (n >= 80 ? 'ok' : n >= 55 ? 'accent' : 'warn');

function WorkModal({ open, work, onClose }: { open: boolean; work: Work | null; onClose: () => void }) {
  const [f, setF] = useState<Form>(blank);
  // opening the modal (or another work) fills the form from it, or blank for a new one
  if (useChanged(open ? (work ?? 'new') : null, true) && open) setF(work ? toForm(work) : blank);
  if (!open) return null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = () =>
    (work ? works.update({ id: work.id, patch: f }) : works.create(f))
      .then(() => {
        notify(ru.common.saved, 'ok');
        onClose();
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  const over = (s: string, max: number) => (s.length > max ? 'warn' : 'dim');
  return (
    <Modal open wide title={work ? work.name : z.add} onClose={onClose} footer={<Button variant="primary" disabled={!f.name.trim() || !f.slug.trim()} onClick={() => void save()}>{ru.common.save}</Button>}>
      <div className="stack">
        <div className="grid-2">
          <Field label={z.fields.name}>
            <Input value={f.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={z.fields.slug}>
            <Input mono value={f.slug} onChange={(e) => set('slug', e.target.value.toLowerCase())} />
          </Field>
        </div>
        <Field label={z.fields.url}>
          <Input mono placeholder="https://" value={f.url} onChange={(e) => set('url', e.target.value)} />
        </Field>
        <div className="grid-2">
          <Field label={z.fields.folder}>
            <Input mono value={f.folder} onChange={(e) => set('folder', e.target.value)} />
          </Field>
          <Field label={z.fields.cover}>
            <Input mono value={f.cover} onChange={(e) => set('cover', e.target.value)} />
          </Field>
        </div>
        <div className="grid-2">
          <Field label={z.fields.niche}>
            <Input value={f.niche} onChange={(e) => set('niche', e.target.value)} />
          </Field>
          <Field label={z.fields.kind}>
            <Select value={f.kind} options={WORK_TYPES.map((k) => ({ value: k, label: z.kinds[k] ?? k }))} onChange={(v) => set('kind', v)} />
          </Field>
        </div>
        <Field label={z.fields.shows}>
          <Textarea rows={2} value={f.shows} onChange={(e) => set('shows', e.target.value)} />
        </Field>
        <Field label={z.fields.usemeTitle}>
          <Input value={f.usemeTitle} onChange={(e) => set('usemeTitle', e.target.value)} />
          <span className={`mono ${over(f.usemeTitle, USEME_TITLE_MAX)}`}>{f.usemeTitle.length}/{USEME_TITLE_MAX}</span>
        </Field>
        <Field label={z.fields.descPl}>
          <Textarea rows={3} value={f.descPl} onChange={(e) => set('descPl', e.target.value)} />
          <span className={`mono ${over(f.descPl, USEME_DESC_MAX)}`}>{f.descPl.length}/{USEME_DESC_MAX}</span>
        </Field>
        <Field label={z.fields.descEn}>
          <Textarea rows={3} value={f.descEn} onChange={(e) => set('descEn', e.target.value)} />
          <span className={`mono ${over(f.descEn, USEME_DESC_MAX)}`}>{f.descEn.length}/{USEME_DESC_MAX}</span>
        </Field>
        <Field label={z.fields.notes}>
          <Textarea rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function WorksScreen() {
  const list = useQuery(() => works.list(), [], ['works']);
  const [editing, setEditing] = useState<Work | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<WorkType | null>(null);
  const all = list.data ?? [];
  const items = kind ? all.filter((w) => w.kind === kind) : all;
  const pages = new Set(all.filter((w) => /\.pages\.dev/.test(w.url)).map((w) => w.url)).size;

  const run = (key: string, job: () => Promise<string | void>) => {
    setBusy(key);
    job()
      .then((msg) => msg && notify(msg, 'ok'))
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(null));
  };
  const open = (url: string) => void shell.openExternal({ url }).catch((e: unknown) => notify(errorText(e), 'warn'));

  return (
    <div className="screen">
      <ScreenHeader
        title={z.title}
        meta={z.meta(all.length, all.filter((w) => w.live?.ok).length, all.filter((w) => w.onUseme === true).length)}
        actions={
          <div className="row row--wrap" style={{ gap: 8 }}>
            <Button busy={busy === 'live'} onClick={() => run('live', () => works.checkLive({}).then(() => z.liveDone))}>
              {z.checkAll}
            </Button>
            <Button busy={busy === 'useme'} onClick={() => run('useme', () => works.syncUseme().then((r) => z.usemeDone(r.listed.length, r.missing, r.extra)))}>
              {z.syncUseme}
            </Button>
            <Button busy={busy === 'pack'} onClick={() => run('pack', () => works.exportPack().then((r) => z.packDone(r.count, r.dir)))}>
              {z.pack}
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              + {z.add}
            </Button>
          </div>
        }
      />
      <div className="screen__toolbar">
        <div className="chips">
          {WORK_TYPES.map((k) => (
            <Chip key={k} active={kind === k} onClick={() => setKind((v) => (v === k ? null : k))}>
              {`${z.kinds[k] ?? k} ${all.filter((w) => w.kind === k).length}`}
            </Chip>
          ))}
        </div>
        <span className="mono dim">{z.pages(pages, PAGES_LIMIT)}</span>
      </div>
      <div className="screen__body screen__body--flush">
        {list.data && items.length === 0 ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{z.empty}</Empty>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{z.cols.work}</th>
                <th>{z.cols.live}</th>
                <th>{z.cols.quality}</th>
                <th>{z.cols.gate}</th>
                <th>{z.cols.places}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((w) => (
                <tr key={w.id} onClick={() => setEditing(w)}>
                  <td>
                    <b>{w.name}</b>
                    <div className="dim mono" style={{ fontSize: 11 }}>
                      {w.niche}
                    </div>
                    {w.shows && <div className="muted" style={{ whiteSpace: 'normal' }}>{w.shows}</div>}
                    {w.limits.length > 0 && <div className="warn mono" style={{ fontSize: 11 }}>⚠ {w.limits.join(' · ')}</div>}
                  </td>
                  <td>{w.live ? <Badge tone={w.live.ok ? 'ok' : 'warn'}>{w.live.ok ? `${w.live.ms} мс` : `нет (${w.live.status || 'без ответа'})`}</Badge> : <span className="dim">—</span>}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row" style={{ gap: 6 }}>
                      {w.quality ? <Badge tone={scoreTone(w.quality.score)}>{w.quality.score}</Badge> : <span className="dim">—</span>}
                      <Button small variant="ghost" busy={busy === `a${w.id}`} disabled={!w.url} onClick={() => run(`a${w.id}`, () => works.audit({ id: w.id }).then((x) => z.auditDone(x.name, x.quality?.score ?? 0)))}>
                        {z.audit}
                      </Button>
                    </div>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row" style={{ gap: 6 }} title={w.gate?.problems.join('\n')}>
                      {w.gate ? <Badge tone={w.gate.ok ? 'ok' : 'warn'}>{w.gate.ok ? `можно · ${w.gate.score}` : `стоп · ${w.gate.score}`}</Badge> : <span className="dim">—</span>}
                      <Button small variant="ghost" busy={busy === `g${w.id}`} disabled={!w.folder} onClick={() => run(`g${w.id}`, () => works.gate({ id: w.id }).then((r) => z.gateDone(w.name, r.ok, r.score, r.problems)))}>
                        {z.gate}
                      </Button>
                    </div>
                  </td>
                  <td>
                    <div className="row row--wrap" style={{ gap: 4 }}>
                      <Badge tone={w.coverState === 'ok' ? 'ok' : 'warn'}>{z.cover[w.coverState]}</Badge>
                      <Badge tone={w.inHub === false ? 'warn' : w.inHub ? 'ok' : 'default'}>{z.hub}</Badge>
                      <Badge tone={w.onUseme === false ? 'warn' : w.onUseme ? 'ok' : 'default'}>Useme</Badge>
                    </div>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {w.url && (
                      <Button small onClick={() => open(w.url)}>
                        ↗
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mono dim" style={{ padding: 'var(--space-4) var(--space-5)', fontSize: 11, maxWidth: 820 }}>
          {z.note(GATE_MIN_SCORE)}
        </div>
      </div>
      <WorkModal open={adding || editing !== null} work={editing} onClose={() => { setAdding(false); setEditing(null); }} />
    </div>
  );
}

export default defineUi({ id: 'works', title: ru.nav.works, sigil: 'spade', Screen: WorksScreen });
