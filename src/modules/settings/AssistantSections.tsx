import { useState } from 'react';
import { ASSISTANT_PROVIDERS } from '@shared/settings';
import { Badge, Button, ConfirmButton, Field, Input, NumberInput, Panel, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { systemApi, agentsApi, attempt, useSection, SaveBar } from './section-parts';

// Settings of the assistant: its engine and model, and its persona.

export function AssistantSection() {
  const s = useSection('assistant');
  const tools = useQuery(() => systemApi.tools(), [], []);
  const engines = useQuery(() => agentsApi.engines(), [], ['agents']);
  const [test, setTest] = useState<string | null>(null);
  if (!s.values) return null;
  const v = s.values;
  const runTest = async () => {
    setTest(ru.common.loading);
    const result = await systemApi.testProvider();
    setTest(result.ok ? ru.settings.assistant.testOk(result.ms, result.model) : ru.settings.assistant.testFail(result.error ?? ''));
  };
  return (
    <>
      <Field label={ru.settings.assistant.provider}>
        <Select value={v.provider} options={ASSISTANT_PROVIDERS.map((p) => ({ value: p, label: ru.settings.assistant.providers[p] ?? p }))} onChange={(p) => s.set('provider', p)} />
      </Field>
      {v.provider === 'openai-compatible' && (
        <>
          <div className="grid-2">
            <Field label={ru.settings.assistant.baseUrl} hint={ru.settings.assistant.baseUrlHint} error={s.errors['baseUrl']}>
              <Input mono value={v.baseUrl} onChange={(e) => s.set('baseUrl', e.target.value)} />
            </Field>
            <Field label={ru.settings.assistant.model} error={s.errors['model']}>
              <Input mono value={v.model} onChange={(e) => s.set('model', e.target.value)} />
            </Field>
          </div>
          <div className="dim mono">&gt; {ru.settings.assistant.keyNote}</div>
          <div className="warn mono">&gt; {ru.settings.assistant.privacy}</div>
        </>
      )}
      {v.provider === 'office' && (
        <Field label={ru.settings.assistant.engineSlot} hint={ru.settings.assistant.engineSlotHint}>
          <Select
            value={String(v.engineSlot)}
            options={[{ value: '0', label: ru.settings.assistant.engineAuto }, ...(engines.data ?? []).map((e) => ({ value: String(e.slot), label: `${e.slot} · ${e.name}${e.enabled ? '' : ` (${ru.settings.assistant.engineOff})`}` }))]}
            onChange={(slot) => s.set('engineSlot', Number(slot))}
          />
        </Field>
      )}
      <div className="grid-3">
        <Field label={ru.settings.assistant.temperature} error={s.errors['temperature']}>
          <NumberInput value={v.temperature} onChange={(n) => s.set('temperature', n ?? 0)} />
        </Field>
        <Field label={ru.settings.assistant.maxSteps} error={s.errors['maxSteps']}>
          <NumberInput value={v.maxSteps} onChange={(n) => s.set('maxSteps', n ?? 1)} />
        </Field>
        <Field label={ru.settings.assistant.toolBudget} error={s.errors['toolResultBudget']}>
          <NumberInput value={v.toolResultBudget} onChange={(n) => s.set('toolResultBudget', n ?? 0)} />
        </Field>
        <Field label={ru.settings.assistant.history} error={s.errors['historyMessages']}>
          <NumberInput value={v.historyMessages} onChange={(n) => s.set('historyMessages', n ?? 2)} />
        </Field>
        <Field label={ru.settings.assistant.timeout} error={s.errors['requestTimeoutSec']}>
          <NumberInput value={v.requestTimeoutSec} onChange={(n) => s.set('requestTimeoutSec', n ?? 5)} />
        </Field>
      </div>
      <div className="row">
        <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
        <Button onClick={() => void runTest()} disabled={s.dirty}>
          {ru.settings.assistant.test}
        </Button>
        {test && <span className="mono">{test}</span>}
      </div>
      <Panel title={ru.system.tabs['tools']}>
        <div className="dim mono" style={{ marginBottom: 'var(--space-2)' }}>
          &gt; {ru.system.toolsIntro}
        </div>
        {(tools.data ?? []).map((t) => (
          <div key={t.name} className="mono" style={{ fontSize: 'var(--font-size-sm)' }}>
            {t.name} <span className="dim">· {t.recordType}</span>
          </div>
        ))}
      </Panel>
    </>
  );
}

export function PersonaSection() {
  const persona = useQuery(() => systemApi.persona(), [], ['system']);
  // the text being edited; null = untouched, so the stored persona shows (and follows reloads)
  const [edited, setEdited] = useState<string | null>(null);
  const text = edited ?? persona.data?.text ?? '';
  const dirty = edited !== null;
  if (!persona.data) return null;
  return (
    <>
      <div className="row">
        <span className="dim mono">&gt; {ru.settings.persona.intro}</span>
        <Badge tone={persona.data.isDefault ? 'default' : 'accent'}>{persona.data.isDefault ? ru.settings.persona.isDefault : ru.settings.persona.modified}</Badge>
      </div>
      <div className="dim mono selectable">{persona.data.path}</div>
      <Textarea
        className="persona-editor"
        value={text}
        onChange={(e) => setEdited(e.target.value)}
      />
      <div className="row">
        <Button
          variant="primary"
          disabled={!dirty}
          onClick={() =>
            attempt(async () => {
              await systemApi.savePersona({ text });
              setEdited(null);
              notify(ru.common.saved, 'ok');
            })
          }
        >
          {ru.common.save}
        </Button>
        <ConfirmButton
          small={false}
          onConfirm={() =>
            attempt(async () => {
              await systemApi.resetPersona();
              setEdited(null);
            })
          }
        >
          {ru.settings.persona.reset}
        </ConfirmButton>
        <span className="dim mono">{ru.system.evalHint}</span>
      </div>
    </>
  );
}

