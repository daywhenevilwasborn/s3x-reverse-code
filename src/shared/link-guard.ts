/** What the debugging port guard (main/link-guard.ts) shows in Settings → app. */
export type LinkEventKind = 'client' | 'trusted' | 'short' | 'exposed' | 'launch' | 'autooff';

export interface LinkEvent {
  at: string;
  kind: LinkEventKind;
  text: string;
  path?: string;
}

export interface LinkStatus {
  open: boolean;
  port: number | null;
  exposed: boolean;
  clients: { pid: number; name: string; path: string; trusted: boolean }[];
  events: LinkEvent[];
  autoOffHours: number;
  /** ISO time the link turns itself off, if nothing connects before */
  autoOffAt: string | null;
}
