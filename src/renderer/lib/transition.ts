/**
 * Page transitions follow spatial order: every module has a place (its nav index). Going deeper
 * (a higher index) enters from the right, going back enters from the left; the first screen and
 * unknown screens simply fade in.
 */
export type TransitionDirection = 'forward' | 'back' | 'none';

export function transitionDirection(order: readonly string[], from: string | null, to: string): TransitionDirection {
  if (from === null || from === to) return 'none';
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return 'none';
  return b > a ? 'forward' : 'back';
}
