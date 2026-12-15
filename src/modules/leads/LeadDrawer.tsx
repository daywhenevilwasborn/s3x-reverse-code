import { useState } from 'react';
import { extractEmail } from '@shared/email';
import { NextLeadModal } from './NextLead';
import { BounceModal } from './BounceModal';
import { shellContract } from '@shared/contracts/core';
import { canWriteFirst, LANGUAGES, LEAD_CHANNELS, LEAD_STATUSES, type Language, type LeadChannel, type LeadStatus } from '@shared/domain';
import { Badge, Button, ConfirmButton, DateInput, Drawer, Empty, Field, Input, LogLine, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { leadsContract, type Lead } from './contract';
import { detectChannel } from './csv';
import { reachLabel } from './ChannelBadge';
import { reachOf } from '@shared/reach';
import { LinkedNotes } from '@modules/notes/ui-api';
import { AuditPitch } from './AuditPitch';
import { SeoPanel } from './SeoPanel';
import { useChanged } from '@renderer/lib/use-changed';

const leads = api(leadsContract);
const shell = api(shellContract);

interface LeadForm {
  name: string;
  channel: LeadChannel;
  url: string;
  contact: string;
  niche: string;
  city: string;
  language: Language;
  status: LeadStatus;
  notes: string;
  nextFollowUpOn: string | null;
}

const EMPTY: LeadForm = { name: '', channel: 'facebook', url: '', contact: '', niche: '', city: '', language: 'pl', status: 'new', notes: '', nextFollowUpOn: null };

const toForm = (l: Lead): LeadForm => ({
  name: l.name,
  channel: l.channel,
  url: l.url,
  contact: l.contact,
  niche: l.niche,
  city: l.city,
  language: l.language,
  status: l.status,
  notes: l.notes,
  nextFollowUpOn: l.nextFollowUpOn,
});

export const statusTone = (status: LeadStatus): 'ok' | 'warn' | 'accent' | 'default' =>
  status === 'won' ? 'ok' : status === 'replied' || status === 'call' ? 'accent' : status === 'queued' ? 'accent' : 'default';

/** Create / edit one lead; shows the history of messages marked as sent. */
export function LeadDrawer({ id, onClose }: { id: number | 'new' | null; onClose: () => void }) {
  const detail = useQuery(() => (typeof id === 'number' ? leads.get({ id }) : Promise.resolve(null)), [id], ['leads']);
  const form = useForm<LeadForm>(EMPTY);
  const [bounceOpen, setBounceOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [siteBusy, setSiteBusy] = useState(false);
  const [writeOpen, setWriteOpen] = useState(false);
  const lead = detail.data?.lead;

  // a new lead, or a fresh copy of the saved one, fills the form (from the first render on)
  if (useChanged(`${id}|${lead?.updatedAt ?? ''}`, true)) {
    if (id === 'new') form.reset(EMPTY);
    else if (lead && lead.id === id) form.reset(toForm(lead));
  }

  if (id === null) return null;
  const v = form.values;
  const ways = reachOf(v.url, v.contact);
  const best = detectChannel(v.url, v.contact);
  const reachHint = ways.length ? ru.leads.reachHint(ways.map(reachLabel).join(' · '), best !== 'other' && best !== v.channel ? ru.enums.leadChannel[best] ?? best : null) : undefined;

  const save = async () => {
    try {
      if (id === 'new') {
        const created = await leads.create(v);
        notify(ru.leads.created, 'ok');
        onClose();
        return created;
      }
      await leads.update({ id, patch: v });
      notify(ru.common.saved, 'ok');
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
    return null;
  };

  const remove = async () => {
    if (typeof id !== 'number') return;
    try {
      await leads.remove({ id });
      notify(ru.common.deleted);
      onClose();
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const markReplied = async () => {
    if (typeof id !== 'number') return;
    try {
      await leads.update({ id, patch: { status: 'replied' } });
      notify(ru.common.saved, 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const verify = async () => {
    if (typeof id !== 'number') return;
    setChecking(true);
    try {
      const checked = await leads.verifyEmail({ id });
      notify(ru.leads.email.verified(ru.leads.email.state[checked.emailState] ?? checked.emailState), checked.emailState === 'bad' ? 'warn' : 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setChecking(false);
    }
  };

  const analyze = async () => {
    if (typeof id !== 'number') return;
    setSiteBusy(true);
    try {
      const result = await leads.analyzeSite({ id });
      notify(`${ru.leads.site.done(result.problems.length)}${result.problems.length ? ` (${result.problems.map((p) => ru.leads.site.problems[p] ?? p).join(', ')})` : ''}`, result.problems.length ? 'ok' : 'default');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setSiteBusy(false);
    }
  };

  const optOut = async () => {
    if (typeof id !== 'number') return;
    try {
      const closed = await leads.optOut({ id });
      notify(ru.leads.email.optedOut(closed.name), 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  const hasAddress = extractEmail(v.contact) !== null;

  return (
    <Drawer
      open
      title={id === 'new' ? ru.leads.newLead : ru.leads.lead(id)}
      meta={
        lead ? (
          <>
            <Badge tone={statusTone(lead.status)}>{ru.enums.leadStatus[lead.status]}</Badge>
            {lead.doNotContact && <Badge tone="warn">{ru.leads.email.doNotContact}</Badge>}
          </>
        ) : undefined
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" onClick={() => void save()} disabled={!form.dirty && id !== 'new'}>
            {ru.common.save}
          </Button>
          {typeof id === 'number' && lead && lead.status !== 'replied' && <Button onClick={() => void markReplied()}>{ru.leads.markReplied}</Button>}
          <span className="grow" />
          {typeof id === 'number' && <ConfirmButton onConfirm={() => void remove()}>{ru.common.delete}</ConfirmButton>}
        </>
      }
    >
      <Field label={ru.leads.fields.name} error={form.errors['name']}>
        <Input value={v.name} invalid={!!form.errors['name']} onChange={(e) => form.set('name', e.target.value)} autoFocus={id === 'new'} />
      </Field>
      <div className="grid-2">
        <Field label={ru.leads.fields.channel} hint={reachHint}>
          <Select value={v.channel} options={LEAD_CHANNELS.map((c) => ({ value: c, label: ru.enums.leadChannel[c] ?? c }))} onChange={(c) => form.set('channel', c)} />
        </Field>
        <Field label={ru.leads.fields.status}>
          <Select value={v.status} options={LEAD_STATUSES.map((s) => ({ value: s, label: ru.enums.leadStatus[s] ?? s }))} onChange={(s) => form.set('status', s)} />
        </Field>
      </div>
      <Field label={ru.leads.fields.url} error={form.errors['url']}>
        <div className="row">
          <Input
            mono
            value={v.url}
            placeholder="https://"
            invalid={!!form.errors['url']}
            onChange={(e) => {
              form.set('url', e.target.value);
              if (id === 'new') form.set('channel', detectChannel(e.target.value, v.contact));
            }}
          />
          <Button small disabled={!v.url} onClick={() => void shell.openExternal({ url: v.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
            ↗
          </Button>
        </div>
      </Field>
      <Field label={ru.leads.fields.contact} hint={ru.leads.contactHint}>
        <div className="row">
          <Input mono value={v.contact} onChange={(e) => form.set('contact', e.target.value)} />
          <Button small disabled={!v.contact} onClick={() => void shell.copyText({ text: v.contact }).then(() => notify(ru.common.copied))}>
            {ru.common.copy}
          </Button>
        </div>
      </Field>
      {typeof id === 'number' && lead && (
        <div className="row row--wrap">
          {hasAddress && (
            <>
              <Badge tone={lead.emailState === 'ok' ? 'ok' : lead.emailState === 'bad' ? 'warn' : 'default'} title={lead.emailDetail}>
                {ru.leads.email.state[lead.emailState] ?? lead.emailState}
              </Badge>
              {lead.emailCheckedAt && <span className="dim mono">{ru.leads.email.checkedAt(formatDateTime(lead.emailCheckedAt))}</span>}
              <Button small busy={checking} onClick={() => void verify()}>
                {ru.leads.email.verify}
              </Button>
              {!lead.doNotContact && (
                <Button small onClick={() => setBounceOpen(true)}>
                  {ru.leads.email.bounce}
                </Button>
              )}
            </>
          )}
          {lead.url && (
            <Button small busy={siteBusy} onClick={() => void analyze()}>
              {ru.leads.site.analyze}
            </Button>
          )}
          {canWriteFirst(lead) && (
            <Button small variant="primary" onClick={() => setWriteOpen(true)}>
              {ru.leads.workflow.write}
            </Button>
          )}
          {!lead.doNotContact && (
            <Button small onClick={() => void optOut()}>
              {ru.leads.email.optOut}
            </Button>
          )}
        </div>
      )}
      {typeof id === 'number' && lead && lead.url && /^https?:\/\//i.test(lead.url) && <SeoPanel lead={lead} />}
      <div className="grid-2">
        <Field label={ru.leads.fields.niche} hint={ru.leads.nicheHint}>
          <Input value={v.niche} onChange={(e) => form.set('niche', e.target.value)} />
        </Field>
        <Field label={ru.leads.fields.city}>
          <Input value={v.city} onChange={(e) => form.set('city', e.target.value)} />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={ru.leads.fields.language}>
          <Select value={v.language} options={LANGUAGES.map((l) => ({ value: l, label: ru.enums.language[l] ?? l }))} onChange={(l) => form.set('language', l)} />
        </Field>
        <Field label={ru.leads.fields.nextFollowUp} error={form.errors['nextFollowUpOn']}>
          <DateInput value={v.nextFollowUpOn} onChange={(d) => form.set('nextFollowUpOn', d || null)} />
        </Field>
      </div>
      <Field label={ru.leads.fields.notes}>
        <Textarea rows={4} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
      {typeof id === 'number' && lead?.url && /^https?:\/\//i.test(lead.url) && <AuditPitch url={lead.url} language={v.language} onKeep={(text) => form.set('notes', `${v.notes}${v.notes ? '\n\n' : ''}${text}`)} />}
      {typeof id === 'number' && <LinkedNotes type="lead" id={id} />}
      {typeof id === 'number' && writeOpen && <NextLeadModal open leadId={id} onClose={() => setWriteOpen(false)} />}
      {typeof id === 'number' && <BounceModal open={bounceOpen} leadId={id} onClose={() => setBounceOpen(false)} />}
      {lead && (
        <div className="stack stack--tight">
          <div className="caps dim">{ru.leads.history}</div>
          <div className="row row--wrap dim mono">
            {lead.followUpsSent > 0 && <span>{ru.leads.followUpsSent(lead.followUpsSent)}</span>}
            {lead.cooldownUntil && <span className="warn">{ru.leads.cooldownUntil(formatDay(lead.cooldownUntil))}</span>}
          </div>
          {detail.data?.history.length ? (
            detail.data.history.map((h) => (
              <LogLine key={h.id} time={formatDay(h.day)}>
                &gt; {ru.leads.historyKind(h.kind, h.followUpNumber)} · {ru.enums.leadChannel[h.channel]} · {formatDateTime(h.sentAt)}
              </LogLine>
            ))
          ) : (
            <Empty>{ru.leads.noHistory}</Empty>
          )}
        </div>
      )}
    </Drawer>
  );
}
