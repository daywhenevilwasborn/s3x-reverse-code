import { useMemo, useRef, useState } from 'react';
import { LANGUAGES, LEAD_CHANNELS, TEMPLATE_PURPOSES, type Language, type LeadChannel, type TemplatePurpose } from '@shared/domain';
import { Badge, Button, Chip, ConfirmButton, Empty, Field, Input, ScreenHeader, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { leadsContract } from '@modules/leads/contract';
import { templatesContract, type Template } from './contract';
import { PLACEHOLDERS, renderTemplate } from './render';
import { useArrival, useChanged } from '@renderer/lib/use-changed';

const templates = api(templatesContract);
const leads = api(leadsContract);

interface VariantDraft {
  id?: number;
  label: string;
  body: string;
}

interface TemplateDraft {
  name: string;
  purpose: TemplatePurpose;
  language: Language;
  channel: LeadChannel | null;
  notes: string;
  variants: VariantDraft[];
}

const EMPTY: TemplateDraft = { name: '', purpose: 'initial', language: 'pl', channel: null, notes: '', variants: [{ label: 'A', body: '' }] };

const toDraft = (t: Template): TemplateDraft => ({
  name: t.name,
  purpose: t.purpose,
  language: t.language,
  channel: t.channel,
  notes: t.notes,
  variants: t.variants.map((v) => ({ id: v.id, label: v.label, body: v.body })),
});

function TemplateEditor({ id, onSaved, onDeleted }: { id: number | 'new'; onSaved: (id: number) => void; onDeleted: () => void }) {
  const detail = useQuery(() => (typeof id === 'number' ? templates.get({ id }) : Promise.resolve(null)), [id], ['templates']);
  const form = useForm<TemplateDraft>(EMPTY);
  const [focused, setFocused] = useState(0);
  const [preview, setPreview] = useState('sample');
  const areas = useRef<(HTMLTextAreaElement | null)[]>([]);
  const portfolio = useApp((s) => s.settings?.outreach.portfolioUrl ?? '');
  const hasLeads = useApp((s) => s.modules.includes('leads'));
  const sampleLeads = useQuery(() => (hasLeads ? leads.list({ limit: 50, sort: 'updated' }) : Promise.resolve({ items: [], total: 0 })), [hasLeads], ['leads']);

  // a new template or a fresh copy of the saved one fills the form, from the first render on
  if (useChanged(`${id}|${detail.data?.updatedAt ?? ''}`, true)) {
    if (id === 'new') form.reset(EMPTY);
    else if (detail.data) form.reset(toDraft(detail.data));
    setFocused(0);
  }

  const v = form.values;
  const setVariant = (index: number, patch: Partial<VariantDraft>) =>
    form.set(
      'variants',
      v.variants.map((variant, i) => (i === index ? { ...variant, ...patch } : variant)),
    );

  const insertPlaceholder = (name: string) => {
    const area = areas.current[focused];
    const variant = v.variants[focused];
    if (!variant) return;
    const token = `{${name}}`;
    const start = area?.selectionStart ?? variant.body.length;
    const end = area?.selectionEnd ?? variant.body.length;
    setVariant(focused, { body: variant.body.slice(0, start) + token + variant.body.slice(end) });
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const sample = useMemo(() => {
    const lead = sampleLeads.data?.items.find((l) => String(l.id) === preview);
    return lead ? { name: lead.name, niche: lead.niche, city: lead.city } : ru.templates.sample;
  }, [preview, sampleLeads.data]);
  const rendered = renderTemplate(v.variants[focused]?.body ?? '', { ...sample, portfolio_url: portfolio });

  const save = async () => {
    try {
      const saved = await templates.save({ ...(typeof id === 'number' ? { id } : {}), ...v });
      notify(ru.common.saved, 'ok');
      onSaved(saved.id);
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };

  return (
    <div className="stack">
      <div className="row">
        <h2 style={{ fontSize: 'var(--font-size-lg)' }}>{id === 'new' ? ru.templates.newTemplate : v.name}</h2>
        <span className="grow" />
        {typeof id === 'number' && (
          <Button onClick={() => void templates.duplicate({ id }).then((t) => onSaved(t.id)).catch((e: unknown) => notify(errorText(e), 'warn'))}>{ru.templates.duplicate}</Button>
        )}
        {typeof id === 'number' && (
          <ConfirmButton onConfirm={() => void templates.remove({ id }).then(onDeleted).catch((e: unknown) => notify(errorText(e), 'warn'))}>{ru.common.delete}</ConfirmButton>
        )}
        <Button variant="primary" onClick={() => void save()} disabled={!form.dirty && id !== 'new'}>
          {ru.common.save}
        </Button>
      </div>
      <Field label={ru.templates.fields.name} error={form.errors['name']}>
        <Input value={v.name} onChange={(e) => form.set('name', e.target.value)} />
      </Field>
      <div className="grid-3">
        <Field label={ru.templates.fields.purpose}>
          <Select value={v.purpose} options={TEMPLATE_PURPOSES.map((p) => ({ value: p, label: ru.enums.templatePurpose[p] ?? p }))} onChange={(p) => form.set('purpose', p)} />
        </Field>
        <Field label={ru.templates.fields.language}>
          <Select value={v.language} options={LANGUAGES.map((l) => ({ value: l, label: ru.enums.language[l] ?? l }))} onChange={(l) => form.set('language', l)} />
        </Field>
        <Field label={ru.templates.fields.channel}>
          <Select
            value={v.channel ?? 'any'}
            options={[{ value: 'any', label: ru.templates.anyChannel }, ...LEAD_CHANNELS.map((c) => ({ value: c, label: ru.enums.leadChannel[c] ?? c }))]}
            onChange={(c) => form.set('channel', c === 'any' ? null : (c as LeadChannel))}
          />
        </Field>
      </div>
      <Field label={ru.templates.fields.notes}>
        <Input value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
      <div className="row row--wrap">
        <span className="caps dim">{ru.templates.placeholders}</span>
        {PLACEHOLDERS.map((p) => (
          <Chip key={p} onClick={() => insertPlaceholder(p)}>{`{${p}}`}</Chip>
        ))}
        <span className="dim">{ru.templates.placeholderHint}</span>
      </div>
      {form.errors['variants'] && <div className="warn mono">&gt; {form.errors['variants']}</div>}
      {v.variants.map((variant, index) => (
        <div key={variant.id ?? `new-${index}`} className={cx('variant', focused === index && 'variant--focused')}>
          <div className="row">
            <Input style={{ width: 80 }} value={variant.label} onChange={(e) => setVariant(index, { label: e.target.value })} onFocus={() => setFocused(index)} />
            <span className="dim">{ru.templates.fields.body}</span>
            <span className="grow" />
            {v.variants.length > 1 && (
              <Button small variant="ghost" onClick={() => form.set('variants', v.variants.filter((_, i) => i !== index))}>
                ✕
              </Button>
            )}
          </div>
          <Textarea
            ref={(el) => {
              areas.current[index] = el;
            }}
            mono
            rows={5}
            value={variant.body}
            onFocus={() => setFocused(index)}
            onChange={(e) => setVariant(index, { body: e.target.value })}
          />
        </div>
      ))}
      <div className="row">
        <Button
          small
          onClick={() => {
            form.set('variants', [...v.variants, { label: String.fromCharCode(65 + v.variants.length), body: '' }]);
            setFocused(v.variants.length);
          }}
        >
          + {ru.templates.addVariant}
        </Button>
        <span className="dim">{ru.templates.rotation}</span>
      </div>
      <div className="stack stack--tight">
        <div className="row">
          <span className="caps dim">
            {ru.templates.preview} · {v.variants[focused]?.label}
          </span>
          <span className="grow" />
          <Select
            value={preview}
            options={[{ value: 'sample', label: `${ru.templates.builtinSample}: ${ru.templates.sample.name}` }, ...(sampleLeads.data?.items ?? []).map((l) => ({ value: String(l.id), label: l.name }))]}
            onChange={setPreview}
          />
        </div>
        <div className="preview-box">{rendered.text || ' '}</div>
        {rendered.missing.length > 0 && <div className="warn mono">{ru.leads.workflow.missing(rendered.missing.join(', '))}</div>}
        {rendered.unknown.length > 0 && <div className="warn mono">{ru.leads.workflow.unknown(rendered.unknown.join(', '))}</div>}
        {!portfolio && <div className="dim mono">&gt; {ru.templates.noPortfolio}</div>}
      </div>
    </div>
  );
}

function TemplatesScreen({ params }: ScreenProps) {
  const list = useQuery(() => templates.list(), [], ['templates']);
  const [chosen, setSelected] = useState<number | 'new' | null>(null);

  if (useArrival(params)) {
    if (params.id !== undefined) setSelected(params.id);
    if (params.action === 'create') setSelected('new');
  }

  const items = list.data ?? [];
  // nothing chosen yet: show the first template of the list rather than an empty pane
  const first = TEMPLATE_PURPOSES.map((purpose) => items.find((t) => t.purpose === purpose)).find(Boolean);
  const selected = chosen ?? (params.action === 'create' ? null : (first?.id ?? null));
  return (
    <div className="screen">
      <ScreenHeader title={ru.templates.title} actions={<Button onClick={() => setSelected('new')}>+ {ru.templates.add}</Button>} />
      <div className="screen__body screen__body--flush">
        <div className="pane-layout">
          <div className="pane-layout__list">
            {items.length === 0 && list.data && <Empty>{ru.templates.empty}</Empty>}
            {TEMPLATE_PURPOSES.map((purpose) => {
              const group = items.filter((t) => t.purpose === purpose);
              if (group.length === 0) return null;
              return (
                <div key={purpose}>
                  <div className="pane-group">{ru.templates.groups[purpose]}</div>
                  <ul className="list">
                    {group.map((t) => (
                      <li key={t.id} className={cx('listitem', selected === t.id && 'listitem--active')} onClick={() => setSelected(t.id)}>
                        <span className="truncate">{t.name}</span>
                        <span className="row">
                          <Badge>{ru.enums.languageShort[t.language]}</Badge>
                          <span className="dim mono">{t.channel ? ru.enums.leadChannel[t.channel] : ru.templates.anyChannel}</span>
                          <span className="dim mono">· {ru.templates.variantsCount(t.variants.length)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          <div className="pane-layout__main">
            {selected === null ? <Empty>{ru.templates.select}</Empty> : <TemplateEditor id={selected} onSaved={setSelected} onDeleted={() => setSelected(null)} />}
          </div>
        </div>
      </div>
    </div>
  );
}

export default defineUi({ id: 'templates', title: ru.nav.templates, sigil: 'fleur', Screen: TemplatesScreen });
