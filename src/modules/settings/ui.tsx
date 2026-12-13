import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { shellContract, teamContract, type TeamStateDto } from '@shared/contracts/core';
import { LEAD_CHANNELS } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { SECRET_KEYS, type SecretKey } from '@shared/secrets';
import { ASSISTANT_PROVIDERS, FIX_PROBLEMS, type Settings, type SettingsSection } from '@shared/settings';

const FIX_LABELS: Record<(typeof FIX_PROBLEMS)[number], string> = { no_booking: 'нет записи / заказа', cert: 'сломан сертификат', no_https: 'нет HTTPS', raw_code: 'код виден как текст', placeholder: 'текст-заглушка шаблона', broken_media: 'не грузятся картинки', broken_links: 'ссылки на «Page not found»', no_mobile: 'не под телефон', slow: 'медленно грузится', dated: 'старый год © (только в довесок)', no_tel: 'на номер нельзя нажать (только в довесок)', outdated_cms: 'устаревший движок / библиотеки (защита сайта)' };
import { THEME_COLOR_TOKENS, THEME_SIZE_TOKENS, type ThemeOverrides } from '@shared/theme';
import { Badge, Button, ColorInput, ConfirmButton, Empty, Field, Input, NumberInput, Panel, ScreenHeader, Select, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText, issueText } from '@renderer/lib/errors';
import { applyTheme, tokenValue } from '@renderer/lib/theme';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { agentsContract } from '@modules/agents/contract';
import { notesContract } from '@modules/notes/contract';
import { systemContract } from '@modules/system/contract';
import { settingsContract } from './contract';
import { ZonePicker } from './ZonePicker';
import { useSwapIn } from '@renderer/lib/swap';

const settingsApi = api(settingsContract);
const systemApi = api(systemContract);
const agentsApi = api(agentsContract);
const notesApi = api(notesContract);
const shell = api(shellContract);
const teamApi = api(teamContract);

const SECTIONS = ['reverse', 'outreach', 'notifications', 'app', 'feeds', 'secrets', 'assistant', 'persona', 'theme', 'team', 'data', 'about'] as const;
type Section = (typeof SECTIONS)[number];

const attempt = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

