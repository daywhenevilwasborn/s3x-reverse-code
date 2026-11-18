import { useEffect, useState } from 'react';
import { LEAD_CHANNELS, LEAD_STATUSES, type LeadChannel, type LeadStatus } from '@shared/domain';
import { leadArchetype } from '@shared/graph';
import { ChannelBadge } from './ChannelBadge';
import { ArchetypeIcon } from '@renderer/components/glyphs';
import { Button, Chip, Empty, Input, Modal, MoreMenu, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { isOverdue, relativeDay, todayKey } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useRowCursor } from '@renderer/lib/use-row-cursor';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { leadsContract, type ImportReport, type ImportSession } from './contract';
import { SCREEN_STATES, type ScreenState } from './screen';
import { BounceModal } from './BounceModal';
import { ImportWizard } from './ImportWizard';
import { LeadDrawer } from './LeadDrawer';
import { NextLeadModal } from './NextLead';
import { OutcomesModal } from './Outcomes';

const leads = api(leadsContract);

const toggle = <T,>(list: T[], value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

function LeadsScreen({ params }: ScreenProps) {
  const [q, setQ] = useState('');
  const [statuses, setStatuses] = useState<LeadStatus[]>([]);
  const [channels, setChannels] = useState<LeadChannel[]>([]);
  const [dueOnly, setDueOnly] = useState(false);
  const [screens, setScreens] = useState<ScreenState[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [openId, setOpenId] = useState<number | 'new' | null>(null);
  const [nextOpen, setNextOpen] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [wizard, setWizard] = useState<ImportSession | null>(null);
  const [bounceOpen, setBounceOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [siteChecking, setSiteChecking] = useState(false);
  const [outcomesOpen, setOutcomesOpen] = useState(false);

  useEffect(() => {
    if (params.tab === 'next' || params.action === 'next') setNextOpen(true);
    if (params.tab === 'due') setDueOnly(true);
    if (params.action === 'create') setOpenId('new');
    if (params.id !== undefined) setOpenId(params.id);
  }, [params.nonce, params.tab, params.action, params.id]);

  const query = {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(statuses.length ? { statuses } : {}),
    ...(channels.length ? { channels } : {}),
    ...(dueOnly ? { dueOnly } : {}),
    ...(screens.length ? { screens, sort: 'reason' as const } : {}),
  };
  const list = useQuery(() => leads.list({ ...query, limit: 1000 }), [q, statuses.join(), channels.join(), dueOnly, screens.join()], ['leads']);
  const screenStats = useQuery(() => leads.screenStats(), [], ['leads']);
  const outreach = useQuery(() => leads.outreach(), [], ['leads', 'settings']);
  const linked = useQuery(() => leads.importLinked(), [], ['leads']);
  const items = list.data?.items ?? [];

  const enqueue = async () => {
    try {
      const n = await leads.enqueue({ ids: [...selected] });
      notify(ru.leads.enqueued(n), 'ok');
      setSelected(new Set());
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const importFile = async () => {
    try {
      setWizard(await leads.importOpen());
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const refreshFromFile = async () => {
    try {
      const result = await leads.importRefresh();
      if (result) notify(ru.leads.importDone(result.imported, result.duplicates, result.errors.length, result.updated), result.errors.length ? 'warn' : 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const verifyQueue = async () => {
    setVerifying(true);
    try {
      const result = await leads.verifyQueue();
      notify(ru.leads.email.verifyQueueDone(result.checked, result.results.filter((r) => r.state === 'bad').length), 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setVerifying(false);
    }
  };

  const analyzeSites = async () => {
    setSiteChecking(true);
    try {
      const result = await leads.analyzeBatch();
      notify(ru.leads.site.batchDone(result.checked, result.withFinding, result.strong), 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setSiteChecking(false);
    }
  };

  const exportCsv = async () => {
    try {
      const result = await leads.exportCsv(query);
      if (result) notify(ru.leads.exportDone(result.count), 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const allSelected = items.length > 0 && items.every((l) => selected.has(l.id));
  const nav = useRowCursor(items.length, {
    onOpen: (i) => items[i] && setOpenId(items[i]!.id),
    onToggle: (i) => items[i] && setSelected((s) => new Set(toggle([...s], items[i]!.id))),
  });
  const today = todayKey();

  return (
    <div className="screen">
      <ScreenHeader
        title={ru.leads.title}
        meta={list.data ? ru.leads.shown(items.length, list.data.total) : undefined}
        actions={
          <>
            {/* the rare data work lives behind «Ещё»; the title row keeps what is used every day (18.11) */}
            <MoreMenu
              items={[
                !!linked.data && { label: ru.leads.refresh(linked.data.file), onClick: () => void refreshFromFile() },
                { label: ru.leads.import, onClick: () => void importFile() },
                { label: ru.leads.export, onClick: () => void exportCsv() },
                { label: ru.leads.email.verifyQueue, onClick: () => void verifyQueue(), busy: verifying },
                { label: ru.leads.site.analyzeBatch, onClick: () => void analyzeSites(), busy: siteChecking },
              ]}
            />
            <Button onClick={() => setBounceOpen(true)}>{ru.leads.email.bounce}</Button>
            <Button onClick={() => setOutcomesOpen(true)}>{ru.leads.outcomes.button}</Button>
            <Button onClick={() => setOpenId('new')}>+ {ru.leads.add}</Button>
            <Button variant="primary" onClick={() => setNextOpen(true)}>
              {ru.leads.next}
            </Button>
          </>
        }
      />
      <div className="screen__toolbar">
        <Input style={{ width: 220 }} placeholder={ru.leads.searchPlaceholder} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="chips">
          {LEAD_STATUSES.map((s) => (
            <Chip key={s} active={statuses.includes(s)} onClick={() => setStatuses((v) => toggle(v, s))}>
              {ru.enums.leadStatus[s]}
            </Chip>
          ))}
        </div>
        <div className="chips">
          {LEAD_CHANNELS.map((c) => (
            <Chip key={c} active={channels.includes(c)} onClick={() => setChannels((v) => toggle(v, c))}>
              {ru.enums.leadChannel[c]}
            </Chip>
          ))}
          <Chip active={dueOnly} onClick={() => setDueOnly((v) => !v)}>
            {ru.leads.dueOnly}
          </Chip>
        </div>
        <div className="chips">
          {SCREEN_STATES.map((st) => (
            <Chip key={st} active={screens.includes(st)} onClick={() => setScreens((v) => toggle(v, st))} {...(screenStats.data ? { count: screenStats.data.counts[st] } : {})}>
              {ru.leads.screen.state[st]}
            </Chip>
          ))}
        </div>
        {selected.size > 0 && (
          <Button small variant="primary" onClick={() => void enqueue()}>
            {ru.leads.enqueue(selected.size)}
          </Button>
        )}
        {outreach.data && (
          <div className="meters-inline" style={{ marginLeft: 'auto' }}>
            {outreach.data.meters.map((m) => (
              <span key={m.channel} className={m.sent >= m.limit ? 'meters-inline__full' : undefined}>
                {ru.enums.leadChannel[m.channel]} {m.sent}/{m.limit}
              </span>
            ))}
          </div>
        )}
      </div>
      {screenStats.data && screenStats.data.active > 0 && (
        <div className="mono dim" style={{ padding: '4px var(--space-5)' }}>
          &gt; {ru.leads.screen.progress(screenStats.data.active - screenStats.data.counts.pending, screenStats.data.active)}
          {screenStats.data.counts.strong > 0 ? ` · ${ru.leads.screen.state.strong}: ${screenStats.data.counts.strong}` : ''}
          {screenStats.data.checkAlive > 0 ? ` · ${screenStats.data.checkAlive} с мёртвым сайтом: проверить, открыто ли` : ''}
        </div>
      )}
      <div className="screen__body screen__body--flush" tabIndex={0} onKeyDown={nav.onKeyDown}>
        {list.data && items.length === 0 ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{ru.leads.empty}</Empty>
          </div>
        ) : (
          <table className="table table--leads">
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  <input type="checkbox" className="check" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((l) => l.id)))} />
                </th>
                <th>{ru.leads.columns.name}</th>
                <th>{ru.leads.columns.channel}</th>
                <th>{ru.leads.columns.niche}</th>
                <th>{ru.leads.columns.city}</th>
                <th>{ru.leads.columns.status}</th>
                <th>{ru.leads.screen.column}</th>
                <th>{ru.leads.columns.lastContact}</th>
                <th>{ru.leads.columns.followUp}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((lead, index) => (
                <tr key={lead.id} data-row={index} className={cx(openId === lead.id && 'is-selected', nav.cursor === index && 'is-cursor')} onClick={() => { nav.setCursor(index); setOpenId(lead.id); }}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="check" checked={selected.has(lead.id)} onChange={() => setSelected((s) => new Set(toggle([...s], lead.id)))} />
                  </td>
                  <td title={lead.name}>{lead.name}</td>
                  <td>
                    <ChannelBadge lead={lead} />
                  </td>
                  <td className="muted" title={lead.niche}>{lead.niche}</td>
                  <td className="muted" title={lead.city}>{lead.city}</td>
                  <td>
                    <span className="statuschip">
                      <ArchetypeIcon kind={leadArchetype({ ...lead, followUpsSent: lead.followUpsSent, updatedAt: lead.updatedAt }, today, null)} size={13} />
                      {ru.enums.leadStatus[lead.status]}
                    </span>
                  </td>
                  <td className={cx('mono', lead.screenState === 'strong' ? undefined : 'dim', lead.screenState === 'gone' && 'warn')} title={ru.leads.screen.hint[lead.screenState]}>
                    {lead.screenState === 'pending' ? '…' : `${ru.leads.screen.state[lead.screenState]}${lead.screenState === 'strong' || lead.screenState === 'weak' ? ` · ${lead.screenScore}` : ''}`}
                  </td>
                  <td className="mono dim">{lead.lastContactOn ? relativeDay(lead.lastContactOn) : '—'}</td>
                  <td className={cx('mono', lead.status === 'sent' && isOverdue(lead.nextFollowUpOn) && 'warn')}>
                    {lead.nextFollowUpOn ? relativeDay(lead.nextFollowUpOn) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <LeadDrawer id={openId} onClose={() => setOpenId(null)} />
      <ImportWizard session={wizard} onClose={() => setWizard(null)} />
      <BounceModal open={bounceOpen} onClose={() => setBounceOpen(false)} />
      <OutcomesModal open={outcomesOpen} onClose={() => setOutcomesOpen(false)} />
      <NextLeadModal open={nextOpen} onClose={() => setNextOpen(false)} />
      <Modal open={report !== null} title={ru.leads.importErrors} onClose={() => setReport(null)}>
        {report && report.unknownColumns.length > 0 && <div className="warn mono">{ru.leads.unknownColumns(report.unknownColumns.join(', '))}</div>}
        {report?.errors.map((e) => (
          <div key={e.line} className="mono">
            &gt; {report.file}:{e.line} — {e.message}
          </div>
        ))}
      </Modal>
    </div>
  );
}

export default defineUi({
  id: 'leads',
  title: ru.nav.leads,
  sigil: 'ring',
  Screen: LeadsScreen,
  commands: () => [
    { id: 'leads:next', title: ru.palette.nextLead, keywords: 'outreach next', run: () => useNav.getState().go('leads', { action: 'next' }) },
    { id: 'leads:new', title: ru.palette.newLead, keywords: 'lead создать', run: () => useNav.getState().go('leads', { action: 'create' }) },
  ],
});
