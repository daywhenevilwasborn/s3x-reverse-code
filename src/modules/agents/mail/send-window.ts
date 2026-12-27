import { dayMonth, holidayOf, holidayResume, warsaw } from '@main/core/quiet-days';
import { type Region } from './outbox-types';

export { dayMonth, easterOf, holidayOf, holidayResume, warsaw, warsawDay } from '@main/core/quiet-days';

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

/** `holidays` = the mechanic «Праздники» (settings.reverse.mechanics.holidays): on a quiet day of the region nothing goes. */
export function inWindow(region: Region, now: Date, holidays = false): boolean {
  const { weekday, hour } = warsaw(now);
  if (weekday < 1 || weekday > 5 || hour < WINDOWS[region][0] || hour >= WINDOWS[region][1]) return false;
  return !(holidays && holidayOf(region, now));
}

/** Working days of the region between two moments that letters could go on (weekdays that are not quiet), `from` excluded. */
export function sendDaysBetween(region: Region, from: Date, to: Date, holidays: boolean): number {
  let n = 0;
  for (let t = from.getTime() + 86_400_000; t <= to.getTime(); t += 86_400_000) {
    const day = new Date(t);
    const wd = warsaw(day).weekday;
    if (wd >= 1 && wd <= 5 && !(holidays && holidayOf(region, day))) n++;
  }
  return n;
}

/** What the mailbox screen says of the window: its hours, or when letters go again after the holidays. */
export function windowNow(region: Region, now: Date, holidays: boolean): string {
  const resume = holidays ? holidayResume(region, now) : null;
  return resume ? `праздники: письма снова с ${dayMonth(resume)}` : windowText(region);
}
