import type { NavTarget } from '@shared/types';
import { useNav } from '../store/nav';
import { useUi } from '../store/ui';

/** Opens a NavTarget coming from the main process, the dashboard, search or a citation. */
export function openTarget(target: NavTarget): void {
  if (target.screen === 'pending') {
    useUi.getState().setPending(true);
    return;
  }
  useNav.getState().go(target.screen, {
    ...(target.id !== undefined ? { id: target.id } : {}),
    ...(target.tab ? { tab: target.tab } : {}),
  });
}

/** Citation `[lead:12]` → screen of the record. */
const CITATION_SCREENS: Record<string, string> = {
  lead: 'leads',
  task: 'tasks',
  project: 'projects',
  note: 'notes',
  post: 'content',
  signal: 'signals',
  template: 'templates',
  action: 'pending',
  client: 'projects',
};

export function openCitation(type: string, id: number): void {
  const screen = CITATION_SCREENS[type];
  if (!screen) return;
  if (type === 'client') openTarget({ screen, tab: 'clients', id });
  else if (type === 'signal') openTarget({ screen, tab: 'inbox' });
  else openTarget({ screen, id });
}
