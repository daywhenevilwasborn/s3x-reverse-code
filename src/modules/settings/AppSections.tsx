import { useEffect, useState } from 'react';
import { THEME_COLOR_TOKENS, THEME_SIZE_TOKENS, type ThemeOverrides } from '@shared/theme';
import { Badge, Button, ColorInput, ConfirmButton, Empty, Field, Input, NumberInput, Panel, Select, Toggle } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { applyTheme, tokenValue } from '@renderer/lib/theme';
import { useQuery } from '@renderer/lib/use-query';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { settingsApi, attempt, useSection, SaveBar } from './section-parts';
import type { UiLanguage } from '@shared/domain';

// Settings of the app: language, start and tray, skin and controls, camera, the link guard; the theme tokens; «О программе».

export function AppSection() {
  const s = useSection('app');
  const about = useQuery(() => settingsApi.about(), [], []);
  if (!s.values) return null;
  const v = s.values;
  return (
    <>
      <div className="stack">
        <Field label="Язык интерфейса · Interface language">
          <Select value={v.uiLanguage} options={[{ value: 'ru', label: 'Русский' }, { value: 'pl', label: 'Polski' }, { value: 'en', label: 'English' }]} onChange={(x) => s.set('uiLanguage', x as UiLanguage)} />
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
        <Toggle checked={v.passGate} onChange={(x) => s.set('passGate', x)} label={ru.settings.app.passGate} />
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
            {st.autoOffAt && <span className="dim mono">&gt; {t.autoOffAt(new Date(st.autoOffAt).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</span>}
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
              {new Date(e.at).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })} · {e.text}
            </span>
          ))
        )}
        <span className="dim mono">&gt; {t.honest}</span>
      </div>
    </Panel>
  );
}

const ALL_TOKENS = [...THEME_COLOR_TOKENS, ...(Object.keys(THEME_SIZE_TOKENS) as (keyof typeof THEME_SIZE_TOKENS)[])];

const readTokens = (): Record<string, string> => Object.fromEntries(ALL_TOKENS.map((t) => [t, tokenValue(t)]));

export function ThemeSection() {
  const saved = useQuery(() => settingsApi.theme(), [], ['settings']);
  // the theme being tried on; null = untouched, so the saved theme is shown (the app applied it at start)
  const [edited, setDraft] = useState<ThemeOverrides | null>(null);
  const draft = edited ?? saved.data ?? {};
  // what each token field shows: the live CSS value, or the text being typed into it
  const [values, setValues] = useState<Record<string, string>>(readTokens);

  const readValues = () => setValues(readTokens());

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

export function AboutSection() {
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

