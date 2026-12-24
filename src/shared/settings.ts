import { z } from 'zod';
import { UI_LANGUAGES } from './domain';
import { zUrlOrEmpty } from './schemas';
import { isHttpUrl } from './text';

/**
 * Application settings, stored in the `settings` table as one JSON row per section.
 * Every field has a default so older/partial rows always parse.
 */
const dailyLimit = (fallback: number) => z.number().int().min(0).max(200).default(fallback);

const price = (n: number) => z.number().min(0).max(100_000).default(n);

/**
 * Fixed prices of the fixes offered in the first letter (checked against the market on 2026-11-03: Fiverr SSL gigs $15–30,
 * US freelancers ~$75/h, booking embed "a few hundred dollars"; Poland: SSL install 99–250 zł (avg ~183), ready booking
 * integration 300–800 zł at freelancers, 1 500–4 000 zł at agencies). US in dollars, Poland in złoty.
 */
export const FixPricesSchema = z.object({
  us: z.object({ cert: price(49), no_https: price(49), raw_code: price(39), placeholder: price(39), broken_media: price(49), broken_links: price(49), no_booking: price(129), no_mobile: price(199), slow: price(149), dated: price(39), no_tel: price(39), outdated_cms: price(79) }).prefault({}),
  pl: z.object({ cert: price(149), no_https: price(149), raw_code: price(119), placeholder: price(119), broken_media: price(149), broken_links: price(149), no_booking: price(399), no_mobile: price(599), slow: price(449), dated: price(119), no_tel: price(119), outdated_cms: price(249) }).prefault({}),
});
export type FixPrices = z.infer<typeof FixPricesSchema>;
export const FIX_PROBLEMS = ['no_booking', 'cert', 'no_https', 'raw_code', 'placeholder', 'broken_media', 'broken_links', 'no_mobile', 'slow', 'dated', 'no_tel', 'outdated_cms'] as const;

export const OutreachSettingsSchema = z.object({
  /** Prices of the fixes the letter writers offer (see FixPricesSchema). */
  fixPrices: FixPricesSchema.prefault({}),
  /** Messages per channel per local calendar day (initial messages + follow-ups). */
  limits: z
    .object({
      facebook: dailyLimit(3),
      instagram: dailyLimit(3),
      email: dailyLimit(10),
      useme: dailyLimit(5),
      other: dailyLimit(5),
    })
    .prefault({}),
  /**
   * Follow-up N is due `offsets[N]` days after the previous contact. Default: empty, which means one message per lead and no reminders
   * (Poland: art. 398 PKE; US: a reminder to a silent lead mostly costs reputation); a second round is then started by hand (paused lead → queued).
   */
  followUpOffsets: z.array(z.number().int().min(1).max(90)).max(5).default([]),
  /** After the last follow-up, wait this many days for a reply before cooling the lead down. */
  replyWindowDays: z.number().int().min(1).max(90).default(7),
  /** How long a cooled-down lead stays paused before it is offered again. */
  cooldownDays: z.number().int().min(1).max(365).default(30),
  /**
   * Poland: write also to leads that do not invite offers. Off by default (art. 398 PKE wants the firm's consent for
   * an e-mail offer); the owner switched it on 2026-11-05 knowing the risk: one letter per firm, from a separate
   * mailbox (not the US one), with an opt-out line.
   */
  plCold: z.boolean().default(false),
  /** Value of the `{portfolio_url}` placeholder. */
  portfolioUrl: zUrlOrEmpty.default(''),
  /** Value of the `{footer}` placeholder: signature, postal address and the "reply no" line every e-mail must carry. */
  footer: z.string().max(1000).default(''),
  /** Address the mail comes from and the host name announced when an address is checked (only used for checking). */
  senderEmail: z.string().trim().max(200).default(''),
  heloHost: z.string().trim().max(200).default(''),
});

export const NotificationSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  followUps: z.boolean().default(true),
  deadlines: z.boolean().default(true),
  tasks: z.boolean().default(true),
  signals: z.boolean().default(true),
  /** Local hour of the daily digest (follow-ups due, tasks for today). */
  digestHour: z.number().int().min(0).max(23).default(9),
  /** Warn about project deadlines this many days ahead (0 = only on the day). */
  deadlineDaysAhead: z.number().int().min(0).max(14).default(1),
});

