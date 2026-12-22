import { useEffect, useRef, useState } from 'react';
import { useTitle } from '../../store/title';
import { useApp } from '../../store/app';
import { TitleScreen } from './TitleScreen';
import { PassGate } from './PassGate';
import './title.css';
import { useLatest } from '../../lib/use-latest';
import { useChanged } from '../../lib/use-changed';

/** The bar never runs faster than this, so the title screen is seen even when REVERSE is up at once. */
const MIN_MS = 2400;

/*
 * The title screen in REVERSE (then: always into REVERSE, the
 * Earth leads nowhere else here; enter with space, Enter or a mouse button). Over everything while REVERSE starts:
 * the bar fills with the real start (the app's state is in, `ready`), never faster than MIN_MS; when it is full the
 * screen waits for the way in, then fades and REVERSE comes in. Opened again from inside, the bar is full at once.
 * At the start the way in goes through the pass gate (PassGate.tsx) when it is switched on: his S3X pass swiped through the reader.
 */
export function TitleGate({ ready }: { ready: boolean }) {
  const open = useTitle((s) => s.open);
  const returning = useTitle((s) => s.returning);
  const [progress, setProgress] = useState(returning ? 1 : 0);
  const started = useRef(0);
  const readyRef = useLatest(ready);
  // after the hole, at the start: the pass gate; opened again from inside REVERSE, straight back in
  const [atGate, setAtGate] = useState(false);
  // the pass gate is his switch (Settings → tray and start); off: from the title screen straight in
  const passGate = useApp((s) => s.settings?.app.passGate ?? false);

  // every opening starts the bar over; coming back from inside REVERSE it is full at once
  if (useChanged(open ? (returning ? 'back' : 'start') : 'closed') && open) setProgress(returning ? 1 : 0);

  useEffect(() => {
    if (!open || returning) return;
    started.current = performance.now();
    const t = window.setInterval(() => {
      const elapsed = performance.now() - started.current;
      // up to 85 % on the clock; the rest once the app is in and the minimum has passed
      const target = readyRef.current && elapsed > MIN_MS ? 1 : Math.min(0.85, (elapsed / MIN_MS) * 0.85);
      setProgress((p) => {
        const next = Math.min(target, p + 0.035 + Math.random() * 0.03);
        return next >= 0.999 ? 1 : next;
      });
    }, 90);
    return () => window.clearInterval(t);
  }, [open, returning, readyRef]);

  // while the title screen is up, the window's chrome frame lies over it (the space was in front of the
  // running frame); title.css lifts the frame by this flag
  useEffect(() => {
    const root = document.documentElement;
    if (open) root.dataset.title = '';
    else delete root.dataset.title;
    return () => {
      delete root.dataset.title;
    };
  }, [open]);

  if (!open) return null;
  const enter = () => {
    // REVERSE comes in out of the dark
    const root = document.documentElement;
    root.dataset.entering = '';
    window.setTimeout(() => delete root.dataset.entering, 1200);
    setAtGate(false);
    useTitle.getState().hide();
  };
  if (atGate) return <PassGate onDone={enter} />;
  return <TitleScreen progress={progress} onEnter={() => (returning || !passGate ? enter() : setAtGate(true))} />;
}
