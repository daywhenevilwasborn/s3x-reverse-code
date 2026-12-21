import { Menu, Tray, nativeImage, type NativeImage } from 'electron';
import { trayEyeState, type TrayEye } from '@shared/eye';
import { tr } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import alert16 from '../../resources/tray/alert-16.png?asset';
import alert32 from '../../resources/tray/alert-32.png?asset';
import alert48 from '../../resources/tray/alert-48.png?asset';
import idle16 from '../../resources/tray/idle-16.png?asset';
import idle32 from '../../resources/tray/idle-32.png?asset';
import idle48 from '../../resources/tray/idle-48.png?asset';
import sleep16 from '../../resources/tray/sleep-16.png?asset';
import sleep32 from '../../resources/tray/sleep-32.png?asset';
import sleep48 from '../../resources/tray/sleep-48.png?asset';

const FILES: Record<TrayEye, [string, string, string]> = {
  sleep: [sleep16, sleep32, sleep48],
  idle: [idle16, idle32, idle48],
  alert: [alert16, alert32, alert48],
};

/** The tray icon is the Eye: shut, open, or the sharper frame when something waits. */
function eyeImage(state: TrayEye): NativeImage {
  const [a, b, c] = FILES[state];
  const image = nativeImage.createFromPath(a);
  image.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(b).toPNG() });
  image.addRepresentation({ scaleFactor: 3, buffer: nativeImage.createFromPath(c).toPNG() });
  return image;
}

export interface TrayHandle {
  update(state: { pending: number; unreadSignals: number; windowVisible?: boolean }): void;
  destroy(): void;
}

/** Tray icon: keeps the app (scheduler, feeds, webhook) alive while the window is closed. */
export function createTray(handlers: { open: () => void; openPending: () => void; openSignals: () => void; quit: () => void }): TrayHandle {
  const tray = new Tray(eyeImage('idle'));
  tray.setToolTip(tr(ru.tray.tooltip));
  tray.on('click', handlers.open);
  tray.on('double-click', handlers.open);

  const render = (pending: number, unreadSignals: number, eye: TrayEye) => {
    tray.setImage(eyeImage(eye));
    tray.setToolTip(tr(ru.tray.tooltipState[eye] ?? ru.tray.tooltip));
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: tr(ru.tray.open), click: handlers.open },
        { type: 'separator' },
        { label: tr(ru.tray.pending(pending)), click: handlers.openPending, enabled: pending > 0 },
        { label: tr(ru.tray.signals(unreadSignals)), click: handlers.openSignals, enabled: unreadSignals > 0 },
        { type: 'separator' },
        { label: tr(ru.tray.quit), click: handlers.quit },
      ]),
    );
  };
  render(0, 0, 'idle');

  return {
    update: ({ pending, unreadSignals, windowVisible = true }) => render(pending, unreadSignals, trayEyeState({ pending, unreadSignals, windowVisible })),
    destroy: () => tray.destroy(),
  };
}