export const AppBehaviorSettingsSchema = z.object({
  closeToTray: z.boolean().default(true),
  startHidden: z.boolean().default(false),
  autostart: z.boolean().default(false),
  /** the way in after the title screen goes through the S3X://PASS reader (Title/PassGate.tsx); off = straight in (22.12: off until he turns it on) */
  passGate: z.boolean().default(false),
  /** Local debugging port 127.0.0.1:9222 so Llivel can see and drive the running app; the app restarts to apply it. */
  llivelLink: z.boolean().default(false),
  /** Programs (full .exe paths) the port guard lets connect without an alarm; Claude Code is trusted on its own. */
  linkTrusted: z.array(z.string().max(500)).max(50).default([]),
  /** The link turns itself off after this many hours without a connection (0 = never). */
  linkAutoOffHours: z.number().int().min(0).max(168).default(12),
  reducedMotion: z.boolean().default(false),
  /**
   * Look of the app (styles/chrome.css, from the owner's UI sheets): 'chrome' = the window is a chrome object on the
   * desktop (transparent window, the frame's thorns over the desktop); 'chrome-thin' = the same chrome controls in an
   * ordinary window with a thin chrome edge and small corner thorns; 'classic' = the previous hairline look.
   */
  skin: z.enum(['chrome', 'chrome-thin', 'classic']).default('chrome'),
  /** Menu plates in the chrome skin: drawn live by code (liquid glass pours in) or the cut-out pictures. */
  plates: z.enum(['live', 'image']).default('live'),
  /** Buttons, chips and toggles in the chrome skin: drawn live by code (renderer/lib/live-controls.ts) or the cut-out pictures. */
  controls: z.enum(['live', 'image']).default('live'),
  /** «Посмотри на меня»: lets the app take one camera frame when asked. Off by default; without it the app has no camera access at all. */
  camera: z.boolean().default(false),
  /** Interface language: Russian (the source), Polish or English (a live layer over it, renderer/lib/live-translate.ts). Agents answer in it too. */
  uiLanguage: z.enum(UI_LANGUAGES).default('ru'),
  /** «Тишина»: everything REVERSE does by itself that acts or spends is held (see main/core/silence.ts) */
  silence: z.boolean().default(false),
});

export const FeedSettingsSchema = z.object({
  pollEnabled: z.boolean().default(false),
  pollIntervalMin: z.number().int().min(5).max(1440).default(15),
  /** Origin of the configured feed URL, for display only (the URL itself is a secret). */
  pollOrigin: z.string().max(300).default(''),
  webhookEnabled: z.boolean().default(false),
  webhookPort: z.number().int().min(1024).max(65535).default(47821),
});

export const ASSISTANT_PROVIDERS = ['mock', 'openai-compatible', 'office'] as const;

export const ASSISTANT_VOICES = ['llivel', 'system'] as const;

export const AssistantSettingsSchema = z.object({
  /** llivel = Llivel, the working voice for now; system = the voice of S3X SYSTEM (kept for when it gets its own voice). */
  voice: z.enum(ASSISTANT_VOICES).default('llivel'),
  provider: z.enum(ASSISTANT_PROVIDERS).default('mock'),
  /** provider 'office': the engine slot the chat asks first (0 = the usual order; 6 = Claude · Глаз on the Pro subscription); the rest stay as fallback. */
  engineSlot: z.number().int().min(0).max(24).default(6),
  /** OpenAI-compatible base URL, e.g. https://openrouter.ai/api/v1 or http://127.0.0.1:4000/v1 */
  baseUrl: zUrlOrEmpty.default(''),
  model: z.string().trim().max(200).default(''),
  temperature: z.number().min(0).max(2).default(0.2),
  /** Max provider round-trips (tool calls) per question. */
  maxSteps: z.number().int().min(1).max(10).default(5),
  /** Max characters of a single tool result passed to the model. */
  toolResultBudget: z.number().int().min(500).max(20000).default(4000),
  /** Recent messages sent verbatim; older ones go through the summarisation hook. */
  historyMessages: z.number().int().min(2).max(50).default(12),
  requestTimeoutSec: z.number().int().min(5).max(300).default(60),
});

export const AUTONOMY_MAX = 4;

/**
 * The system's own mechanics, each one the owner switches on or off (Настройки → «Механики», the list with its words is
 * shared/mechanics.ts). Off stops a mechanic's new changes at once; what it already changed stays, and «откатить всё»
 * in the same place undoes it, newest first (core/actions.ts, `systemChange` / `undoMechanic`).
 */