/** Local editable copy of one settings section with save + per-field errors. */
function useSection<K extends SettingsSection>(section: K) {
  const settings = useApp((s) => s.settings);
  const [values, setValues] = useState<Settings[K] | null>(settings ? settings[section] : null);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!dirty && settings) setValues(settings[section]);
  }, [settings, section, dirty]);

  const set = <F extends keyof Settings[K]>(key: F, value: Settings[K][F]) => {
    setValues((v) => (v ? { ...v, [key]: value } : v));
    setDirty(true);
  };

  const save = async (override?: Partial<Settings[K]>) => {
    if (!values) return;
    try {
      const next = await settingsApi.update({ section, patch: { ...values, ...override } as Record<string, unknown> });
      useApp.getState().setSettings(next);
      setDirty(false);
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

function SaveBar({ dirty, onSave }: { dirty: boolean; onSave: () => void }) {
  return (
    <div className="row">
      <Button variant="primary" disabled={!dirty} onClick={onSave}>
        {ru.common.save}
      </Button>
      {dirty && <span className="dim mono">&gt; {ru.common.unsaved}</span>}
    </div>
  );
}

function ReverseSection() {
  const s = useSection('reverse');
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <Panel title={ru.settings.reverse.autonomy}>
        <div className="stack stack--tight">
          {ru.dock.autonomyLevels.map((text, level) => (
            <label key={level} className="radiorow">
              <input type="radio" name="autonomy" checked={v.autonomy === level} onChange={() => s.set('autonomy', level)} />
              <span className="mono">{text}</span>
            </label>
          ))}
          <div className="dim mono">&gt; {ru.dock.autonomyNote}</div>
        </div>
      </Panel>
      <Field label={ru.settings.reverse.direction} hint={ru.universe.directionHint} error={s.errors['direction']}>
        <Input mono value={v.direction} maxLength={120} onChange={(e) => s.set('direction', e.target.value)} />
      </Field>
      <Toggle checked={v.listView} onChange={(x) => s.set('listView', x)} label={ru.settings.reverse.listView} />
      <Toggle checked={v.codeReview} onChange={(x) => s.set('codeReview', x)} label={ru.settings.reverse.codeReview} />
      {(['projects', 'content'] as const).map((id) => (
        <Toggle
          key={id}
          checked={v.hiddenModules.includes(id)}
          onChange={(x) => s.set('hiddenModules', x ? [...v.hiddenModules, id] : v.hiddenModules.filter((m) => m !== id))}
          label={ru.settings.reverse.hideModule(ru.nav[id])}
        />
      ))}
      <Field label={ru.settings.reverse.vault} hint={ru.settings.reverse.vaultHint} error={s.errors['vaultPath']}>
        <div className="row">
          <Input mono value={v.vaultPath} placeholder="D:\\Obsidian\\vault" onChange={(e) => s.set('vaultPath', e.target.value)} />
          <Button
            small
            onClick={() =>
              attempt(async () => {
                const picked = await notesApi.vaultChoose();
                if (picked) await useApp.getState().reloadSettings();
              })
            }
          >
            {ru.vault.choose}
          </Button>
        </div>
      </Field>
      <ZonePicker
        shared={v.vaultShared}
        closed={v.vaultClosed}
        system={v.vaultSystem}
        onChange={(z) => {
          s.set('vaultShared', z.shared);
          s.set('vaultClosed', z.closed);
          s.set('vaultSystem', z.system);
        }}
      />
      <Panel title={ru.settings.reverse.siteTitle}>
        <div className="stack">
          <div className="dim mono">&gt; {ru.settings.reverse.siteIntro}</div>
          <Field label={ru.settings.reverse.siteUrl} error={s.errors['siteUrl']}>
            <Input mono value={v.siteUrl} placeholder="http://localhost:3000" onChange={(e) => s.set('siteUrl', e.target.value)} />
          </Field>
          <Field label={ru.settings.reverse.siteDir} hint={ru.settings.reverse.siteDirHint} error={s.errors['siteDir']}>
            <Input mono value={v.siteDir} placeholder="D:\\s3x-website" onChange={(e) => s.set('siteDir', e.target.value)} />
          </Field>
        </div>
      </Panel>
      <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
    </>
  );
}

function OutreachSection() {
  const s = useSection('outreach');
  const [offsets, setOffsets] = useState('');
  useEffect(() => {
    if (s.values && !s.dirty) setOffsets(s.values.followUpOffsets.join(', '));
  }, [s.values, s.dirty]);
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <Panel title={ru.settings.outreach.limits}>
        <div className="grid-3">
          {LEAD_CHANNELS.map((ch) => (
            <Field key={ch} label={ru.enums.leadChannel[ch]} error={s.errors[`limits.${ch}`]}>
              <NumberInput value={v.limits[ch]} onChange={(n) => s.set('limits', { ...v.limits, [ch]: n ?? 0 })} />
            </Field>
          ))}
        </div>
        <div className="dim" style={{ marginTop: 'var(--space-2)' }}>
          {ru.settings.outreach.limitsHint}
        </div>
      </Panel>
      <Panel title="Цены починок (подставляются в письма)">
        {(['us', 'pl'] as const).map((region) => (
          <div key={region} className="stack" style={{ gap: 6, marginBottom: 'var(--space-3)' }}>
            <span className="dim">{region === 'us' ? 'США, $' : 'Польша, zł'}</span>
            <div className="grid-3">
              {FIX_PROBLEMS.map((p) => (
                <Field key={p} label={FIX_LABELS[p]} error={s.errors[`fixPrices.${region}.${p}`]}>
                  <NumberInput value={v.fixPrices[region][p]} min={0} onChange={(n) => s.set('fixPrices', { ...v.fixPrices, [region]: { ...v.fixPrices[region], [p]: n ?? 0 } })} />
                </Field>
              ))}
            </div>
          </div>
        ))}
        <div className="dim mono" style={{ fontSize: 11 }}>
          &gt; рынок 03.11.2026: SSL на Fiverr $15–30, в Польше 99–250 zł; подключение готовой записи у фрилансеров PL 300–800 zł, агентства 1 500–4 000 zł; поправки под телефон в США от $100. Агенты берут цену только отсюда.
        </div>
      </Panel>
      <div className="grid-3">
        <Field label={ru.settings.outreach.offsets} hint={ru.settings.outreach.offsetsHint} error={s.errors['followUpOffsets']}>
          <Input
            mono
            value={offsets}
            onChange={(e) => {
              setOffsets(e.target.value);
              s.set(
                'followUpOffsets',
                e.target.value
                  .split(/[,\s]+/)
                  .filter(Boolean)
                  .map(Number),
              );
            }}
          />
        </Field>
        <Field label={ru.settings.outreach.replyWindow} error={s.errors['replyWindowDays']}>
          <NumberInput value={v.replyWindowDays} onChange={(n) => s.set('replyWindowDays', n ?? 0)} />
        </Field>
        <Field label={ru.settings.outreach.cooldown} error={s.errors['cooldownDays']}>
          <NumberInput value={v.cooldownDays} onChange={(n) => s.set('cooldownDays', n ?? 0)} />
        </Field>
      </div>
      <Field label={ru.settings.outreach.portfolio} error={s.errors['portfolioUrl']}>
        <Input mono placeholder="https://" value={v.portfolioUrl} onChange={(e) => s.set('portfolioUrl', e.target.value)} />
      </Field>
      <Field label={ru.settings.outreach.footer} error={s.errors['footer']}>
        <Textarea rows={5} value={v.footer} onChange={(e) => s.set('footer', e.target.value)} />
      </Field>
      <div className="grid-2">
        <Field label={ru.settings.outreach.senderEmail} error={s.errors['senderEmail']}>
          <Input mono value={v.senderEmail} onChange={(e) => s.set('senderEmail', e.target.value)} />
        </Field>
        <Field label={ru.settings.outreach.heloHost} error={s.errors['heloHost']}>
          <Input mono value={v.heloHost} onChange={(e) => s.set('heloHost', e.target.value)} />
        </Field>
      </div>
      <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
    </>
  );
}

