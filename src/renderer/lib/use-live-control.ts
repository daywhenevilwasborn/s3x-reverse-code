import { useEffect, useRef, type RefObject } from 'react';
import { useApp } from '../store/app';
import { liveControls, type LiveHandle, type LivePart } from './live-controls';

/** Controls are drawn live in the chrome skin with Settings → «Кнопки, чипы, переключатели» → «Живые». */
export function useLiveControlsOn(): boolean {
  return useApp((s) => (s.settings?.app.skin ?? 'chrome') !== 'classic' && (s.settings?.app.controls ?? 'live') === 'live');
}

export interface LiveControlState {
  /** switched on: an active chip, a checked toggle */
  on: boolean;
  /** how much of the plate shows at rest (1 a button, 0.45 a ghost button, 0 a chip) */
  rest: number;
  disabled?: boolean | undefined;
  /** lights up under the cursor as if switched on (the primary button, as on the sheet) */
  hoverOn?: boolean;
}

/**
 * Draws `ref`'s element as a live control (lib/live-controls.ts) while the live controls are on. The cursor is
 * watched on `hoverRef` when given (a toggle reacts to its whole row, label included), else on the element itself.
 */
export function useLiveControl(ref: RefObject<HTMLElement | null>, part: LivePart, state: LiveControlState, hoverRef?: RefObject<HTMLElement | null>): void {
  const live = useLiveControlsOn();
  const handle = useRef<LiveHandle | null>(null);
  const hovered = useRef(false);
  const st = useRef(state);
  st.current = state;

  useEffect(() => {
    const el = ref.current;
    if (!live || !el) return;
    const lc = liveControls();
    if (!lc.usable) return;
    const s = st.current;
    const h = lc.attach(el, part, { hover: 0, on: s.on ? 1 : 0, rest: s.rest });
    handle.current = h;
    const target = hoverRef?.current ?? el;
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return (e.clientX - r.left) / Math.max(1, r.width);
    };
    const enter = (e: PointerEvent) => {
      if (st.current.disabled) return;
      hovered.current = true;
      h.pointer(at(e));
      h.set({ hover: 1, on: st.current.on || st.current.hoverOn ? 1 : 0 });
    };
    const leave = () => {
      hovered.current = false;
      h.set({ hover: 0, on: st.current.on ? 1 : 0 });
    };
    const move = (e: PointerEvent) => h.pointer(at(e));
    const down = (e: PointerEvent) => {
      if (st.current.disabled || e.button !== 0) return;
      h.press(at(e));
    };
    target.addEventListener('pointerenter', enter);
    target.addEventListener('pointerleave', leave);
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerdown', down);
    return () => {
      target.removeEventListener('pointerenter', enter);
      target.removeEventListener('pointerleave', leave);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerdown', down);
      h.detach();
      handle.current = null;
      hovered.current = false;
    };
    // the element and its part are fixed for the control's life; state changes go through the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, part]);

  useEffect(() => {
    const h = handle.current;
    if (!h) return;
    const over = hovered.current && !state.disabled;
    h.set({ on: state.on || (over && state.hoverOn) ? 1 : 0, rest: state.rest, hover: over ? 1 : 0 });
  }, [state.on, state.rest, state.disabled, state.hoverOn]);
}