export const MechanicsSchema = z.object({
  /** a trouble nobody fixed in its time climbs a level: agent → headquarters → the system → the owner (agents/cardinal/pain.ts) */
  painLadder: z.boolean().default(true),
  /** a trouble code can fix goes to the Eye without a window: fixed in its own copy, checked, judged, installed at night (agents/cardinal/repair.ts) */
  repairer: z.boolean().default(true),
  /** a coin's launch read once from the chain: bundlers and snipers in the checklist (pulse/launch.ts) */
  launchRead: z.boolean().default(true),
  /** new Florida companies from the state's files, watched for their first site (finder/new-firms.ts) */
  newFirms: z.boolean().default(true),
  /** what the owner praised becomes a line of the agent's book, counted per task (habitat/skills.ts) */
  skillBook: z.boolean().default(true),
  /** a lesson the two keys split on is judged by a third engine of another family, two against one (habitat) */
  thirdKey: z.boolean().default(true),
  /** non-urgent toasts beyond a day's budget are held and shown as one summary card (core/attention.ts) */
  attention: z.boolean().default(true),
  /** a task's «Зачем / Готово, если / Граница» lines lead its card, and the agent reports on the sign (agents/intent.ts) */
  intent: z.boolean().default(true),
  /** the admitted strategies open nothing new while the market drifts from the one they were tested on (pulse/drift.ts) */
  driftGuard: z.boolean().default(true),
  /** the demo account takes half steps when SOL or the market falls and none when it crashes (pulse/stress.ts) */
  stressSteps: z.boolean().default(true),
  /** an agent that fell in the last red-team run works as if it read foreign text, until it holds (agents/cardinal/shield.ts) */
  shield: z.boolean().default(true),
  /** the finder searches the states and niches of those who answered first, from 3 answers on (finder/lookalike.ts) */
  lookalike: z.boolean().default(true),
  /** once a night the next letters to go get their last look at the site early (agents/mail/night-prep.ts) */
  nightPrep: z.boolean().default(true),
  /** the lab picks parents per cell of family × holding style, so rare styles stay alive (pulse/lab.ts eliteCells) */
  eliteMap: z.boolean().default(true),
  /** a quest whose goal is reached and held a day closes itself, «да» or not (agents/cardinal/quest-goals.ts) */
  questGoals: z.boolean().default(true),
  /** a cheap quest for the office that waited a day is taken by the office itself, one a day (agents/cardinal/quest-autostart.ts) */
  questAutostart: z.boolean().default(true),
  /** at night the owner's corrections of each agent are folded into its memory: repeats as one line, the forgotten back (agents/cardinal/memory-sleep.ts) */
  sleepMemory: z.boolean().default(true),
  /** a daily duty whose results nobody took further in 30 days runs on Mondays only (agents/cardinal/idle-duties.ts) */
  idleDuties: z.boolean().default(true),
  /** no letter goes on the region's quiet days: 24.12–01.01 and the days its small businesses close (agents/mail/send-window.ts) */
  holidays: z.boolean().default(true),
  /** a first letter offers the screenshot of the fault instead of a price; off until the owner says yes (agents/mail/picture-ask.ts) */
  pictureAsk: z.boolean().default(false),
  /** a part of the Cardinal's map that held its bar for a week gets the next step of it (agents/cardinal/rising-bar.ts) */
  risingBar: z.boolean().default(true),
  /** the Cardinal's map grows and thins out by itself: new branches out of knowledge, dry ones closed (agents/cardinal/tree-growth.ts) */
  treeGrowth: z.boolean().default(true),
  /** the archive's knowledge is copied into the Obsidian vault, one note in the system's own folder */
  vaultCopy: z.boolean().default(true),
});
export type Mechanics = z.infer<typeof MechanicsSchema>;

