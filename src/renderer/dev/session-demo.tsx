import { createRoot } from 'react-dom/client';
import { SessionDock } from '../components/SessionDock';
import { useSessions } from '../store/sessions';

// Dev-only: the session window against a real running bridge. ?port=&token=&id=llivel|eye (from bridge.json).
const q = new URLSearchParams(location.search);
const port = Number(q.get('port'));
const token = q.get('token') ?? '';
const info = {
  installed: true,
  running: true,
  version: 1,
  port,
  token,
  sessions: [
    { id: 'llivel', title: 'Лливель', running: q.get('id') === 'llivel', pid: 1, startedAt: '', lastOutputAt: null, exitCode: null, clients: 0 },
    { id: 'eye', title: 'Глаз', running: q.get('id') === 'eye', pid: 2, startedAt: '', lastOutputAt: null, exitCode: null, clients: 0 },
  ],
  usage: [
    { account: 'llivel', at: null, fiveHour: { pct: 34, resetsAt: new Date(Date.now() + 7e6).toISOString() }, week: { pct: 9, resetsAt: new Date(Date.now() + 4e8).toISOString() }, context: 64, model: 'Opus' },
    { account: 'eye', at: null, fiveHour: { pct: 16, resetsAt: new Date(Date.now() + 7e6).toISOString() }, week: { pct: 81, resetsAt: new Date(Date.now() + 3e8).toISOString() }, context: 22, model: 'Opus' },
  ],
};
(window as unknown as { desk: unknown }).desk = {
  invoke: async () => ({ ok: true, data: info }),
  onEvent: () => () => undefined,
  platform: 'web',
};
useSessions.getState().show((q.get('id') as 'llivel' | 'eye') ?? 'eye');
createRoot(document.getElementById('root')!).render(<SessionDock />);
