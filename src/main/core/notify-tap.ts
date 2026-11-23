import type { ToastInput } from '@shared/toast';
import type { Notifier } from './context';

/**
 * Lets a module hear every toast the app shows (22.11: the Telegram line repeats the important ones on the phone while the
 * owner is away from the computer). A tap never changes or stops the toast, and a failing tap is ignored.
 */
export function tappedNotifier(base: Notifier): Notifier {
  const taps = new Set<(n: ToastInput) => void>();
  return {
    show(notification: ToastInput): void {
      base.show(notification);
      for (const tap of taps) {
        try {
          tap(notification);
        } catch {
          /* a listener never breaks the toast */
        }
      }
    },
    tap(listener: (n: ToastInput) => void): () => void {
      taps.add(listener);
      return () => taps.delete(listener);
    },
  };
}