function NotificationsSection() {
  const s = useSection('notifications');
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <div className="stack">
        <Toggle checked={v.enabled} onChange={(x) => s.set('enabled', x)} label={ru.settings.notifications.enabled} />
        <Toggle checked={v.followUps} disabled={!v.enabled} onChange={(x) => s.set('followUps', x)} label={ru.settings.notifications.followUps} />
        <Toggle checked={v.deadlines} disabled={!v.enabled} onChange={(x) => s.set('deadlines', x)} label={ru.settings.notifications.deadlines} />
        <Toggle checked={v.tasks} disabled={!v.enabled} onChange={(x) => s.set('tasks', x)} label={ru.settings.notifications.tasks} />
        <Toggle checked={v.signals} disabled={!v.enabled} onChange={(x) => s.set('signals', x)} label={ru.settings.notifications.signals} />
      </div>
      <div className="grid-2">
        <Field label={ru.settings.notifications.digestHour} error={s.errors['digestHour']}>
          <NumberInput value={v.digestHour} onChange={(n) => s.set('digestHour', n ?? 0)} />
        </Field>
        <Field label={ru.settings.notifications.deadlineDaysAhead} error={s.errors['deadlineDaysAhead']}>
          <NumberInput value={v.deadlineDaysAhead} onChange={(n) => s.set('deadlineDaysAhead', n ?? 0)} />
        </Field>
      </div>
      <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
    </>
  );
}

function AppSection() {
  const s = useSection('app');
  const about = useQuery(() => settingsApi.about(), [], []);
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <div className="stack">
        <Field label="Язык интерфейса · Język interfejsu">
          <Select value={v.uiLanguage} options={[{ value: 'ru', label: 'Русский' }, { value: 'pl', label: 'Polski' }]} onChange={(x) => s.set('uiLanguage', x as 'ru' | 'pl')} />
        </Field>
        <Field label={ru.settings.app.skin}>
          <Select value={v.skin} options={[{ value: 'chrome', label: ru.settings.app.skinChrome }, { value: 'chrome-thin', label: ru.settings.app.skinChromeThin }, { value: 'classic', label: ru.settings.app.skinClassic }]} onChange={(x) => s.set('skin', x as 'chrome' | 'chrome-thin' | 'classic')} />
        </Field>
        <span className="dim mono">&gt; {ru.settings.app.skinNote}</span>
        <Field label={ru.settings.app.plates}>
          <Select value={v.plates} options={[{ value: 'live', label: ru.settings.app.platesLive }, { value: 'image', label: ru.settings.app.platesImage }]} onChange={(x) => s.set('plates', x as 'live' | 'image')} />
        </Field>
        <Field label={ru.settings.app.controls}>
          <Select value={v.controls} options={[{ value: 'live', label: ru.settings.app.controlsLive }, { value: 'image', label: ru.settings.app.controlsImage }]} onChange={(x) => s.set('controls', x as 'live' | 'image')} />
        </Field>
        <Toggle checked={v.closeToTray} onChange={(x) => s.set('closeToTray', x)} label={ru.settings.app.closeToTray} />
        <Toggle checked={v.startHidden} onChange={(x) => s.set('startHidden', x)} label={ru.settings.app.startHidden} />
        <Toggle checked={v.autostart} onChange={(x) => s.set('autostart', x)} label={ru.settings.app.autostart} />
        {about.data && !about.data.autostartSupported && <span className="dim mono">&gt; {ru.settings.app.autostartNote}</span>}
        <Toggle checked={v.reducedMotion} onChange={(x) => s.set('reducedMotion', x)} label={ru.settings.app.reducedMotion} />
        <Toggle checked={v.camera} onChange={(x) => s.set('camera', x)} label={ru.settings.app.camera} />
        <span className="dim mono">&gt; {ru.settings.app.cameraNote}</span>
        <Toggle
          checked={v.llivelLink}
          label={ru.settings.app.llivelLink}
          onChange={(x) => {
            // applied at once: the setting is saved and the app restarts with (or without) the port
            void settingsApi
              .update({ section: 'app', patch: { llivelLink: x } })
              .then(() => settingsApi.relaunch())
              .catch((e: unknown) => notify(errorText(e), 'warn'));
          }}
        />
        <span className="dim mono">&gt; {ru.settings.app.llivelLinkNote}</span>
        <Field label={ru.settings.app.linkAutoOff}>
          <NumberInput value={v.linkAutoOffHours} onChange={(n) => s.set('linkAutoOffHours', n ?? 0)} />
        </Field>
      </div>
      <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
      <LinkGuardPanel trusted={v.linkTrusted} />
    </>
  );
}

