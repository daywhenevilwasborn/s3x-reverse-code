import { useEffect } from 'react';
import { WINDOW_MIN, windowContract, type WindowBounds } from '@shared/contracts/core';
import { api } from '../lib/api';

const win = api(windowContract);

type Edge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';
const EDGES: Edge[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
/** How far outside the panel the edge handles reach (styles/chrome.css .winedge). */
const REACH = 4;

let dragging = false;

/**
 * The chrome-thin look draws its panel inside a transparent margin that holds the corner thorns. Windows would
 * resize the window by that invisible outer edge, so here the margin lets clicks through to the desktop and the
 * window is resized by the panel's own visible edge instead.
 */
export function WindowEdges() {
  useEffect(() => {
    let through = false;
    const set = (next: boolean) => {
      if (next === through) return;
      through = next;
      void win.passThrough({ through: next }).catch(() => undefined);
    };
    const onMove = (e: MouseEvent) => {
      if (dragging) return;
      const shell = document.querySelector<HTMLElement>('.shell');
      if (!shell) return;
      const gap = parseFloat(getComputedStyle(shell).paddingLeft) || 0;
      const m = Math.max(0, gap - REACH);
      const inside = e.clientX >= m && e.clientY >= m && e.clientX <= window.innerWidth - m && e.clientY <= window.innerHeight - m;
      set(!inside);
    };
    document.addEventListener('mousemove', onMove);
    return () => {
      document.removeEventListener('mousemove', onMove);
      set(false);
    };
  }, []);

  return (
    <>
      {EDGES.map((edge) => (
        <div key={edge} className={`winedge winedge--${edge}`} aria-hidden="true" onPointerDown={(e) => startResize(e, edge)} />
      ))}
    </>
  );
}

function startResize(e: React.PointerEvent<HTMLDivElement>, edge: Edge) {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  dragging = true;
  const sx = e.screenX;
  const sy = e.screenY;
  let start: WindowBounds | null = null;
  let last = { x: sx, y: sy };
  let frame = 0;
  void win.bounds().then((b) => (start = b)).catch(() => undefined);

  const apply = () => {
    frame = 0;
    if (!start) return;
    const dx = Math.round(last.x - sx);
    const dy = Math.round(last.y - sy);
    let { x, y, width, height } = start;
    if (edge.includes('e')) width = Math.max(WINDOW_MIN.width, start.width + dx);
    if (edge.includes('s')) height = Math.max(WINDOW_MIN.height, start.height + dy);
    if (edge.includes('w')) {
      width = Math.max(WINDOW_MIN.width, start.width - dx);
      x = start.x + start.width - width;
    }
    if (edge.includes('n')) {
      height = Math.max(WINDOW_MIN.height, start.height - dy);
      y = start.y + start.height - height;
    }
    void win.setBounds({ x, y, width, height }).catch(() => undefined);
  };
  const move = (ev: PointerEvent) => {
    last = { x: ev.screenX, y: ev.screenY };
    if (!frame) frame = requestAnimationFrame(apply);
  };
  const up = () => {
    dragging = false;
    if (frame) cancelAnimationFrame(frame);
    apply();
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}
