import { actionsContract } from '@shared/contracts/core';
import { MECHANICS } from '@shared/mechanics';
import { ConfirmButton, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { formatTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { attempt, settingsApi } from './section-parts';

// The system's own mechanics (shared/mechanics.ts): a switch each, how many of its changes are in force, and one button
// that takes them all back. A switch saves at once: it is a permission, not a form.

const actions = api(actionsContract);

export function MechanicsSection() {
  const settings = useApp((s) => s.settings);
  const changes = useQuery(() => actions.mechanics(), [], ['actions']);
  if (!settings) return null;
  const on = settings.reverse.mechanics;
  const t = ru.settings.mechanics;
  const toggle = (id: keyof typeof on, value: boolean) =>
    attempt(async () => {
      const next = await settingsApi.update({ section: 'reverse', patch: { mechanics: { ...on, [id]: value } } });
      useApp.getState().setSettings(next);
    });
  const rollback = (id: keyof typeof on) =>
    attempt(async () => {
      const r = await actions.undoMechanic({ id });
      notify(t.rolledBack(r.undone, r.failed), r.failed ? 'warn' : 'ok');
    });
  return (
    <div className="stack">
      <div className="dim">{t.intro}</div>
      {MECHANICS.map((m) => {
        const words = t.items[m.id];
        const c = changes.data?.find((x) => x.id === m.id);
        return (
          <div key={m.id} className="stack stack--tight">
            <Toggle checked={on[m.id]} onChange={(x) => toggle(m.id, x)} label={words?.label ?? m.id} />
            {words && <div className="dim">{words.about}</div>}
            {c && (
              <div className="row">
                <span className="mono dim">{t.alive(c.alive)}</span>
                <span className="mono dim">{t.undone(c.undone)}</span>
                {c.lastAt && <span className="mono dim">{t.last(formatTime(c.lastAt))}</span>}
                <span className="grow" />
                {c.alive > 0 && <ConfirmButton onConfirm={() => rollback(m.id)}>{t.rollback(c.alive)}</ConfirmButton>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
