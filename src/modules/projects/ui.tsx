import { useRef, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { CURRENCY_SUGGESTIONS, PAYMENT_STATUSES, PROJECT_KINDS, PROJECT_STAGES, type PaymentStatus, type ProjectKind, type ProjectStage } from '@shared/domain';
import { Badge, Button, Chip, ConfirmButton, DateInput, Drawer, Empty, Field, Input, LogLine, NumberInput, ScreenHeader, Select, Tabs, Textarea, Toggle } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDay, formatMoney, formatTime, isOverdue, relativeDay } from '@renderer/lib/format';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { useRowCursor } from '@renderer/lib/use-row-cursor';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { LinkedNotes } from '@modules/notes/ui-api';
import { projectsContract, type Client, type Project, type ProjectEvent, type ProjectLink } from './contract';
import { useArrival, useChanged } from '@renderer/lib/use-changed';

const projects = api(projectsContract);
const shell = api(shellContract);

export const stageTone = (stage: ProjectStage): 'ok' | 'accent' | 'default' => (stage === 'paid' ? 'ok' : stage === 'delivered' ? 'accent' : 'default');
const paymentTone = (status: PaymentStatus): 'ok' | 'warn' | 'default' => (status === 'paid' ? 'ok' : status === 'partial' ? 'default' : 'warn');

interface ProjectForm {
  title: string;
  kind: ProjectKind;
  clientId: number | null;
  stage: ProjectStage;
  price: number | null;
  currency: string;
  deadline: string | null;
  paymentStatus: PaymentStatus;
  links: ProjectLink[];
  invoiceNote: string;
  notes: string;
}

const EMPTY: ProjectForm = { title: '', kind: 'project', clientId: null, stage: 'brief', price: null, currency: 'PLN', deadline: null, paymentStatus: 'unpaid', links: [], invoiceNote: '', notes: '' };

const toForm = (p: Project): ProjectForm => ({
  title: p.title,
  kind: p.kind,
  clientId: p.clientId,
  stage: p.stage,
  price: p.price,
  currency: p.currency,
  deadline: p.deadline,
  paymentStatus: p.paymentStatus,
  links: p.links,
  invoiceNote: p.invoiceNote,
  notes: p.notes,
});

function eventText(event: ProjectEvent): string {
  const p = event.params;
  switch (event.kind) {
    case 'created':
      return ru.projects.events.created(p['stage'] ?? 'brief');
    case 'stage':
      return ru.projects.events.stage(p['from'] ?? '', p['to'] ?? '');
    case 'payment':
      return ru.projects.events.payment(p['from'] ?? '', p['to'] ?? '');
    case 'deadline':
      return ru.projects.events.deadline(p['from'] ?? null, p['to'] ?? null);
    case 'note':
      return event.text;
  }
}

