import { useState } from 'react';
import { LEAD_CHANNELS } from '@shared/domain';
import { FIX_PROBLEMS } from '@shared/settings';
import { Button, Field, Input, NumberInput, Panel, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { ZonePicker } from './ZonePicker';
import { useChanged } from '@renderer/lib/use-changed';
import { notesApi, attempt, useSection, SaveBar } from './section-parts';

// Settings of the work: REVERSE itself (vault, site, autonomy, code review), outreach limits and the problems worth
// a letter, notifications, feeds.

const FIX_LABELS: Record<(typeof FIX_PROBLEMS)[number], string> = { no_booking: 'нет записи / заказа', cert: 'сломан сертификат', no_https: 'нет HTTPS', raw_code: 'код виден как текст', placeholder: 'текст-заглушка шаблона', broken_media: 'не грузятся картинки', broken_links: 'ссылки на «Page not found»', no_mobile: 'не под телефон', slow: 'медленно грузится', dated: 'старый год © (только в довесок)', no_tel: 'на номер нельзя нажать (только в довесок)', outdated_cms: 'устаревший движок / библиотеки (защита сайта)' };

export function ReverseSection() {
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

export function OutreachSection() {
  const s = useSection('outreach');
  // what is typed stays until the section is saved; then the stored offsets show again
  const [typed, setOffsets] = useState<string | null>(null);
  if (useChanged(s.dirty) && !s.dirty && typed !== null) setOffsets(null);
  const offsets = typed ?? s.values?.followUpOffsets.join(', ') ?? '';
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

export function NotificationsSection() {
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

export function FeedsSection() {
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

