import { useEffect, useEffectEvent, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { ChannelBadge } from './ChannelBadge';
import { Badge, Button, Chip, Empty, Field, Input, Modal, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDay } from '@renderer/lib/format';
import { notify } from '@renderer/store/ui';
import { leadsContract, type ComposeResult, type Lead, type NextLeadResult } from './contract';
import { statusTone } from './status-tone';
import { useChanged } from '@renderer/lib/use-changed';

const leads = api(leadsContract);
const shell = api(shellContract);

/**
 * The outreach workflow: next lead within today's limits → message from a template (variant
 * rotation) → Copy text / Open page / Mark sent. Nothing is sent by the app: the user sends it.
 */
export function NextLeadModal({ open, onClose, leadId }: { open: boolean; onClose: () => void; leadId?: number }) {
  const [skip, setSkip] = useState<number[]>([]);
  const [state, setState] = useState<NextLeadResult | null>(null);
  const [compose, setCompose] = useState<ComposeResult | null>(null);
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);

  const load = (skipList: number[]) => {
    setBusy(true);
    return fetchNext(skipList);
  };
  const fetchNext = async (skipList: number[]) => {
    try {
      // opened from a lead's card: the message is for that lead, not for whoever is next in the queue
      const result: NextLeadResult =
        leadId !== undefined
          ? await Promise.all([leads.get({ id: leadId }), leads.outreach(), leads.compose({ leadId, kind: 'initial' })]).then(([detail, snap, composed]) => ({
              ...snap,
              status: 'ok' as const,
              lead: detail.lead,
              compose: composed,
              blockedChannels: [],
            }))
          : await leads.next({ skip: skipList });
      setState(result);
      setCompose(result.compose);
      // an agent's draft for this very lead (Instagram/Facebook) goes first; the template is the fallback
      const draft = /^dm-draft \[[^\]]*\]:\s*(.+)$/m.exec(result.lead?.notes ?? '')?.[1];
      setText(draft ?? result.compose?.text ?? '');
      setSubject(result.compose?.subject ?? '');
      // an e-mail lead whose address nobody has looked at yet: check it while the message is being read
      if (result.lead && result.lead.channel === 'email' && result.lead.emailState === 'unknown') void checkAddress(result.lead);
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  const checkAddress = async (target: Lead) => {
    setChecking(true);
    try {
      const checked = await leads.verifyEmail({ id: target.id });
      setState((prev) => (prev && prev.lead?.id === checked.id ? { ...prev, lead: checked } : prev));
    } catch {
      /* no address in the contact, or the network is down: the badge simply stays "not checked" */
    } finally {
      setChecking(false);
    }
  };

  // every opening (or another lead) starts a fresh walk through the queue
  if (useChanged(open ? (leadId ?? 'queue') : null, true) && open) {
    setSkip([]);
    setBusy(true);
  }
  const fetchOnOpen = useEffectEvent(() => void fetchNext([]));
  useEffect(() => {
    if (open) fetchOnOpen();
  }, [open, leadId]);

  if (!open) return null;
  const lead = state?.lead ?? null;

  const recompose = async (templateId?: number, variantId?: number) => {
    if (!lead || !compose) return;
    try {
      const next = await leads.compose({ leadId: lead.id, kind: compose.kind, ...(templateId ? { templateId } : {}), ...(variantId ? { variantId } : {}) });
      setCompose(next);
      setText(next.text);
      setSubject(next.subject);
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  /** Opens the lead's site, writes what is wrong with it into the notes and puts it into the text. */
  const findReason = async () => {
    if (!lead) return;
    setFinding(true);
    try {
      const result = await leads.analyzeSite({ id: lead.id });
      setState((prev) => (prev ? { ...prev, lead: result.lead } : prev));
      const next = await leads.compose({ leadId: lead.id, kind: compose?.kind ?? 'initial', ...(compose?.templateId ? { templateId: compose.templateId } : {}), ...(compose?.variantId ? { variantId: compose.variantId } : {}) });
      setCompose(next);
      setText(next.text);
      setSubject(next.subject);
      notify(next.missing.includes('finding') ? ru.leads.workflow.reasonNone : ru.leads.workflow.reasonDone, next.missing.includes('finding') ? 'default' : 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setFinding(false);
    }
  };

  const markSent = async () => {
    if (!lead || !compose) return;
    setBusy(true);
    try {
      await leads.markSent({ leadId: lead.id, kind: compose.kind, templateId: compose.templateId, variantId: compose.variantId });
      notify(ru.leads.workflow.sent, 'ok');
      if (leadId !== undefined) {
        setBusy(false);
        onClose();
        return;
      }
      await load(skip);
    } catch (error) {
      notify(errorText(error), 'warn');
      setBusy(false);
    }
  };

  const skipLead = () => {
    if (!lead) return;
    const next = [...skip, lead.id];
    setSkip(next);
    void load(next);
  };

  return (
    <Modal
      open
      wide
      title={ru.leads.workflow.title}
      onClose={onClose}
      footer={
        state ? (
          <div className="meters-inline">
            {state.meters.map((m) => (
              <span key={m.channel} className={m.sent >= m.limit ? 'meters-inline__full' : undefined}>
                {ru.enums.leadChannel[m.channel]} {m.sent}/{m.limit}
              </span>
            ))}
            <span>· {ru.leads.workflow.queue(state.followUpsDue, state.queued)}</span>
            <span>· {ru.leads.workflow.left(state.contactable)}</span>
          </div>
        ) : undefined
      }
    >
      {!state && <Empty>{ru.common.loading}</Empty>}
      {state?.status === 'empty' && <Empty>{ru.leads.workflow.empty}</Empty>}
      {state?.status === 'limit' && (
        <Empty>
          <span className="warn">{ru.leads.workflow.limit(state.blockedChannels.map((c) => ru.enums.leadChannel[c] ?? c).join(', '))}</span>
        </Empty>
      )}
      {lead && compose && (
        <div className="workflow">
          <div className="lead-card">
            <div className="row row--wrap">
              <Badge tone="accent">{compose.kind === 'initial' ? ru.leads.workflow.initial : ru.leads.workflow.followUp(compose.followUpNumber ?? 1)}</Badge>
              <ChannelBadge lead={lead} />
              <Badge tone={statusTone(lead.status)}>{ru.enums.leadStatus[lead.status]}</Badge>
              {lead.screenState === 'strong' && (
                <Badge tone="ok" title={ru.leads.screen.hint.strong}>
                  {ru.leads.screen.state.strong} · {lead.screenScore}
                </Badge>
              )}
            </div>
            {lead.checkAlive && <div className="warn mono">&gt; {ru.leads.screen.checkAlive}</div>}
            <div className="lead-card__name">{lead.name}</div>
            <div className="muted">{[lead.niche, lead.city].filter(Boolean).join(' · ')}</div>
            {lead.contact && <div className="mono selectable">{lead.contact}</div>}
            {lead.channel === 'email' && (
              <div className="row row--wrap">
                <Badge tone={lead.emailState === 'ok' ? 'ok' : lead.emailState === 'bad' ? 'warn' : 'default'} title={lead.emailDetail}>
                  {checking ? '…' : ru.leads.email.state[lead.emailState] ?? lead.emailState}
                </Badge>
                <Button small busy={checking} onClick={() => void checkAddress(lead)}>
                  {ru.leads.email.verify}
                </Button>
              </div>
            )}
            {lead.url && <div className="mono dim truncate selectable">{lead.url}</div>}
            {lead.nextFollowUpOn && <div className="mono dim">{ru.leads.followUpOn(formatDay(lead.nextFollowUpOn))}</div>}
            {lead.notes && <div className="dim" style={{ whiteSpace: 'pre-wrap' }}>{lead.notes}</div>}
          </div>
          <div className="stack">
            {compose.templates.length === 0 || compose.templateId === null ? (
              <Empty>{ru.leads.workflow.noTemplate}</Empty>
            ) : (
              <>
                <div className="grid-2">
                  <Field label={ru.leads.workflow.template}>
                    <Select
                      value={String(compose.templateId)}
                      options={compose.templates.map((t) => ({ value: String(t.id), label: t.language === lead.language ? t.name : `${t.name} · ${ru.enums.languageShort[t.language]}` }))}
                      onChange={(value) => void recompose(Number(value))}
                    />
                  </Field>
                  <Field label={ru.leads.workflow.variant}>
                    <div className="chips">
                      {compose.variants.map((variant) => (
                        <Chip key={variant.id} active={variant.id === compose.variantId} onClick={() => void recompose(compose.templateId ?? undefined, variant.id)}>
                          {variant.label}
                        </Chip>
                      ))}
                    </div>
                  </Field>
                </div>
                {subject && (
                  <Field label={ru.leads.email.subject}>
                    <div className="row">
                      <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
                      <Button small onClick={() => void shell.copyText({ text: subject }).then(() => notify(ru.common.copied, 'ok'))}>
                        {ru.leads.email.copySubject}
                      </Button>
                    </div>
                  </Field>
                )}
                <Field hint={ru.leads.workflow.edited}>
                  <Textarea className="message" value={text} onChange={(e) => setText(e.target.value)} />
                </Field>
                {compose.languageFallback && <div className="warn mono">{ru.leads.workflow.languageFallback}</div>}
                {compose.missing.length > 0 && <div className="warn mono">{ru.leads.workflow.missing(compose.missing.join(', '))}</div>}
                {compose.missing.includes('finding') && (
                  <div className="row row--wrap">
                    <span className="warn mono">{ru.leads.workflow.noReason}</span>
                    {lead.url && !/(instagram|facebook|tiktok|linktr|yelp)\./i.test(lead.url) && (
                      <Button small busy={finding} onClick={() => void findReason()}>
                        {ru.leads.workflow.findReason}
                      </Button>
                    )}
                  </div>
                )}
                {compose.unknown.length > 0 && <div className="warn mono">{ru.leads.workflow.unknown(compose.unknown.join(', '))}</div>}
              </>
            )}
            <div className="row row--wrap">
              <Button disabled={!text} onClick={() => void shell.copyText({ text }).then(() => notify(ru.common.copied, 'ok'))}>
                {subject ? ru.leads.email.copyBody : ru.leads.workflow.copy}
              </Button>
              <Button
                disabled={!lead.url}
                title={lead.url ? lead.url : ru.leads.workflow.noUrl}
                onClick={() => void shell.openExternal({ url: lead.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}
              >
                {ru.leads.workflow.open}
              </Button>
              <Button variant="primary" busy={busy} disabled={lead.emailState === 'bad'} onClick={() => void markSent()}>
                {ru.leads.workflow.markSent}
              </Button>
              {leadId === undefined ? (
                <Button variant="ghost" busy={busy} onClick={skipLead}>
                  {ru.leads.workflow.skip}
                </Button>
              ) : (
                <Button variant="ghost" onClick={onClose}>
                  {ru.leads.workflow.close}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
