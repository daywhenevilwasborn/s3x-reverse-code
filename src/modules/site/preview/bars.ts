/** Deterministic barcode widths from a number or code: the same input always draws the same bars. */
export function passBars(seed: string): number[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < 38; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push(1 + (h % 3));
  }
  return out;
}

/** Where each bar starts (one unit of gap after every bar), so the bars draw without a running counter. */
export function barStarts(widths: readonly number[]): number[] {
  const starts: number[] = [];
  let x = 0;
  for (const w of widths) {
    starts.push(x);
    x += w + 1;
  }
  return starts;
}
