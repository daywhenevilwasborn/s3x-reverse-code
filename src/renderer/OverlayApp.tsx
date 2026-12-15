import { useEffect } from 'react';
import { AnimatePresence } from 'framer-motion';
import { agentsContract } from '@modules/agents/contract';
import { api } from './lib/api';
import { cx } from './lib/cx';
import { stopAll, toggleVoice } from './lib/converse';
import { useDeskEvent } from './lib/events';
import { onPresenceMsg } from './lib/channel';
import { useProactive } from './lib/proactive';
import { prepareAcks } from './lib/voice';
import { useWake } from './lib/wake';
import { useLlivel, type Persona } from './store/llivel';
import { PresenceOrb } from './components/PresenceOrb';
import { HintCards, PresenceControls } from './components/PresenceControls';
import { OfferCard, TaskCard } from './components/PresenceLayer';
import './styles/presence.css';
import './styles/overlay.css';
import { useRecent } from './lib/use-now';

const agents = api(agentsContract);
const NAME: Record<Persona, string> = { llivel: 'Лливель', eye: 'Глаз' };
const SIGIL: Record<Persona, string> = { llivel: '♠', eye: '𓂀' };
const MODE_TEXT = { idle: '', listening: 'слушаю', thinking: 'думаю', speaking: 'говорю' } as const;

/**
 * The presence floating over every window: the orb at the bottom right (drag it by its ring), what it does in words,
 * its cards, the mode switch. Here the voice, the session and the ear run while «поверх всего» is on, so it works
 * with REVERSE minimised; Ctrl+Shift+Space from any program makes it listen.
 */
export function OverlayApp() {
  const mode = useLlivel((s) => s.mode);
  const who = useLlivel((s) => s.who);
  const task = useLlivel((s) => s.task);
  const offer = useLlivel((s) => s.offer);
  const hud = useLlivel((s) => s.hud);
  const assist = useLlivel((s) => s.assist);
  const problem = useLlivel((s) => s.problem);
  useWake();
  useProactive();
  useEffect(() => {
    document.documentElement.classList.add('is-overlay');
    const t = setTimeout(prepareAcks, 1500);
    return () => clearTimeout(t);
  }, []);
  // the global key (main process) makes her listen from any program
  useDeskEvent((e) => {
    if (e.type === 'presence:talk') void toggleVoice();
  });
  // the main window's Ctrl+Space or its microphone button, while she floats over the screen
  useEffect(() => onPresenceMsg((m) => m.t === 'talk' && void toggleVoice()), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void stopAll();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // clicks pass through the empty parts of the window; over the orb, a card or a button they are ours
  const take = (yes: boolean) => void agents.presenceMouse({ through: !yes }).catch(() => undefined);
  const status = mode !== 'idle' ? MODE_TEXT[mode] : task ? 'работаю' : assist === 'hint' ? 'подсказываю' : assist === 'translate' ? 'перевожу' : 'здесь';
  const hudFresh = useRecent(hud?.at, 20_000);
  const line = hud && hudFresh ? hud.text : '';
  return (
    <div className="ovl">
      <div className="ovl__cards" onMouseEnter={() => take(true)} onMouseLeave={() => take(false)}>
        <HintCards />
        <AnimatePresence>
          {task && <TaskCard key="task" />}
          {offer && !task && <OfferCard key="offer" />}
        </AnimatePresence>
        {(line || problem) && <div className={cx('ovl__line', problem && 'ovl__line--problem')}>{problem ?? line}</div>}
      </div>
      <div className="ovl__dock" onMouseEnter={() => take(true)} onMouseLeave={() => take(false)}>
        <PresenceControls compact />
        <div className="ovl__orbwrap">
          <div className="ovl__drag" title="перетащить" />
          <PresenceOrb className={cx('ovl__orb', mode === 'listening' && 'ovl__orb--on')} />
          <button type="button" className="ovl__hit" title={`${NAME[who]} · клик: говорить · Ctrl+Shift+Пробел из любой программы`} onClick={() => void toggleVoice()} />
          <span className={cx('ovl__status mono', mode === 'listening' && 'ovl__status--on')}>
            {SIGIL[who]} {status}
          </span>
        </div>
      </div>
    </div>
  );
}
