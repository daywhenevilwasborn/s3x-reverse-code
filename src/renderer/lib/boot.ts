import { ru } from '../i18n/ru';
import { useApp } from '../store/app';
import { useEye } from '../store/eye';
import { syslog } from '../store/syslog';
import { useUniverse } from '../store/universe';

/**
 * Launch: `system: online`, `layer: inner`, then the Eye opens and says what is waiting.
 * Returns a cancel function (React StrictMode mounts effects twice in development).
 */
export function runBoot(): () => void {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const at = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
  at(250, () => syslog(ru.log.online));
  at(900, () => syslog(ru.log.layer));
  at(1500, () => useEye.getState().setState(useUniverse.getState().graph?.nodes.some((n) => n.anomaly) ? 'alert' : 'idle'));
  at(2700, () => {
    const { pending, waiting, settings } = useApp.getState();
    const direction = settings?.reverse.direction ?? '';
    syslog(direction ? ru.log.direction(direction) : pending > 0 ? ru.log.pending(pending) : waiting > 0 ? ru.log.waiting(waiting) : ru.log.nothingWaiting);
  });
  return () => timers.forEach(clearTimeout);
}
