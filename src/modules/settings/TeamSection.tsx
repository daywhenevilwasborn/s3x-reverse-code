import { useState } from 'react';
import { type TeamStateDto } from '@shared/contracts/core';
import { Badge, Button, Empty, Field, Input, NumberInput, Panel, Select } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { teamApi, attempt, useSection, SaveBar, SecretRow } from './section-parts';

// The team: this computer's mode and role, the shared database, and where the updates of the program come from.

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
export function TeamSection() {
  const state = useQuery(() => teamApi.state(), [], ['core', 'settings']);
  const s = useSection('team');
  const [edited, setForm] = useState<{ mode: 'solo' | 'shared'; role: 'main' | 'member'; member: string; url: string } | null>(null);
  const t = state.data;
  const form = edited ?? (t ? { mode: t.mode, role: t.role, member: t.member, url: t.url } : null);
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