/** The inner layer: the Eye's autonomy, the current direction and how the Summary is shown. */
export const ReverseSettingsSchema = z.object({
  /**
   * What the Eye may do on its own: 0 = nothing (only proposals) … 4 = every reversible internal
   * change (tags, links, drafts, sorting, archiving duplicates). Outbound or irreversible steps
   * always wait for a click, whatever the level.
   */
  autonomy: z.number().int().min(0).max(AUTONOMY_MAX).default(2),
  /** One line: the current focus (`direction → …`); highlights the matching project. */
  direction: z.string().trim().max(120).default(''),
  /** Summary as a dense table instead of the scene. */
  listView: z.boolean().default(false),
  /**
   * The Eye's second look at every new commit of REVERSE (agents/run/code-review.ts). Off by default: Llivel and the Eye
   * already check each other. While off, new commits go into the
   * journal as baseline, so switching it on does not send the backlog to Claude.
   */
  codeReview: z.boolean().default(false),
  /** the system's own mechanics, on or off */
  mechanics: MechanicsSchema.prefault({}),
  /** Modules left out of the side menu (still reachable from the command palette, Ctrl+K). */
  hiddenModules: z.array(z.string().max(30)).max(20).default(['projects', 'content']),
  /** Folder of the user's Markdown vault (Memory graph). Empty = not set. Read-only until an explicit Save. */
  vaultPath: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(v), { message: 'absolutePath' })
    .default(''),
  /** Vault folders (relative to the vault, `/`) the system may read. Everything else stays closed. `.` = the whole vault. */
  vaultShared: z.array(z.string().trim().min(1).max(300)).max(60).default([]),
  /** Folders inside a shared one that stay closed anyway. */
  vaultClosed: z.array(z.string().trim().min(1).max(300)).max(60).default([]),
  /** The system's own folder inside the vault: the only place it may create notes. Empty = it may not write. */
  vaultSystem: z.string().trim().max(300).default('REVERSE'),
  /** Address of the brand website's operator API (the local dev site by default). */
  siteUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || isHttpUrl(v), { message: 'httpUrl' })
    .default('http://localhost:3000'),
  /** Holders whose pass cards are pinned on the "Сайт" screen. */
  siteHolders: z
    .array(z.string().trim().toUpperCase().regex(/^S3X-\d{6}$/))
    .max(12)
    .default(['S3X-000006', 'S3X-000009']),
  /** Folder of the website project; "start the site" runs `npm run dev` there. Empty = not set. */
  siteDir: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(v), { message: 'absolutePath' })
    .default(''),
});

/** The team: what every computer of the shared REVERSE agrees on. */
export const TeamSettingsSchema = z.object({
  /** public address of the update feed (the R2 bucket with latest.yml); empty = no automatic updates */
  updateFeedUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https:\/\/[^\s]+$/.test(v), { message: 'httpsUrl' })
    .default(''),
  /** minutes between checks for a new version (the release signal in the shared database is instant anyway) */
  updateEveryMin: z.number().int().min(1).max(60).default(2),
});

export const SettingsSchema = z.object({
  outreach: OutreachSettingsSchema.prefault({}),
  notifications: NotificationSettingsSchema.prefault({}),
  app: AppBehaviorSettingsSchema.prefault({}),
  feeds: FeedSettingsSchema.prefault({}),
  assistant: AssistantSettingsSchema.prefault({}),
  reverse: ReverseSettingsSchema.prefault({}),
  team: TeamSettingsSchema.prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsSection = keyof Settings;

export const SETTINGS_SECTIONS = ['outreach', 'notifications', 'app', 'feeds', 'assistant', 'reverse', 'team'] as const satisfies readonly SettingsSection[];

/**
 * Settings that belong to one computer, not to the team: folders on its disks, its own chat engine, start-up
 * behaviour, what its owner hides or lets the Eye do. In the shared mode they live in a file next to the replica;
 * everything else is shared through the database. `'*'` = the whole section.
 */
export const DEVICE_KEYS: Partial<Record<SettingsSection, '*' | readonly string[]>> = {
  app: '*',
  notifications: '*',
  assistant: '*',
  reverse: ['vaultPath', 'vaultShared', 'vaultClosed', 'vaultSystem', 'siteDir', 'siteUrl', 'listView', 'codeReview', 'hiddenModules', 'autonomy', 'direction'],
};

export const SECTION_SCHEMAS = {
  outreach: OutreachSettingsSchema,
  notifications: NotificationSettingsSchema,
  app: AppBehaviorSettingsSchema,
  feeds: FeedSettingsSchema,
  assistant: AssistantSettingsSchema,
  reverse: ReverseSettingsSchema,
  team: TeamSettingsSchema,
} as const satisfies Record<SettingsSection, z.ZodType>;

type PlainObject = Record<string, unknown>;
const isPlainObject = (v: unknown): v is PlainObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep-merges plain objects; arrays and scalars in `patch` replace the target value. */
export function deepMerge<T>(target: T, patch: unknown): T {
  if (!isPlainObject(target) || !isPlainObject(patch)) return (patch === undefined ? target : patch) as T;
  const out: PlainObject = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}
