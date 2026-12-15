import { useState } from 'react';
import { shellContract, teamContract } from '@shared/contracts/core';
import { DeskError } from '@shared/ipc';
import { type SecretKey } from '@shared/secrets';
import { type Settings, type SettingsSection } from '@shared/settings';
import { Badge, Button, ConfirmButton, Input } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText, issueText } from '@renderer/lib/errors';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { agentsContract } from '@modules/agents/contract';
import { notesContract } from '@modules/notes/contract';
import { systemContract } from '@modules/system/contract';
import { settingsContract } from './contract';

// What the settings sections share: the typed clients, the load-edit-save hook of a section, the save bar, a secret row.

export const settingsApi = api(settingsContract);

export const systemApi = api(systemContract);

export const agentsApi = api(agentsContract);

export const notesApi = api(notesContract);

const shell = api(shellContract);

export const teamApi = api(teamContract);

export const attempt = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

/** Local editable copy of one settings section with save + per-field errors. */
export function useSection<K extends SettingsSection>(section: K) {
  const settings = useApp((s) => s.settings);
  // unsaved edits on top of the stored section; null = untouched, so the section follows the store
  const [edited, setEdited] = useState<Settings[K] | null>(null);
  const stored = settings ? settings[section] : null;
  const values = edited ?? stored;
  const dirty = edited !== null;
  const [errors, setErrors] = useState<Record<string, string>>({});

  const set = <F extends keyof Settings[K]>(key: F, value: Settings[K][F]) => {
    setEdited((e) => {
      const base = e ?? stored;
      return base ? { ...base, [key]: value } : e;
    });
  };

  const save = async (override?: Partial<Settings[K]>) => {
    if (!values) return;
    try {
      const next = await settingsApi.update({ section, patch: { ...values, ...override } as Record<string, unknown> });
      useApp.getState().setSettings(next);
      setEdited(null);
      setErrors({});
      notify(ru.common.saved, 'ok');
    } catch (error) {
      if (error instanceof DeskError && error.issues) {
        const out: Record<string, string> = {};
        for (const issue of error.issues) out[issue.path.replace(`${section}.`, '')] = issueText(issue);
        setErrors(out);
      }
      notify(errorText(error), 'warn');
    }
  };

  return { values, set, save, dirty, errors };
}

export function SaveBar({ dirty, onSave }: { dirty: boolean; onSave: () => void }) {
  return (
    <div className="row">
      <Button variant="primary" disabled={!dirty} onClick={onSave}>
        {ru.common.save}
      </Button>
      {dirty && <span className="dim mono">&gt; {ru.common.unsaved}</span>}
    </div>
  );
}

function randomSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function SecretRow({ name, set }: { name: SecretKey; set: boolean }) {
  const [value, setValue] = useState('');
  const [generated, setGenerated] = useState(false);
  const save = () =>
    attempt(async () => {
      await settingsApi.setSecret({ key: name, value });
      setValue('');
      setGenerated(false);
      notify(ru.common.saved, 'ok');
    });
  return (
    <div className="stack stack--tight">
      <div className="row">
        <span>{ru.settings.secrets.labels[name] ?? name}</span>
        <Badge tone={set ? 'ok' : 'default'}>{set ? ru.common.isSet : ru.common.notSet}</Badge>
        <span className="dim mono">{name}</span>
      </div>
      <div className="row">
        <Input
          mono
          type={generated ? 'text' : 'password'}
          autoComplete="off"
          placeholder={ru.settings.secrets.placeholder}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setGenerated(false);
          }}
          onKeyDown={(e) => e.key === 'Enter' && value && save()}
        />
        {name === 'webhook.secret' && (
          <Button
            small
            onClick={() => {
              setValue(randomSecret());
              setGenerated(true);
            }}
          >
            {ru.settings.secrets.generate}
          </Button>
        )}
        {generated && (
          <Button small onClick={() => attempt(() => shell.copyText({ text: value }).then(() => notify(ru.common.copied)))}>
            {ru.common.copy}
          </Button>
        )}
        <Button small variant="primary" disabled={!value} onClick={save}>
          {ru.common.save}
        </Button>
        {set && (
          <ConfirmButton onConfirm={() => attempt(() => settingsApi.clearSecret({ key: name }))}>
            {ru.common.delete}
          </ConfirmButton>
        )}
      </div>
      {generated && <span className="warn mono">&gt; {ru.settings.secrets.generated}</span>}
    </div>
  );
}

