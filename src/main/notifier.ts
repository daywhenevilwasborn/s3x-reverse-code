import { Notification, nativeImage } from 'electron';
import { tr } from '@renderer/i18n/language';
import type { ToastInput } from '@shared/toast';
import type { NavTarget } from '@shared/types';
import icon from '../../resources/icon.png?asset';
import type { Notifier } from './core/context';
import type { Logger } from './core/logger';

/** Windows toast notifications (requires app.setAppUserModelId, done in index.ts). */
export class ElectronNotifier implements Notifier {
  /** Toasts are kept referenced until closed, otherwise their click handlers can be garbage-collected. */
  private readonly alive = new Set<Notification>();

  constructor(
    private readonly onClick: (target?: NavTarget) => void,
    private readonly log: Logger,
  ) {}

  show(notification: ToastInput): void {
    if (!Notification.isSupported()) {
      this.log.debug('notifications not supported on this system');
      return;
    }
    const toast = new Notification({
      title: tr(notification.title),
      body: tr(notification.body),
      icon: nativeImage.createFromPath(icon),
      silent: false,
    });
    this.alive.add(toast);
    toast.on('click', () => this.onClick(notification.target));
    toast.on('close', () => this.alive.delete(toast));
    toast.show();
  }
}