const LINK_EVENT_TONE: Record<string, string> = { client: 'warn', short: 'warn', exposed: 'warn', launch: 'warn', autooff: 'dim', trusted: 'dim' };

/** The debugging port guard: is the door open, who stands in it, what happened. */
function LinkGuardPanel({ trusted }: { trusted: string[] }) {
  const t = ru.settings.app.guard;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(id);
  }, []);
  const status = useQuery(() => settingsApi.linkStatus(), [tick]);
  const st = status.data;
  const trust = (path: string, yes: boolean) =>
    void settingsApi
      .linkTrust({ path, trust: yes })
      .then(() => {
        notify(yes ? t.trusted : t.untrusted, 'ok');
        void settingsApi.get().then((next) => useApp.getState().setSettings(next));
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  const strangers = (st?.events ?? []).filter((e) => e.kind === 'client' && e.path && !trusted.some((p) => p.toLowerCase() === e.path!.toLowerCase()));
  const strangerPaths = [...new Set(strangers.map((e) => e.path!))];
  return (
    <Panel
      title={t.title}
      actions={
        st?.open ? (
          <ConfirmButton onConfirm={() => void settingsApi.linkCloseNow().catch((e: unknown) => notify(errorText(e), 'warn'))}>{t.closeNow}</ConfirmButton>
        ) : undefined
      }
    >
      <div className="stack">
        {!st || !st.open ? (
          <span className="mono">
            <Badge tone="ok">{t.closed}</Badge> <span className="dim">{t.closedNote}</span>
          </span>
        ) : (
          <>
            <span className="mono">
              <Badge tone={st.exposed ? 'warn' : 'accent'}>{st.exposed ? t.exposed : t.open(st.port ?? 0)}</Badge>{' '}
              <span className="dim">
                {t.clients(st.clients.length)}
                {st.clients.length ? `: ${st.clients.map((c) => `${c.name}${c.trusted ? '' : ' ⚠'}`).join(', ')}` : ''}
              </span>
            </span>
            {st.autoOffAt && <span className="dim mono">&gt; {t.autoOffAt(new Date(st.autoOffAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</span>}
          </>
        )}
        {strangerPaths.map((p) => (
          <span key={p} className="mono">
            <span className="warn">⚠ {p}</span> <Button onClick={() => trust(p, true)}>{t.trust}</Button>
          </span>
        ))}
        {trusted.length > 0 && (
          <div className="stack">
            <span className="dim">{t.trustedList}</span>
            {trusted.map((p) => (
              <span key={p} className="mono">
                {p} <Button onClick={() => trust(p, false)}>{t.untrust}</Button>
              </span>
            ))}
          </div>
        )}
        <span className="dim">{t.journal}</span>
        {(st?.events ?? []).length === 0 ? (
          <span className="dim mono">&gt; {t.empty}</span>
        ) : (
          (st?.events ?? []).slice(0, 15).map((e, i) => (
            <span key={`${e.at}-${i}`} className={cx('mono', LINK_EVENT_TONE[e.kind])}>
              {new Date(e.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })} · {e.text}
            </span>
          ))
        )}
        <span className="dim mono">&gt; {t.honest}</span>
      </div>
    </Panel>
  );
}

function FeedsSection() {
  const s = useSection('feeds');
  const go = useNav((n) => n.go);
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <Panel title={ru.signals.feed}>
        <div className="stack">
          <Toggle checked={v.pollEnabled} onChange={(x) => s.set('pollEnabled', x)} label={ru.settings.feeds.pollEnabled} />
          <Field label={ru.settings.feeds.pollInterval} error={s.errors['pollIntervalMin']}>
            <NumberInput value={v.pollIntervalMin} onChange={(n) => s.set('pollIntervalMin', n ?? 0)} />
          </Field>
          <div className="dim mono">
            &gt; {ru.settings.feeds.pollUrlNote} {v.pollOrigin && `· ${v.pollOrigin}`}
          </div>
        </div>
      </Panel>
      <Panel title={ru.signals.webhook}>
        <div className="stack">
          <Toggle checked={v.webhookEnabled} onChange={(x) => s.set('webhookEnabled', x)} label={ru.settings.feeds.webhookEnabled} />
          <Field label={ru.settings.feeds.webhookPort} error={s.errors['webhookPort']}>
            <NumberInput value={v.webhookPort} onChange={(n) => s.set('webhookPort', n ?? 0)} />
          </Field>
          <div className="dim mono">&gt; {ru.settings.feeds.webhookNote}</div>
        </div>
      </Panel>
      <div className="row">
        <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
        <Button onClick={() => go('settings', { tab: 'secrets' })}>{ru.settings.sections['secrets']}</Button>
      </div>
    </>
  );
}

function randomSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function SecretRow({ name, set }: { name: SecretKey; set: boolean }) {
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

function SecretsSection() {
  const secrets = useQuery(() => settingsApi.secrets(), [], ['settings']);
  if (!secrets.data) return null;
  return (
    <>
      <div className="dim mono">&gt; {ru.settings.secrets.intro}</div>
      {!secrets.data.available && <div className="warn mono">{ru.settings.secrets.unavailable}</div>}
      {SECRET_KEYS.map((key) => (
        <SecretRow key={key} name={key} set={secrets.data!.status[key]} />
      ))}
    </>
  );
}

function AssistantSection() {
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

function PersonaSection() {
  const persona = useQuery(() => systemApi.persona(), [], ['system']);
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (persona.data && !dirty) setText(persona.data.text);
  }, [persona.data, dirty]);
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
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
      />
      <div className="row">
        <Button
          variant="primary"
          disabled={!dirty}
          onClick={() =>
            attempt(async () => {
              await systemApi.savePersona({ text });
              setDirty(false);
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
              setDirty(false);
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

const ALL_TOKENS = [...THEME_COLOR_TOKENS, ...(Object.keys(THEME_SIZE_TOKENS) as (keyof typeof THEME_SIZE_TOKENS)[])];

function ThemeSection() {
  const saved = useQuery(() => settingsApi.theme(), [], ['settings']);
  const [draft, setDraft] = useState<ThemeOverrides>({});
  const [values, setValues] = useState<Record<string, string>>({});

  const readValues = () => setValues(Object.fromEntries(ALL_TOKENS.map((t) => [t, tokenValue(t)])));

  useEffect(() => {
    if (!saved.data) return;
    setDraft(saved.data);
    applyTheme(saved.data);
    readValues();
  }, [saved.data]);

  const update = (name: string, value: string) => {
    const next = { ...draft, [name]: value };
    setDraft(next);
    applyTheme(next);
    setValues((v) => ({ ...v, [name]: value }));
  };

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.data ?? {});
  return (
    <>
      <div className="dim mono">&gt; {ru.settings.theme.intro}</div>
      <Panel title={ru.settings.theme.colors}>
        <div className="token-grid">
          {THEME_COLOR_TOKENS.map((t) => (
            <label key={t} className="token">
              <ColorInput value={/^#[0-9a-f]{6}$/i.test(values[t] ?? '') ? values[t]! : '#000000'} onChange={(c) => update(t, c)} />
              <span className="stack stack--tight" style={{ gap: 0 }}>
                <span className="token__name">{ru.settings.theme.tokens[t] ?? t}</span>
                <span className="token__var">{t}</span>
              </span>
              <Input mono value={values[t] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [t]: e.target.value }))} onBlur={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && update(t, e.target.value.toLowerCase())} />
            </label>
          ))}
        </div>
      </Panel>
      <Panel title={ru.settings.theme.sizes}>
        <div className="token-grid">
          {(Object.keys(THEME_SIZE_TOKENS) as (keyof typeof THEME_SIZE_TOKENS)[]).map((t) => (
            <label key={t} className="token">
              <span className="token__var">{ru.settings.theme.px}</span>
              <span className="stack stack--tight" style={{ gap: 0 }}>
                <span className="token__name">{ru.settings.theme.tokens[t] ?? t}</span>
                <span className="token__var">
                  {t} · {THEME_SIZE_TOKENS[t].min}–{THEME_SIZE_TOKENS[t].max}
                </span>
              </span>
              <NumberInput
                value={Number.parseFloat(values[t] ?? '') || null}
                onChange={(n) => {
                  const range = THEME_SIZE_TOKENS[t];
                  if (n !== null && n >= range.min && n <= range.max) update(t, `${n}px`);
                }}
              />
            </label>
          ))}
        </div>
      </Panel>
      <div className="row">
        <Button variant="primary" disabled={!dirty} onClick={() => attempt(() => settingsApi.saveTheme({ tokens: draft as Record<string, string> }).then(() => notify(ru.common.saved, 'ok')))}>
          {ru.settings.theme.save}
        </Button>
        <Button
          disabled={!dirty}
          onClick={() => {
            const base = saved.data ?? {};
            setDraft(base);
            applyTheme(base);
            readValues();
          }}
        >
          {ru.settings.theme.revert}
        </Button>
        <ConfirmButton small={false} onConfirm={() => attempt(() => settingsApi.resetTheme().then(() => readValues()))}>
          {ru.settings.theme.reset}
        </ConfirmButton>
      </div>
    </>
  );
}

function DataSection() {
  const folder = useQuery(() => settingsApi.dataFolder(), [], ['settings']);
  const demo = useQuery(() => settingsApi.demoStatus(), [], ['*']);
  const restartRequired = useApp((s) => s.restartRequired);
  const requireRestart = () => useApp.getState().requireRestart();
  return (
    <>
      <Panel title={ru.settings.data.folder}>
        {folder.data && (
          <div className="stack">
            <div className="row">
              <span className="mono selectable">{folder.data.path}</span>
              <Badge>{folder.data.custom ? ru.settings.data.custom : ru.settings.data.byDefault}</Badge>
            </div>
            <div className="row">
              <Button onClick={() => attempt(() => settingsApi.openDataFolder())}>{ru.settings.data.open}</Button>
              <Button
                onClick={() =>
                  attempt(async () => {
                    const moved = await settingsApi.changeDataFolder();
                    if (!moved) return;
                    notify(ru.settings.data.moved(moved.path, moved.copied), 'ok');
                    requireRestart();
                  })
                }
              >
                {ru.settings.data.move}
              </Button>
              {folder.data.custom && (
                <Button
                  onClick={() =>
                    attempt(async () => {
                      await settingsApi.resetDataFolder();
                      requireRestart();
                    })
                  }
                >
                  {ru.settings.data.resetFolder}
                </Button>
              )}
            </div>
          </div>
        )}
      </Panel>
      <Panel title={ru.settings.data.backup}>
        <div className="stack">
          <div className="dim mono">&gt; {ru.settings.data.backupNote}</div>
          <div className="row">
            <Button
              onClick={() =>
                attempt(async () => {
                  const result = await settingsApi.exportBackup();
                  if (result) notify(ru.settings.data.exported(result.path), 'ok');
                })
              }
            >
              {ru.settings.data.exportBackup}
            </Button>
            <Button
              onClick={() =>
                attempt(async () => {
                  const result = await settingsApi.importBackup();
                  if (!result) return;
                  notify(ru.settings.data.restoreStaged, 'ok');
                  requireRestart();
                })
              }
            >
              {ru.settings.data.importBackup}
            </Button>
          </div>
        </div>
      </Panel>
      <Panel title={ru.settings.data.demo}>
        {demo.data && (
          <div className="row">
            <span className="mono">{ru.settings.data.demoState(demo.data.loaded, demo.data.records)}</span>
            {!demo.data.loaded ? (
              <Button variant="primary" onClick={() => attempt(async () => notify(ru.settings.data.demoLoaded((await settingsApi.loadDemo()).inserted), 'ok'))}>
                {ru.settings.data.loadDemo}
              </Button>
            ) : (
              <ConfirmButton small={false} onConfirm={() => attempt(async () => notify(ru.settings.data.demoRemoved((await settingsApi.removeDemo()).removed)))}>
                {ru.settings.data.removeDemo}
              </ConfirmButton>
            )}
          </div>
        )}
      </Panel>
      {restartRequired && (
        <div className="row">
          <span className="warn mono">{ru.settings.data.restartNeeded}</span>
          <Button variant="primary" onClick={() => attempt(() => settingsApi.relaunch())}>
            {ru.shell.restart}
          </Button>
        </div>
      )}
    </>
  );
}

function AboutSection() {
  const about = useQuery(() => settingsApi.about(), [], []);
  const a = about.data;
  if (!a) return <Empty>{ru.common.loading}</Empty>;
  return (
    <>
      <div className="kv">
        <span>{ru.settings.about.version}</span>
        <span>
          {a.name} {a.version}
        </span>
        <span>{ru.settings.about.electron}</span>
        <span>{a.electron}</span>
        <span>{ru.settings.about.chrome}</span>
        <span>{a.chrome}</span>
        <span>{ru.settings.about.node}</span>
        <span>{a.node}</span>
        <span>{ru.settings.about.platform}</span>
        <span>
          {a.platform} · {a.arch}
        </span>
        <span>{ru.settings.about.dataDir}</span>
        <span>{a.dataDir}</span>
        <span>{ru.settings.about.dbFile}</span>
        <span>{a.dbFile}</span>
        <span>{ru.settings.about.logFile}</span>
        <span>{a.logFile}</span>
        <span>{ru.settings.about.modules}</span>
        <span>{a.modules.map((m) => `${m}${a.schema[m] ? `@${a.schema[m]}` : ''}`).join(' · ')}</span>
      </div>
      <Panel>
        {ru.settings.about.principles.map((p) => (
          <div key={p} className="logline">
            <span className="logline__text">&gt; {p}</span>
          </div>
        ))}
      </Panel>
    </>
  );
}


const UPDATE_TEXT: Record<TeamStateDto['update']['status'], string> = {
  off: 'выключены (нет адреса обновлений или это версия для разработки)',
  idle: 'всё свежее',
  checking: 'проверяю…',
  downloading: 'скачиваю',
  ready: 'готово к установке',
  error: 'ошибка',
};

/**
 * The shared team: which database this computer works with (its own or the team's), who it is, the database token,
 * who of the team is online, and the automatic updates. Changing the mode or the address needs a restart.
 */
function TeamSection() {
  const state = useQuery(() => teamApi.state(), [], ['core', 'settings']);
  const s = useSection('team');
  const [form, setForm] = useState<{ mode: 'solo' | 'shared'; role: 'main' | 'member'; member: string; url: string } | null>(null);
  const t = state.data;
  useEffect(() => {
    if (t && !form) setForm({ mode: t.mode, role: t.role, member: t.member, url: t.url });
  }, [t, form]);
  if (!t || !form || !s.values) return <Empty>{ru.common.loading}</Empty>;
  const saveTeam = () =>
    attempt(async () => {
      await teamApi.save(form);
      state.reload();
      notify('Сохранено. Новый режим включится после перезапуска.', 'ok');
    });
  const u = t.update;
  return (
    <>
      <div className="dim mono">
        &gt; Один REVERSE на двоих: общая база (Turso) для лидов, задач и агентов. Письма отправляет только главный компьютер. У каждого компьютера свои папки,
        движок чата и ключи.
      </div>
      <Panel title="Этот компьютер">
        <div className="grid-2">
          <Field label="Режим">
            <Select value={form.mode} options={[{ value: 'solo', label: 'Один компьютер (своя база)' }, { value: 'shared', label: 'Команда (общая база)' }]} onChange={(v) => setForm({ ...form, mode: v })} />
          </Field>
          <Field label="Роль">
            <Select value={form.role} options={[{ value: 'main', label: 'Главный (рассылка, рутины)' }, { value: 'member', label: 'Участник (свои агенты)' }]} onChange={(v) => setForm({ ...form, role: v })} />
          </Field>
          <Field label="Имя латиницей (агенты этого человека работают здесь)">
            <Input mono value={form.member} placeholder="lelouch" onChange={(e) => setForm({ ...form, member: e.target.value.toLowerCase() })} />
          </Field>
          <Field label="Адрес общей базы">
            <Input mono value={form.url} placeholder="libsql://my-team.turso.io" onChange={(e) => setForm({ ...form, url: e.target.value.trim() })} />
          </Field>
        </div>
        <div className="row">
          <Button variant="primary" onClick={saveTeam}>
            {ru.common.save}
          </Button>
          {t.restartNeeded && (
            <Button onClick={() => attempt(() => teamApi.restart())}>Перезапустить и применить</Button>
          )}
        </div>
        <SecretRow name="team.dbToken" set={t.tokenSet} />
      </Panel>

      <Panel title="Состояние">
        <div className="kv">
          <span>База</span>
          <span>{t.shared ? 'общая (команда)' : t.problem ? 'только просмотр' : 'своя, на этом компьютере'}</span>
          <span>Версия</span>
          <span className="mono">{t.version}</span>
          {t.latest && (
            <>
              <span>Последний выпуск</span>
              <span className="mono">
                {t.latest.version} · {t.latest.summary}
              </span>
            </>
          )}
        </div>
        {t.problem && <div className="warn mono">&gt; {t.problem}</div>}
        {t.required && <div className="warn mono">&gt; Эта версия старше, чем разрешает общая база: нужна {t.required}. Обновление скачивается само.</div>}
        {t.presence.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>кто</th>
                <th>роль</th>
                <th>версия</th>
                <th>в сети</th>
              </tr>
            </thead>
            <tbody>
              {t.presence.map((p) => (
                <tr key={p.member}>
                  <td>{p.member}</td>
                  <td>{p.role === 'main' ? 'главный' : 'участник'}</td>
                  <td className="mono">{p.version}</td>
                  <td>{p.online ? <Badge tone="ok">онлайн</Badge> : <span className="dim mono">{p.seenAt.slice(0, 16).replace('T', ' ')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      {t.release && (
        <Panel title="Сборка обновлений и хранилище R2">
          <div className="kv">
            <span>Автосборка</span>
            <span>
              {t.release.state === 'off'
                ? `выключена: ${t.release.reason ?? ''}`
                : t.release.state === 'building'
                  ? `собирается ${t.release.building ?? ''}`
                  : t.release.state === 'error'
                    ? 'последняя сборка не удалась'
                    : 'ждёт новый main (проверка раз в 5 минут)'}
            </span>
            {t.release.mainVersion && (
              <>
                <span>main / в R2</span>
                <span className="mono">
                  {t.release.mainVersion} / {t.release.feedVersion ?? '—'}
                </span>
              </>
            )}
            {t.release.lastBuiltVersion && (
              <>
                <span>Последняя сборка</span>
                <span className="mono">
                  {t.release.lastBuiltVersion} · {(t.release.lastBuildAt ?? '').slice(0, 16).replace('T', ' ')}
                </span>
              </>
            )}
            <span>Выпусков за месяц</span>
            <span className="mono">
              {t.release.publishesThisMonth} (≈{t.release.publishesThisMonth * 5} операций записи из 1 000 000 бесплатных)
            </span>
            <span>R2: занято</span>
            <span className="mono">
              {t.release.r2
                ? `${(t.release.r2.bytes / 1024 ** 2).toFixed(0)} МБ из ${(t.release.r2.freeBytes / 1024 ** 3).toFixed(0)} ГБ бесплатных (${((t.release.r2.bytes / t.release.r2.freeBytes) * 100).toFixed(1)}%) · файлов ${t.release.r2.objects} · ${t.release.r2.checkedAt.slice(0, 16).replace('T', ' ')}`
                : 'ещё не проверено'}
            </span>
          </div>
          {t.release.lastError && <div className="warn mono">&gt; {t.release.lastError}</div>}
          {t.release.r2 && t.release.r2.bytes >= t.release.r2.freeBytes * 0.8 && <div className="warn mono">&gt; Хранилище R2 занято больше чем на 80%: проверь бакет, иначе пойдёт оплата.</div>}
          <div className="dim mono">&gt; В R2 хранится только последняя сборка, старая удаляется при выкладке. Скачивание из R2 бесплатное.</div>
        </Panel>
      )}

      <Panel title="Обновления программы">
        <div className="grid-2">
          <Field label="Адрес обновлений (R2, где лежит latest.yml)" error={s.errors['updateFeedUrl']}>
            <Input mono value={s.values.updateFeedUrl} placeholder="https://pub-….r2.dev" onChange={(e) => s.set('updateFeedUrl', e.target.value.trim())} />
          </Field>
          <Field label="Проверять каждые, минут" error={s.errors['updateEveryMin']}>
            <NumberInput value={s.values.updateEveryMin} onChange={(n) => s.set('updateEveryMin', n ?? 2)} />
          </Field>
        </div>
        <SaveBar dirty={s.dirty} onSave={() => void s.save()} />
        <div className="row">
          <span className="mono">
            {UPDATE_TEXT[u.status]}
            {u.version ? ` · ${u.version}` : ''}
            {u.status === 'downloading' ? ` · ${u.percent}%` : ''}
            {u.error ? ` · ${u.error}` : ''}
          </span>
          <Button disabled={u.status === 'off'} onClick={() => attempt(() => teamApi.checkUpdate())}>
            Проверить сейчас
          </Button>
          {u.status === 'ready' && (
            <Button variant="primary" onClick={() => attempt(() => teamApi.installUpdate())}>
              Установить и перезапустить
            </Button>
          )}
        </div>
      </Panel>
    </>
  );
}

const RENDER: Record<Section, ComponentType> = {
  reverse: ReverseSection,
  outreach: OutreachSection,
  notifications: NotificationsSection,
  app: AppSection,
  feeds: FeedsSection,
  secrets: SecretsSection,
  assistant: AssistantSection,
  persona: PersonaSection,
  theme: ThemeSection,
  team: TeamSection,
  data: DataSection,
  about: AboutSection,
};

function SettingsScreen({ params }: ScreenProps) {
  const [section, setSection] = useState<Section>('reverse');
  const modules = useApp((s) => s.modules);
  useEffect(() => {
    if (params.tab && (SECTIONS as readonly string[]).includes(params.tab)) setSection(params.tab as Section);
  }, [params.nonce, params.tab]);
  const visible = SECTIONS.filter((s) => (s === 'persona' || s === 'assistant' ? modules.includes('system') : true));
  const Body = RENDER[section];
  // switching a section is animated like the main menu's (26.11, «в настройках нет анимации»): the section comes in
  // from the side it lies on (lib/swap.ts) and the lit plate glides from the old item to the new one
  const mainRef = useRef<HTMLDivElement>(null);
  useSwapIn(mainRef, section, visible);
  const navRef = useRef<HTMLElement>(null);
  const [glide, setGlide] = useState<{ top: number; height: number; moved: boolean } | null>(null);
  useLayoutEffect(() => {
    const btn = navRef.current?.querySelector<HTMLElement>('.settings__item--active');
    if (btn) setGlide((g) => ({ top: btn.offsetTop, height: btn.offsetHeight, moved: g !== null }));
  }, [section, visible.length]);
  return (
    <div className="screen">
      <ScreenHeader title={ru.settings.title} />
      <div className="screen__body screen__body--flush">
        <div className="settings">
          <nav ref={navRef} className={cx('settings__nav', glide && 'settings__nav--glide')}>
            {glide && <span className={cx('settings__glide', glide.moved && 'settings__glide--moving')} style={{ top: glide.top, height: glide.height }} aria-hidden />}
            {visible.map((s) => (
              <button key={s} type="button" className={cx('settings__item', s === section && 'settings__item--active')} onClick={() => setSection(s)}>
                {ru.settings.sections[s]}
              </button>
            ))}
          </nav>
          <div className="settings__main" ref={mainRef}>
            <div key={section} className="settings__section">
              <h2 style={{ fontSize: 'var(--font-size-lg)' }}>{ru.settings.sections[section]}</h2>
              <Body />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default defineUi({
  id: 'settings',
  title: ru.nav.settings,
  sigil: 'spade',
  Screen: SettingsScreen,
  commands: () => [
    { id: 'settings:theme', title: ru.palette.theme, keywords: 'theme цвет', run: () => useNav.getState().go('settings', { tab: 'theme' }) },
    { id: 'settings:demo', title: ru.palette.demo, keywords: 'demo данные', run: () => useNav.getState().go('settings', { tab: 'data' }) },
  ],
});
