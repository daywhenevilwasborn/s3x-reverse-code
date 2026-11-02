/**
 * Key pool: one engine slot may hold several keys of the same provider, separated by "," or ";" (the secret field
 * forbids spaces). A key that was refused rests on its own clock; the engine as a whole rests only when every key does.
 */

/** Splits the stored secret into separate keys. */
export function splitKeys(raw: string | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[,;]/).map((k) => k.trim()).filter(Boolean))];
}

export class KeyPool {
  /** `${slot}:${index}` → epoch ms until which this key rests */
  private readonly resting = new Map<string, number>();
  private readonly cursor = new Map<number, number>();

  /** Keys of the slot that are free now, starting from the one after the last used (round-robin spreads the load). */
  available(slot: number, keys: string[], now: number): { key: string; index: number }[] {
    const start = (this.cursor.get(slot) ?? 0) % Math.max(1, keys.length);
    const out: { key: string; index: number }[] = [];
    for (let n = 0; n < keys.length; n += 1) {
      const index = (start + n) % keys.length;
      if ((this.resting.get(`${slot}:${index}`) ?? 0) <= now) out.push({ key: keys[index]!, index });
    }
    return out;
  }

  /** Marks the key as used successfully, so the next request starts from the following one. */
  used(slot: number, index: number, total: number): void {
    this.cursor.set(slot, (index + 1) % Math.max(1, total));
  }

  rest(slot: number, index: number, until: number): void {
    this.resting.set(`${slot}:${index}`, until);
  }

  /** True when every key of the slot rests (an empty list is never "all resting": that is the keyless local case). */
  allResting(slot: number, total: number, now: number): boolean {
    if (total === 0) return false;
    for (let i = 0; i < total; i += 1) if ((this.resting.get(`${slot}:${i}`) ?? 0) <= now) return false;
    return true;
  }

  /** Earliest moment any key of the slot frees up (epoch ms), or null when none is resting. */
  nextFree(slot: number, total: number): number | null {
    let best: number | null = null;
    for (let i = 0; i < total; i += 1) {
      const t = this.resting.get(`${slot}:${i}`);
      if (t !== undefined && (best === null || t < best)) best = t;
    }
    return best;
  }
}
