import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { agentsContract } from '@modules/agents/contract';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { converse } from '../lib/converse';
import { useLlivel, type AssistMode, type Hint } from '../store/llivel';

const agents = api(agentsContract);

const MODES: { id: AssistMode; label: string; title: string }[] = [
  { id: 'work', label: 'работа', title: 'Только когда зовёшь: диск, Ctrl+Пробел (поверх всего: Ctrl+Shift+Пробел) или имя с ухом' },
  { id: 'hint', label: 'подсказчик', title: 'Слушаю разговор и на вопросы выдаю короткие карточки (Groq: звук уходит в облако Groq)' },
  { id: 'translate', label: 'переводчик', title: 'Польская / английская речь: смысл по-русски и готовая фраза для ответа (Groq)' },
];

/** Floating over every window: on/off for the small presence window above all programs. */
export async function setOverlay(on: boolean): Promise<void> {
  useLlivel.getState().setOverlay(on);
  try {
    await agents.presenceOverlay({ on });
  } catch {
    useLlivel.getState().setOverlay(false);
  }
}

/** The mode switch and the «поверх всего» toggle (the same in the main window and over the screen). */
export function PresenceControls({ compact = false }: { compact?: boolean }) {
  const assist = useLlivel((s) => s.assist);
  const overlay = useLlivel((s) => s.overlay);
  const wake = useLlivel((s) => s.wake);
  const earHeard = useLlivel((s) => s.earHeard);
  return (
    <div className={cx('pctl mono', compact && 'pctl--compact')}>
      {/* the two switches that stay on (26.11, Lelouch: «ухо» and «поверх» one look, the modes another) */}
      <span className="pctl__toggles">
        <button
          type="button"
          className={cx('pctl__over pctl__toggle', wake && 'on')}
          onClick={() => useLlivel.getState().setWake(!wake)}
          title={wake ? `Слушаю своё имя («Лливель…», «Глаз…»). Последнее услышала: ${earHeard || '—'}. Нажми, чтобы выключить` : 'Слушать имя: позовёшь «Лливель» или «Глаз» и отзовусь. Фразы без имени сразу выбрасываются'}
          aria-pressed={wake}
        >
          <span>{wake ? 'ухо ●' : 'ухо'}</span>
        </button>
        <button
          type="button"
          className={cx('pctl__over pctl__toggle', overlay && 'on')}
          title="Поверх всех окон: маленький орб внизу справа, перетаскивается, зовётся Ctrl+Shift+Пробел из любой программы"
          aria-pressed={overlay}
          onClick={() => void setOverlay(!overlay)}
        >
          <span>{overlay ? 'поверх ●' : 'поверх'}</span>
        </button>
      </span>
      {wake && earHeard && !compact && <span className="pctl__heard">«{earHeard.length > 32 ? `${earHeard.slice(0, 31)}…` : earHeard}»</span>}
      <span className="pctl__modes" role="group" aria-label="Режим">
        {MODES.map((m) => (
          <button key={m.id} type="button" className={cx('pctl__mode', assist === m.id && 'on')} title={m.title} aria-pressed={assist === m.id} onClick={() => useLlivel.getState().setAssist(m.id)}>
            {m.label}
          </button>
        ))}
      </span>
      <button type="button" className="pctl__over pctl__look" title="Посмотреть на экран: делаю снимок экрана и говорю, что вижу. Можно и голосом: «посмотри на экран, что тут не так»" onClick={() => void converse('посмотри на экран и коротко скажи, что видишь')}>
        посмотреть на экран
      </button>
    </div>
  );
}

const LANG: Record<string, string> = { ru: 'RU', pl: 'PL', en: 'EN', uk: 'UA', de: 'DE' };

function HintCard({ h }: { h: Hint }) {
  // a card fades by itself after a while: the conversation goes on
  useEffect(() => {
    const t = setTimeout(() => useLlivel.getState().dropHint(h.id), 60_000);
    return () => clearTimeout(t);
  }, [h.id]);
  const code = LANG[h.lang] ?? h.lang.toUpperCase();
  return (
    <motion.div
      className={cx('hintcard', `hintcard--${h.kind}`)}
      layout
      initial={{ opacity: 0, x: 30 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      onClick={() => useLlivel.getState().dropHint(h.id)}
      title="клик: убрать"
    >
      <div className="hintcard__head mono">
        <span>
          {h.kind === 'hint' ? 'ПОДСКАЗКА' : 'ПЕРЕВОД'} // {code}
        </span>
        <span>✕</span>
      </div>
      <div className="hintcard__heard">«{h.heard.length > 90 ? `${h.heard.slice(0, 89)}…` : h.heard}»</div>
      {h.ru && <div className="hintcard__ru">{h.ru}</div>}
      {h.native && (
        <div className="hintcard__native">
          <span className="mono">{code}</span> {h.native}
        </div>
      )}
    </motion.div>
  );
}

/** The cards of the hint and translate modes, newest on top. */
export function HintCards() {
  const hints = useLlivel((s) => s.hints);
  return (
    <AnimatePresence initial={false}>
      {hints.map((h) => (
        <HintCard key={h.id} h={h} />
      ))}
    </AnimatePresence>
  );
}
