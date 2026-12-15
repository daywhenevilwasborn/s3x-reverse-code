import { type Region } from './outbox-types';

// When a mailbox may send: the warm-up ramp of a new address and the working hours of each region (Warsaw time).

/**
 * Warm-up of a mailbox (decided 2026-11-03): days since the first letter it sent → letters a day. A free proton.me address
 * stays at 25 at most; more needs an own domain. The owner's cap and the brake on bounces still apply on top.
 */
export const WARMUP: readonly [number, number][] = [
  [0, 6],
  [3, 10],
  [7, 15],
  [14, 20],
  [21, 25],
];

export function warmupCap(days: number): number {
  let cap = WARMUP[0]![1];
  for (const [from, n] of WARMUP) if (days >= from) cap = n;
  return cap;
}

/** Weekday and hour in Warsaw (the owner's clock), whatever the machine's own zone. */
export function warsaw(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd), hour };
}

/** US mornings are evenings in Warsaw: the USA mailbox works 15:00–22:00 Warsaw time, the Polish one 09:00–17:00. */
export const WINDOWS: Record<Region, [number, number]> = { us: [15, 22], pl: [9, 17] };

export const windowText = (region: Region): string => `пн–пт, ${WINDOWS[region][0]}:00–${WINDOWS[region][1]}:00 по Варшаве`;

/**
 * The send-time test: 101 letters, 0 replies, so the US mailbox splits its day. Until
 * 18:00 Warsaw (9–12 in the US east) it sends at most half its day, leads with an even id first; from 18:00 the rest, odd
 * ids first. The lead's id is the coin: the quality screen compares replies by the hour the letter actually went.
 */
export const US_LATE_FROM = 18;

export const sendSlotOf = (sentAt: Date): 'early' | 'late' => (warsaw(sentAt).hour < US_LATE_FROM ? 'early' : 'late');

export function inWindow(region: Region, now: Date): boolean {
  const { weekday, hour } = warsaw(now);
  return weekday >= 1 && weekday <= 5 && hour >= WINDOWS[region][0] && hour < WINDOWS[region][1];
}
