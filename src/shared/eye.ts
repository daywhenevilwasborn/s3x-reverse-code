export type TrayEye = 'sleep' | 'idle' | 'alert';

/** What the Eye (tray icon) shows: alert when something waits, idle while the window is open, else asleep. */
export function trayEyeState(input: { pending: number; unreadSignals: number; windowVisible: boolean }): TrayEye {
  if (input.pending > 0 || input.unreadSignals > 0) return 'alert';
  return input.windowVisible ? 'idle' : 'sleep';
}
