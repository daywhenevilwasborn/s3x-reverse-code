/** Shapes of the mail screen (pure types, shared with the renderer). */
export type Region = 'us' | 'pl';

export interface MailboxInfo {
  region: Region;
  preset: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromName: string;
  fromEmail: string;
  perDay: number;
  /** today's real cap: the warm-up ramp keeps a young mailbox below perDay */
  capToday: number;
  sentToday: number;
  enabled: boolean;
  auto: boolean;
  verifiedAt: string | null;
  lastError: string;
  hasPassword: boolean;
  /** the autosender's working hours, for the screen */
  window: string;
}

export interface OutboxItem {
  id: number;
  region: Region;
  leadId: number;
  leadName: string;
  to: string;
  subject: string;
  body: string;
  status: 'ready' | 'held' | 'sent' | 'failed' | 'skipped';
  issues: string[];
  error: string;
  createdAt: string;
  sentAt: string | null;
}

