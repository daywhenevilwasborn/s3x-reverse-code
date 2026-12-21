/**
 * Shared domain vocabulary. Enums live here (not inside modules) because several modules,
 * the settings schema and the assistant tools refer to them.
 */
export const LEAD_CHANNELS = ['facebook', 'instagram', 'email', 'useme', 'other'] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];

export const LEAD_STATUSES = ['new', 'queued', 'sent', 'replied', 'call', 'won', 'lost', 'paused'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/**
 * One letter per lead: a second message to a cold lead brings spam complaints, and complaints can get
 * every Proton mailbox blocked. So a first message may go only to a lead nobody has written to yet — its status says it
 * is open AND it has no contact day. A lead that answered is handled by hand, outside this rule.
 */
export function canWriteFirst(lead: { status: string; lastContactOn: string | null; doNotContact?: boolean }): boolean {
  return !lead.doNotContact && lead.lastContactOn === null && ['new', 'queued', 'paused', 'lost'].includes(lead.status);
}

export const LANGUAGES = ['pl', 'en', 'ru'] as const;
export type Language = (typeof LANGUAGES)[number];

/** The interface: Russian is written in the code, Polish and English come from the dictionaries (renderer/i18n). */
export const UI_LANGUAGES = ['ru', 'pl', 'en'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];
export const UI_LOCALE: Record<UiLanguage, string> = { ru: 'ru-RU', pl: 'pl-PL', en: 'en-GB' };

export const TEMPLATE_PURPOSES = ['initial', 'followup'] as const;
export type TemplatePurpose = (typeof TEMPLATE_PURPOSES)[number];

export const PROJECT_KINDS = ['project', 'order'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const PROJECT_STAGES = ['brief', 'design', 'build', 'review', 'delivered', 'paid'] as const;
export type ProjectStage = (typeof PROJECT_STAGES)[number];

export const PAYMENT_STATUSES = ['unpaid', 'partial', 'paid'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const CURRENCY_SUGGESTIONS = ['PLN', 'EUR', 'USD'] as const;

export const TASK_PRIORITIES = [1, 2, 3] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_REPEATS = ['none', 'daily', 'weekly'] as const;
export type TaskRepeat = (typeof TASK_REPEATS)[number];

export const TASK_STATUSES = ['open', 'done', 'archived'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const CONTENT_PLATFORMS = ['telegram', 'discord', 'instagram', 'tiktok', 'site'] as const;
export type ContentPlatform = (typeof CONTENT_PLATFORMS)[number];

export const CONTENT_STATUSES = ['idea', 'draft', 'ready', 'posted'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export const SIGNAL_SOURCES = ['feed', 'webhook', 'system'] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];
