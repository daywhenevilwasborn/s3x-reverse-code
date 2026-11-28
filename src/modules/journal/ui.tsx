import { useState } from 'react';
import { activityContract } from '@shared/contracts/core';
import { toDayKey } from '@shared/dates';
import { LensesView } from '@renderer/components/Lenses/LensesView';
import { Empty, LogLine, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { formatDay, formatTime, todayKey } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';

const activity = api(activityContract);

type Mode = 'list' | 'lenses';
const MODE_KEY = 'reverse.journal.mode';
const readMode = (): Mode => {
  try {
    return localStorage.getItem(MODE_KEY) === 'list' ? 'list' : 'lenses';
  } catch {
    return 'lenses';
  }
};

/** Everything REVERSE did: as a list, or folded into the five lenses (components/Lenses), one switch between them. */
function JournalScreen() {
  const [mode, setMode] = useState<Mode>(readMode);
  const list = useQuery(() => activity.list({ limit: 200 }), [], ['activity']);
  const today = todayKey();
  const pick = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      // the choice is only a convenience
    }
  };
  return (
    <div className="screen">
      <ScreenHeader
        title={ru.journal.title}
        actions={
          <div className="segmented" role="tablist">
            {(['lenses', 'list'] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} className={cx('segmented__item', mode === m && 'is-on')} onClick={() => pick(m)}>
                {ru.journal.modes[m]}
              </button>
            ))}
          </div>
        }
      />
      <div className="journal-screen__hint dim">{ru.journal.hint[mode]}</div>
      <div key={mode} className={cx('screen__body', 'screen__body--flush', 'journal-screen__body', `journal-screen__body--${mode}`)}>
        {mode === 'lenses' ? (
          <LensesView />
        ) : list.data?.length ? (
          <div className="stack stack--tight">
            {list.data.map((entry) => {
              const day = toDayKey(new Date(entry.at));
              return (
                <LogLine key={entry.id} time={day === today ? formatTime(entry.at) : `${formatDay(day)} ${formatTime(entry.at)}`}>
                  &gt; {ru.activity[entry.kind]?.(entry.params) ?? entry.kind}
                </LogLine>
              );
            })}
          </div>
        ) : (
          <Empty>{list.data ? ru.dashboard.noActivity : ru.common.loading}</Empty>
        )}
      </div>
    </div>
  );
}

export default defineUi({
  id: 'journal',
  title: ru.nav.journal,
  sigil: 'spade',
  Screen: JournalScreen,
  commands: () => [{ id: 'journal:open', title: ru.journal.open, keywords: 'журнал линзы log lenses', run: () => useNav.getState().go('journal') }],
});
