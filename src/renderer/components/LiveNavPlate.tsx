import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { PlateLayer, type PlateHandle } from '../lib/live-plate';
import { useApp } from '../store/app';
import { useLatest } from '../lib/use-latest';

/** how long the cursor must rest on a section before its plate lights up */
const HOVER_INTENT_MS = 120;

const LayerContext = createContext<PlateLayer | null>(null);

/**
 * The menu's live plate layer (Settings → «Плашки меню» → «Живые»): one WebGL canvas behind all sections, made once
 * and kept, so no canvas is ever created or dropped while you move over the menu (each one flashed white in the
 * transparent window). Sections inside it drive their plate through LiveNavPlate.
 */
export function LivePlateLayer({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [layer, setLayer] = useState<PlateLayer | null>(null);
  const reduced = useApp((s) => s.settings?.app.reducedMotion ?? false);
  const reducedRef = useLatest(reduced);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const l = new PlateLayer(canvas, { instant: () => reducedRef.current || matchMedia('(prefers-reduced-motion: reduce)').matches });
    setLayer(l);
    return () => l.dispose();
  }, [reducedRef]);

  return (
    <LayerContext.Provider value={layer}>
      <canvas ref={ref} className="liveplates" aria-hidden="true" />
      {children}
    </LayerContext.Provider>
  );
}

/** One section's plate: lit when the section is active, shown when the cursor rests on it. */
export function LiveNavPlate({ active }: { active: boolean }) {
  const layer = useContext(LayerContext);
  const anchor = useRef<HTMLSpanElement>(null);
  const handle = useRef<PlateHandle | null>(null);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const button = anchor.current?.parentElement;
    if (!layer || !button) return;
    const h = layer.attach(button);
    handle.current = h;
    // on the way to another section the cursor crosses several: a plate lights only once the cursor rests
    let timer = 0;
    const enter = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHovered(true), HOVER_INTENT_MS);
    };
    const leave = () => {
      window.clearTimeout(timer);
      setHovered(false);
    };
    const move = (e: PointerEvent) => {
      const r = button.getBoundingClientRect();
      h.pointer((e.clientX - r.left) / r.width);
    };
    button.addEventListener('pointerenter', enter);
    button.addEventListener('pointerleave', leave);
    button.addEventListener('pointermove', move);
    return () => {
      window.clearTimeout(timer);
      button.removeEventListener('pointerenter', enter);
      button.removeEventListener('pointerleave', leave);
      button.removeEventListener('pointermove', move);
      h.detach();
      handle.current = null;
    };
  }, [layer]);

  useEffect(() => {
    handle.current?.set({ hover: hovered ? 1 : 0, on: active ? 1 : 0 });
  }, [active, hovered, layer]);

  return <span ref={anchor} className="liveplate" aria-hidden="true" />;
}
