import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * The boot log of the title screen, after the loader of the S3X site (01.12, Lelouch: «у нас же сайт бренда… когда
 * запускается, то идут логи… вот эту штуку нужно сделать»; s3x-website/components/SiteLoader.tsx). The same voice and
 * the same look: centred under the name, «> » lines in a quiet grey sliding in one by one, a block cursor blinking
 * after the last. The order of the stages is fixed, the wording is picked inside each stage on every start, so the
 * screen never says the same thing twice. Each stage waits for its share of the bar.
 */
export const BOOT_STAGES: readonly { at: number; lines: readonly string[] }[] = [
  { at: 0.0, lines: ['signal detected', 'incoming trace: found', 'trace signal: active'] },
  { at: 0.18, lines: ['observer trace: present', 'observer: located', 'void layer: accessible'] },
  { at: 0.36, lines: ['null space: connecting', 'core signal: syncing', 'memory trace: active'] },
  { at: 0.56, lines: ['office agents: waking', 'mail relay: ready', 'lead index: loaded'] },
  // the coherence line is made in bootLines: its number changes from start to start
  { at: 0.78, lines: ['shell coherence'] },
  { at: 1.0, lines: ['identity confirmed', 'access: granted', 'reverse side: open'] },
];

/** One start's lines: a wording per stage, with the time each is due (a share of the bar). */
export function bootLines(rand: () => number = Math.random): { at: number; text: string }[] {
  return BOOT_STAGES.map((s) => {
    const text = s.lines.length === 1 ? `${s.lines[0]}: ${66 + Math.floor(rand() * 34)}%` : s.lines[Math.floor(rand() * s.lines.length)]!;
    return { at: s.at, text };
  });
}

/** The site's rhythm: a new line at most every 340 ms, even when the bar runs ahead. */
const GAP = 340;

export function BootLog({ progress }: { progress: number }) {
  const lines = useMemo(() => bootLines(), []);
  const [shown, setShown] = useState(0);
  const due = lines.filter((l) => progress >= l.at - 1e-6).length;
  const last = useRef(0);

  useEffect(() => {
    if (shown >= due) return;
    const wait = Math.max(0, last.current + GAP - performance.now());
    const t = window.setTimeout(() => {
      last.current = performance.now();
      setShown((n) => n + 1);
    }, shown ? wait : 380);
    return () => window.clearTimeout(t);
  }, [due, shown]);

  return (
    <div className="title-log" aria-label="system log" role="log">
      {lines.slice(0, shown).map((l) => (
        <p key={l.text} className="title-log__line">
          <span className="title-log__gt">&gt; </span>
          {l.text}
        </p>
      ))}
      {shown > 0 && <i className="title-log__cursor" aria-hidden="true" />}
    </div>
  );
}

/**
 * The readout in the corner, as the site's loader watches its own sigil while it gathers: the coherence of the
 * system (it follows the bar) and the orientation of the logo, four quiet numbers drifting.
 */
export function SigilReadout({ progress }: { progress: number }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => setT((v) => v + 1), 120);
    return () => window.clearInterval(id);
  }, []);
  const coherence = Math.round(Math.min(1, progress) * 100);
  const q = [Math.sin(t * 0.031) * 0.42, Math.cos(t * 0.023) * 0.61, Math.sin(t * 0.017 + 1) * 0.28, 0.62 + Math.cos(t * 0.029) * 0.3];
  const num = (n: number) => (n < 0 ? '-' : ' ') + Math.abs(n).toFixed(2).replace(/^0/, '');
  return (
    <div className="title-readout" aria-hidden="true">
      <p className="title-readout__k">sigil.coherence</p>
      <p className="title-readout__v">{String(coherence).padStart(3, ' ')}%</p>
      <p className="title-readout__k">sigil.orientation</p>
      <p className="title-readout__v">{q.map(num).join(' ')}</p>
    </div>
  );
}