function ProjectDrawer({ id, clients, onClose }: { id: number | 'new' | null; clients: Client[]; onClose: () => void }) {
  const detail = useQuery(() => (typeof id === 'number' ? projects.get({ id }) : Promise.resolve(null)), [id], ['projects']);
  const form = useForm<ProjectForm>(EMPTY);
  const [note, setNote] = useState('');
  const project = detail.data?.project;

  // a new project, or a fresh copy of the saved one, fills the form (from the first render on)
  if (useChanged(`${id}|${project?.updatedAt ?? ''}`, true)) {
    if (id === 'new') form.reset(EMPTY);
    else if (project && project.id === id) form.reset(toForm(project));
  }

  if (id === null) return null;
  const v = form.values;

  const save = async () => {
    try {
      if (id === 'new') {
        await projects.create(v);
        notify(ru.common.saved, 'ok');
        onClose();
      } else {
        await projects.update({ id, patch: v });
        notify(ru.common.saved, 'ok');
      }
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };

  const addNote = async () => {
    if (typeof id !== 'number' || !note.trim()) return;
    try {
      await projects.addNote({ id, text: note.trim() });
      setNote('');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const setLink = (index: number, patch: Partial<ProjectLink>) =>
    form.set(
      'links',
      v.links.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    );

  return (
    <Drawer
      open
      title={id === 'new' ? ru.projects.newProject : ru.projects.project(id)}
      meta={project ? <Badge tone={stageTone(project.stage)}>{ru.enums.projectStage[project.stage]}</Badge> : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" onClick={() => void save()} disabled={!form.dirty && id !== 'new'}>
            {ru.common.save}
          </Button>
          <span className="grow" />
          {typeof id === 'number' && (
            <ConfirmButton onConfirm={() => void projects.remove({ id }).then(onClose).catch((e: unknown) => notify(errorText(e), 'warn'))}>{ru.common.delete}</ConfirmButton>
          )}
        </>
      }
    >
      <Field label={ru.projects.fields.title} error={form.errors['title']}>
        <Input value={v.title} onChange={(e) => form.set('title', e.target.value)} autoFocus={id === 'new'} />
      </Field>
      <div className="grid-2">
        <Field label={ru.projects.fields.client} error={form.errors['clientId']}>
          <Select
            value={v.clientId === null ? '' : String(v.clientId)}
            options={[{ value: '', label: ru.projects.noClient }, ...clients.map((c) => ({ value: String(c.id), label: c.name }))]}
            onChange={(value) => form.set('clientId', value ? Number(value) : null)}
          />
        </Field>
        <Field label={ru.projects.fields.kind}>
          <Select value={v.kind} options={PROJECT_KINDS.map((k) => ({ value: k, label: ru.enums.projectKind[k] ?? k }))} onChange={(k) => form.set('kind', k)} />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={ru.projects.fields.stage}>
          <Select value={v.stage} options={PROJECT_STAGES.map((s) => ({ value: s, label: ru.enums.projectStage[s] ?? s }))} onChange={(s) => form.set('stage', s)} />
        </Field>
        <Field label={ru.projects.fields.deadline} error={form.errors['deadline']}>
          <DateInput value={v.deadline} onChange={(d) => form.set('deadline', d || null)} />
        </Field>
      </div>
      <div className="grid-3">
        <Field label={ru.projects.fields.price} error={form.errors['price']}>
          <NumberInput value={v.price} invalid={!!form.errors['price']} onChange={(n) => form.set('price', n)} />
        </Field>
        <Field label={ru.projects.fields.currency} error={form.errors['currency']}>
          <Input mono list="currencies" value={v.currency} onChange={(e) => form.set('currency', e.target.value.toUpperCase())} />
          <datalist id="currencies">
            {CURRENCY_SUGGESTIONS.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label={ru.projects.fields.paymentStatus}>
          <Select value={v.paymentStatus} options={PAYMENT_STATUSES.map((s) => ({ value: s, label: ru.enums.paymentStatus[s] ?? s }))} onChange={(s) => form.set('paymentStatus', s)} />
        </Field>
      </div>
      <div className="stack stack--tight">
        <div className="row">
          <span className="caps dim">{ru.projects.links}</span>
          <Button small onClick={() => form.set('links', [...v.links, { label: '', url: '' }])}>
            + {ru.projects.addLink}
          </Button>
        </div>
        {form.errors['links'] && <div className="warn mono">&gt; {form.errors['links']}</div>}
        {v.links.map((link, i) => (
          <div key={i} className="row">
            <Input style={{ width: 110 }} placeholder={ru.projects.linkLabel} value={link.label} onChange={(e) => setLink(i, { label: e.target.value })} />
            <Input mono placeholder="https://" value={link.url} onChange={(e) => setLink(i, { url: e.target.value })} />
            <Button small disabled={!link.url} onClick={() => void shell.openExternal({ url: link.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
              ↗
            </Button>
            <Button small variant="ghost" onClick={() => form.set('links', v.links.filter((_, j) => j !== i))}>
              ✕
            </Button>
          </div>
        ))}
      </div>
      <Field label={ru.projects.fields.invoiceNote} hint={ru.projects.invoiceHint}>
        <Textarea rows={2} value={v.invoiceNote} onChange={(e) => form.set('invoiceNote', e.target.value)} />
      </Field>
      <Field label={ru.projects.fields.notes}>
        <Textarea rows={4} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
      {typeof id === 'number' && <LinkedNotes type="project" id={id} />}
      {typeof id === 'number' && (
        <div className="stack stack--tight">
          <div className="caps dim">{ru.projects.timeline}</div>
          <div className="row">
            <Input placeholder={ru.projects.notePlaceholder} value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void addNote()} />
            <Button small onClick={() => void addNote()} disabled={!note.trim()}>
              {ru.projects.addNote}
            </Button>
          </div>
          {detail.data?.events.map((event) => (
            <div key={event.id} className="row">
              <LogLine time={formatDay(event.at.slice(0, 10))}>
                &gt; {eventText(event)} <span className="dim">· {formatTime(event.at)}</span>
              </LogLine>
              {event.kind === 'note' && (
                <Button small variant="ghost" style={{ marginLeft: 'auto' }} onClick={() => void projects.removeEvent({ id: event.id })}>
                  ✕
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

function ClientDrawer({ client, onClose }: { client: Client | 'new' | null; onClose: () => void }) {
  const form = useForm({ name: '', contact: '', email: '', notes: '' });
  if (useChanged(client, true)) {
    if (client === 'new' || client === null) form.reset({ name: '', contact: '', email: '', notes: '' });
    else form.reset({ name: client.name, contact: client.contact, email: client.email, notes: client.notes });
  }
  if (client === null) return null;
  const v = form.values;
  const save = async () => {
    try {
      await projects.saveClient({ ...(client !== 'new' ? { id: client.id } : {}), ...v });
      notify(ru.common.saved, 'ok');
      onClose();
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };
  return (
    <Drawer
      open
      title={client === 'new' ? ru.projects.newClient : ru.projects.client(client.id)}
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" onClick={() => void save()}>
            {ru.common.save}
          </Button>
          <span className="grow" />
          {client !== 'new' && (
            <ConfirmButton onConfirm={() => void projects.removeClient({ id: client.id }).then(onClose).catch((e: unknown) => notify(errorText(e), 'warn'))}>{ru.common.delete}</ConfirmButton>
          )}
        </>
      }
    >
      <Field label={ru.projects.fields.name} error={form.errors['name']}>
        <Input value={v.name} onChange={(e) => form.set('name', e.target.value)} autoFocus />
      </Field>
      <Field label={ru.projects.fields.contact}>
        <Input value={v.contact} onChange={(e) => form.set('contact', e.target.value)} />
      </Field>
      <Field label={ru.projects.fields.email} error={form.errors['email']}>
        <Input mono value={v.email} onChange={(e) => form.set('email', e.target.value)} />
      </Field>
      <Field label={ru.projects.fields.notes}>
        <Textarea rows={5} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
    </Drawer>
  );
}

const money = (amount: number, currency: string): string => {
  try {
    return new Intl.NumberFormat(uiLocale(), { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
};

/** What has been earned: per currency, by month, and the latest payments. Counted from the projects' price and payment status. */
function IncomeReport() {
  const z = ru.projects.income;
  const income = useQuery(() => projects.income(), [], ['projects']);
  const data = income.data;
  if (!data) return <Empty>{ru.common.loading}</Empty>;
  if (data.totals.length === 0) return <Empty>{z.empty}</Empty>;
  return (
    <div className="stack" style={{ padding: 'var(--space-6)' }}>
      <div className="dim mono">&gt; {z.note}</div>
      <div className="row row--wrap" style={{ gap: 36 }}>
        {data.totals.map((t) => (
          <div key={t.currency} className="stack stack--tight" style={{ minWidth: 220 }}>
            <div className="caps dim">{t.currency}</div>
            <div style={{ fontSize: 26 }}>{money(t.paid, t.currency)}</div>
            <div className="dim mono">{z.paid(t.count)}</div>
            <div className="mono">{z.waiting}: {money(t.waiting, t.currency)}</div>
            <div className="dim mono">{z.inWork}: {money(t.inWork, t.currency)}</div>
          </div>
        ))}
      </div>
      <div className="caps dim">{z.byMonth}</div>
      {data.months.length === 0 ? (
        <Empty>{z.noPayments}</Empty>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{z.month}</th>
              <th className="num">{z.amount}</th>
              <th className="num">{z.projectsCount}</th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((m) => (
              <tr key={`${m.month}|${m.currency}`}>
                <td className="mono">{m.month}</td>
                <td className="num">{money(m.paid, m.currency)}</td>
                <td className="num">{m.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.recent.length > 0 && (
        <>
          <div className="caps dim">{z.recent}</div>
          <table className="table">
            <tbody>
              {data.recent.map((r) => (
                <tr key={r.id}>
                  <td>{r.title}</td>
                  <td className="dim">{r.client ?? '—'}</td>
                  <td className="num">{money(r.price, r.currency)}</td>
                  <td className="mono dim">{r.paidAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function ProjectsScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<'projects' | 'clients' | 'income'>('projects');
  const [q, setQ] = useState('');
  const [stages, setStages] = useState<ProjectStage[]>([]);
  const [activeOnly, setActiveOnly] = useState(false);
  const [openId, setOpenId] = useState<number | 'new' | null>(null);
  const [client, setClient] = useState<Client | 'new' | null>(null);

  const list = useQuery(
    () => projects.list({ ...(q.trim() ? { q: q.trim() } : {}), ...(stages.length ? { stages } : {}), ...(activeOnly ? { activeOnly } : {}) }),
    [q, stages.join(), activeOnly],
    ['projects'],
  );
  const clients = useQuery(() => projects.clients(), [], ['projects']);

  if (useArrival(params)) {
    if (params.tab === 'clients') setTab('clients');
    if (params.action === 'create') setOpenId('new');
    if (params.id !== undefined) {
      if (params.tab === 'clients') setClient(clients.data?.find((c) => c.id === params.id) ?? null);
      else {
        setTab('projects');
        setOpenId(params.id);
      }
    }
  }

  const items = list.data ?? [];
  const nav = useRowCursor(tab === 'projects' ? items.length : (clients.data?.length ?? 0), {
    onOpen: (i) => (tab === 'projects' ? items[i] && setOpenId(items[i]!.id) : clients.data?.[i] && setClient(clients.data[i]!)),
  });
  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['projects', 'clients', 'income']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader
        title={ru.projects.title}
        actions={tab === 'projects' ? <Button onClick={() => setOpenId('new')}>+ {ru.projects.add}</Button> : <Button onClick={() => setClient('new')}>+ {ru.projects.addClient}</Button>}
      />
      <div className="screen__toolbar">
        <Tabs
          tabs={[
            { id: 'projects', label: ru.projects.tabs['projects'] ?? '', count: items.length },
            { id: 'clients', label: ru.projects.tabs['clients'] ?? '', count: clients.data?.length ?? 0 },
            { id: 'income', label: ru.projects.tabs['income'] ?? '' },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'projects' && (
          <>
            <Input style={{ width: 200 }} placeholder={ru.projects.searchPlaceholder} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="chips">
              {PROJECT_STAGES.map((s) => (
                <Chip key={s} active={stages.includes(s)} onClick={() => setStages((v) => (v.includes(s) ? v.filter((x) => x !== s) : [...v, s]))}>
                  {ru.enums.projectStage[s]}
                </Chip>
              ))}
            </div>
            <Toggle checked={activeOnly} onChange={setActiveOnly} label={ru.projects.activeOnly} />
          </>
        )}
      </div>
      <div key={tab} className="screen__body screen__body--flush" tabIndex={0} onKeyDown={nav.onKeyDown}>
        {tab === 'income' ? (
          <IncomeReport />
        ) : tab === 'projects' ? (
          items.length === 0 && list.data ? (
            <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
              <Empty>{ru.projects.empty}</Empty>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{ru.projects.columns.title}</th>
                  <th>{ru.projects.columns.client}</th>
                  <th>{ru.projects.columns.stage}</th>
                  <th>{ru.projects.columns.deadline}</th>
                  <th className="num">{ru.projects.columns.price}</th>
                  <th>{ru.projects.columns.payment}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((p, index) => {
                  const closed = p.stage === 'delivered' || p.stage === 'paid';
                  return (
                    <tr key={p.id} data-row={index} className={cx(openId === p.id && 'is-selected', nav.cursor === index && 'is-cursor')} onClick={() => { nav.setCursor(index); setOpenId(p.id); }}>
                      <td>
                        {p.kind === 'order' && <Badge>{ru.enums.projectKind['order']}</Badge>} {p.title}
                      </td>
                      <td className="muted">{p.clientName ?? '—'}</td>
                      <td>
                        <Badge tone={stageTone(p.stage)}>{ru.enums.projectStage[p.stage]}</Badge>
                      </td>
                      <td className={cx('mono', !closed && isOverdue(p.deadline) && 'warn')}>{p.deadline ? relativeDay(p.deadline) : '—'}</td>
                      <td className="num">{formatMoney(p.price, p.currency)}</td>
                      <td>
                        <Badge tone={paymentTone(p.paymentStatus)}>{ru.enums.paymentStatus[p.paymentStatus]}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : clients.data && clients.data.length === 0 ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{ru.projects.emptyClients}</Empty>
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{ru.projects.clientColumns.name}</th>
                <th>{ru.projects.clientColumns.contact}</th>
                <th>{ru.projects.clientColumns.email}</th>
                <th className="num">{ru.projects.clientColumns.projects}</th>
              </tr>
            </thead>
            <tbody>
              {(clients.data ?? []).map((c, index) => (
                <tr key={c.id} data-row={index} className={cx(nav.cursor === index && 'is-cursor')} onClick={() => { nav.setCursor(index); setClient(c); }}>
                  <td>{c.name}</td>
                  <td className="muted">{c.contact}</td>
                  <td className="mono muted">{c.email}</td>
                  <td className="num">{c.projectCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <ProjectDrawer id={openId} clients={clients.data ?? []} onClose={() => setOpenId(null)} />
      <ClientDrawer client={client} onClose={() => setClient(null)} />
    </div>
  );
}

export default defineUi({
  id: 'projects',
  title: ru.nav.projects,
  sigil: 'ring',
  Screen: ProjectsScreen,
  commands: () => [{ id: 'projects:new', title: ru.palette.newProject, keywords: 'project заказ', run: () => useNav.getState().go('projects', { action: 'create' }) }],
});
