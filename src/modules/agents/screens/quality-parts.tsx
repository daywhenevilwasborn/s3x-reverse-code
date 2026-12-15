import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
// types only: quality.ts is main-process code (the archive reads node:crypto)
import type { CheckSource, QualityTotals } from '../cardinal/quality';
import { DEPARTMENT_INFO } from '../run/roster';

// What the quality blocks share: number formats, the outcome colours, the width hook and the chart tooltip.

export const OUTCOMES = [
  { id: 'useful' as const, label: 'с толком', glyph: '✓' },
  { id: 'empty' as const, label: 'пусто', glyph: '∅' },
  { id: 'failed' as const, label: 'сорвалось', glyph: '✕' },
];

export const SOURCE_TITLE: Record<CheckSource, string> = { letters: 'письма', reports: 'отчёты', archive: 'архив' };

export const SOURCE_GLYPH: Record<CheckSource, string> = { letters: '✉', reports: '▤', archive: '◇' };

export const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);

export const pctText = (v: number | null): string => (v === null ? '—' : `${v}\u202f%`);

export const usefulShare = (t: Pick<QualityTotals, 'useful' | 'finished'>): number | null => pct(t.useful, t.finished);

export const accepted = (t: Pick<QualityTotals, 'sent' | 'skipped'>): number | null => pct(t.sent, t.sent + t.skipped);

export const department = (d: string): string => (DEPARTMENT_INFO as Record<string, { title: string } | undefined>)[d]?.title ?? d;

export const dayNumber = (key: string): string => String(Number(key.slice(8, 10)));

export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export interface TipState {
  /** the mark's left edge and width inside the chart box, and the readout's top */
  x: number;
  w: number;
  y: number;
  title: string;
  rows: { key?: string; value: string; label: string }[];
  note?: string;
}

export const TIP_W = 220;

/** The hover/focus readout beside its mark (right, or left near the edge): the value leads, a swatch keys the series. */
export function Tip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  const right = tip.x + tip.w + 10;
  const left = right + TIP_W <= width ? right : Math.max(4, tip.x - 10 - TIP_W);
  return (
    <div className="q-tip mono" style={{ left, top: Math.max(0, tip.y), width: TIP_W }} role="status">
      <div className="q-tip__title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div key={r.label} className="q-tip__row">
          {r.key ? <span className="q-tip__key" style={{ background: r.key }} /> : <span className="q-tip__key q-tip__key--none" />}
          <b>{r.value}</b>
          <span>{r.label}</span>
        </div>
      ))}
      {tip.note && <div className="q-tip__note">{tip.note}</div>}
    </div>
  );
}

export const OUTCOME_COLOR = { useful: 'var(--q-useful)', empty: 'var(--q-empty)', failed: 'var(--q-failed)' } as const;

