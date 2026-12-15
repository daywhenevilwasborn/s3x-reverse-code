import { useEffect, useRef, useState } from 'react';
import { useChanged } from '../../lib/use-changed';

/** The glyphs a word passes through before it settles (a system screen, not a slot machine: thin, technical). */
const GLYPHS = '░▒▓/\\|<>_-=+*:#01';

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Text that «decodes» into place (the words of the title screen were plain, make them system lines):
 * every letter runs through glyphs, the letters settle left to right over `ms`, after `delay`. Spaces stay spaces, so
 * the word keeps its shape while it settles. A new text decodes again from the old one; reduced motion shows it at once.
 */
export function useDecode(text: string, { delay = 0, ms = 700 }: { delay?: number; ms?: number } = {}): string {
  const [shown, setShown] = useState(() => (reduced() ? text : text.replace(/\S/g, ' ')));
  // with reduced motion a new text shows at once; otherwise the effect below decodes it
  if (useChanged(text) && reduced()) setShown(text);
  const frame = useRef(0);
  useEffect(() => {
    if (reduced()) return;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + delay;
      const t = (now - start) / ms;
      if (t < 0) {
        frame.current = requestAnimationFrame(tick);
        return;
      }
      let out = '';
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i]!;
        // each letter settles at its own moment, left to right, with a little spread
        const settle = (i / Math.max(1, text.length)) * 0.75 + 0.2;
        if (ch === ' ' || t >= settle) out += ch;
        else if (t >= settle - 0.45) out += GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
        else out += ' ';
      }
      setShown(out);
      if (t < 1) frame.current = requestAnimationFrame(tick);
      else setShown(text);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [text, delay, ms]);
  return shown;
}

/**
 * One decoding piece of text in a span (the span keeps the final text for screen readers). `cells` puts every letter in
 * an even cell (class `dc`), so a word set in a proportional face does not shiver while its glyphs change.
 */
export function Decode({ text, delay, ms, className, cells }: { text: string; delay?: number; ms?: number; className?: string; cells?: boolean }) {
  const shown = useDecode(text, { ...(delay !== undefined ? { delay } : {}), ...(ms !== undefined ? { ms } : {}) });
  return (
    <span className={className} aria-label={text}>
      <span aria-hidden="true">
        {cells
          ? [...shown].map((ch, i) => (
              <span key={i} className="dc">
                {ch === ' ' ? ' ' : ch}
              </span>
            ))
          : shown}
      </span>
    </span>
  );
}
