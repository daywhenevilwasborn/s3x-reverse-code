import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { GoalVerdict } from './run/goal-verdict';

export const DEPARTMENTS = ['research', 'content', 'creative', 'build', 'clients', 'analytics', 'guard', 'core', 'mail-us', 'mail-pl', 'frontoffice', 'pulse'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const TASK_STATUSES = ['queued', 'running', 'waiting', 'done', 'failed'] as const;
export type AgentTaskStatus = (typeof TASK_STATUSES)[number];

/** The office as a galaxy: light = real results of the last 7 days, not the number of reports. */
export interface GalaxyStar {
  id: number;
  /** experience from results in the world over 7 days: letters sent, replies, companies for the caller, deals */
  light: number;
  /** finished tasks over 7 days (reports included) */
  done: number;
  failed: number;
  lastAt: string | null;
  lastTitle: string;
  /** the latest results that gave light, newest first */
  deeds: string[];
}
export interface Galaxy {
  stars: GalaxyStar[];
  totals: { light: number; done: number; waitingYes: number; sent: number; companies: number; offers: number };
}

export interface AgentInfo {
  id: number;
  slug: string;
  name: string;
  department: Department;
  role: string;
  goal: string;
  rules: string;
  tools: string[];
  skills: string[];
  /** slugs of the agents this one hands its work to */
  feeds: string[];
  /** brand = S.3.X. world only · client = client/demo work, no brand lore · shared = neutral */
  scope: 'brand' | 'client' | 'shared';
  /** vault notes the agent reads before working (brand agents get lore, client agents never do) */
  files: string[];
  /** true = anything it makes leaves the building, so a human signs it off first */
  outbound: boolean;
  /** the engine slot this agent prefers (0 = the usual order) */
  preferSlot: number;
  open: number;
  waiting: number;
  /** of `waiting`, the tasks that wait for the owner (not letters approved and queued in a mailbox that sends by itself) */
  waitingOwner: number;
  running: number;
  good: number;
  bad: number;
  /** finished tasks / failed tasks: the raw material of the level */
  done: number;
  failed: number;
  /** experience from real results of the world (replies, deals), on top of the finished tasks */
  bonus: number;
  /** the layer the owner opened by hand (0–5), or null */
  grant: number | null;
}

export interface AgentTask {
  id: number;
  agentId: number;
  agentName: string;
  title: string;
  brief: string;
  status: AgentTaskStatus;
  result: string;
  /** which engine answered, who was skipped and why */
  log: string;
  createdAt: string;
  updatedAt: string;
}

export interface EngineTrial {
  at: string;
  slot: number;
  status: 'running' | 'done';
  models: { model: string; passed: number; asked: number; silent: number; medianMs: number; faults: string[] }[];
}

export interface AgentEngine {
  slot: number;
  name: string;
  baseUrl: string;
  model: string;
  priority: number;
  enabled: boolean;
  hasKey: boolean;
  cooldownUntil: string | null;
  lastError: string;
  ok: number;
  fail: number;
  /** 0 = no cap */
  reqCap: number;
  tokenCap: number;
  /** used today */
  dayReq: number;
  dayTokens: number;
}

export interface PipelineStage {
  agent: string;
  agentName: string;
  title: string;
  taskId: number | null;
  status: AgentTaskStatus | 'pending';
}
export interface Pipeline {
  slug: string;
  name: string;
  about: string;
  runId: number | null;
  runStatus: string | null;
  /** a goal's end by its own sign of done; null for the other conveyors and for a goal that is still going */
  verdict: GoalVerdict | null;
  stages: PipelineStage[];
}

export interface AgentFeedback {
  id: number;
  agentId: number;
  taskId: number | null;
  verdict: 'good' | 'bad';
  note: string;
  createdAt: string;
}

export interface AgentEvent {
  id: number;
  taskId: number | null;
  agentId: number;
  agentName: string;
  /** the agent it handed work to (kind = handoff) */
  peerId: number | null;
  peerName: string | null;
  /** start · step · tool · say · engine · wait · handoff · result · error */
  kind: string;
  text: string;
  at: string;
  /** the step's data: tool, arguments, result, time; for an engine's answer, model and tokens */
  meta?: TraceMeta | null;
}

/** What one step of an agent did, as the journal shows it. Every field is optional: old steps have only some. */
export interface TraceMeta {
  /** model step number in the run, from 1 */
  step?: number;
  tool?: string;
  args?: string;
  result?: string;
  ok?: boolean;
  ms?: number;
  engine?: string;
  model?: string;
  tokens?: number;
}

/** One line of the ledger of the office's own decisions: what it started, skipped or put off, and why. */
export interface AgentDecision {
  id: number;
  at: string;
  source: 'routine' | 'autorun' | 'leash' | 'plan';
  kind: 'fire' | 'skip' | 'defer';
  agent: string;
  taskId: number | null;
  reason: string;
}

/** An idea the office staged by itself, with the reason; it waits for a «да». */
export type { DossierChange, DossierClaim, DossierSource, LetterDossier, MailboxInfo, OutboxItem } from './mail/outbox-types';
import { MAILBOX_IDS, type LetterDossier, type MailboxInfo, type OutboxItem } from './mail/outbox-types';
import { PLACES } from './mail/placement';

/** A mailbox by its id ('us', 'us.2', …); older callers name only the region = the region's first mailbox. */
const zBox = { id: z.enum(MAILBOX_IDS).optional(), region: z.enum(['us', 'pl']).optional() };

export const MailboxSaveSchema = z.object({
  ...zBox,
  preset: z.string().max(20).optional(),
  host: z.string().max(200),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  user: z.string().max(200),
  fromName: z.string().max(80),
  fromEmail: z.string().max(200),
  perDay: z.number().int().min(0).max(100),
  enabled: z.boolean(),
  password: z.string().max(500).optional(),
});

export interface AgentProposal {
  id: number;
  agent: string;
  title: string;
  why: string;
  at: string;
  /** the agent explains itself: what it does, why it proposes this, what happens on «да» and on «нет» */
  what: string;
  /** «подробнее»: the brief it would work from and the last result of the same job */
  detail: string;
}

export interface AgentDetail {
  agent: AgentInfo;
  tasks: AgentTask[];
  feedback: AgentFeedback[];
}

/** The two Claude Code sessions the bridge keeps alive: Llivel (main account) and the Eye (second account). */
export const SESSION_IDS = ['llivel', 'eye'] as const;
export type SessionId = (typeof SESSION_IDS)[number];

/** One turn of a session as the voice sees it: not found yet, working (tool steps so far), or done with its last words. */
export interface BrowserPanelState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
}

export interface BridgeTurn {
  state: 'missing' | 'working' | 'done';
  steps: number;
  text: string;
  /** everything the session has said in this turn so far, in order (its words between the tools), so the voice can say them as they come */
  said?: string[];
}

export interface BridgeSession {
  id: SessionId;
  title: string;
  running: boolean;
  pid: number | null;
  startedAt: string;
  lastOutputAt: string | null;
  exitCode: number | null;
  clients: number;
}

/** Limits and context of one account, from its status line (written when an interactive session answers). */
export interface BridgeUsage {
  account: string;
  at: string | null;
  fiveHour: { pct: number; resetsAt: string } | null;
  week: { pct: number; resetsAt: string } | null;
  /** how full the context window of that account's last session is, % */
  context: number | null;
  model: string | null;
}

export interface BridgeInfo {
  installed: boolean;
  running: boolean;
  version: number | null;
  /** loopback port and token for the terminal WebSocket; the renderer attaches with them */
  port: number | null;
  token: string | null;
  sessions: BridgeSession[];
  usage: BridgeUsage[];
}

export const agentsContract = defineContract('agents', {
  /** The live feed, newest first; one agent's own events when agentId is given. */
  feed: query(z.object({ agentId: zId.optional(), limit: z.number().int().min(1).max(300).prefault(80) }).prefault({})).returns<AgentEvent[]>(),
  /** One task's steps, oldest first: what the agent chose, called and got back. */
  trace: query(z.object({ taskId: zId })).returns<AgentEvent[]>(),
  overview: query(NoInput).returns<AgentInfo[]>(),
  galaxy: query(NoInput).returns<Galaxy>(),
  detail: query(z.object({ id: zId })).returns<AgentDetail>(),
  tasks: query(z.object({ status: z.enum(TASK_STATUSES).optional() }).prefault({})).returns<AgentTask[]>(),
  taskCreate: mutation(
    z.object({ agentId: zId, title: z.string().trim().min(1).max(200), brief: z.string().max(10_000).prefault('') }),
  ).returns<AgentTask>(),
  mailboxes: query(NoInput).returns<MailboxInfo[]>(),
  mailboxSave: mutation(MailboxSaveSchema).returns<MailboxInfo[]>(),
  mailboxClearPassword: mutation(z.object(zBox)).returns<MailboxInfo[]>(),
  mailboxVerify: mutation(z.object(zBox)).returns<MailboxInfo[]>(),
  /** A test letter to the owner's own address; copyOf = an exact copy (subject, body, headers) of that outbox letter, to see where real letters land. */
  mailboxTest: mutation(z.object({ ...zBox, to: z.string().min(5).max(200), copyOf: zId.optional() })).returns<{ ok: true }>(),
  /** A copy of the mailbox's last real letter to the owner's own address, and his mark: which folder it landed in. */
  placementTest: mutation(z.object({ ...zBox, to: z.string().min(5).max(200) })).returns<MailboxInfo[]>(),
  placementMark: mutation(z.object({ ...zBox, at: z.string().max(40), where: z.enum(PLACES) })).returns<MailboxInfo[]>(),
  mailboxAuto: mutation(z.object({ ...zBox, on: z.boolean() })).returns<MailboxInfo[]>(),
  /** One more mailbox for the region (up to four); it starts off and empty. */
  mailboxAdd: mutation(z.object({ region: z.enum(['us', 'pl']) })).returns<MailboxInfo[]>(),
  /** Removes an extra mailbox and its password (the region's first one stays). */
  mailboxRemove: mutation(z.object({ id: z.enum(MAILBOX_IDS) })).returns<MailboxInfo[]>(),
  outbox: query(NoInput).returns<OutboxItem[]>(),
  outboxSend: mutation(z.object({ id: zId })).returns<OutboxItem[]>(),
  outboxSkip: mutation(z.object({ id: zId })).returns<OutboxItem[]>(),
  /** what a visitor sees where the letter points (a picture taken when the letter was written), or null */
  outboxPhoto: query(z.object({ id: zId })).returns<{ image: string; caption: string; at: string } | null>(),
  /** the letter's dossier: task, author and model, facts with what each stands on, address, who let it go, what changed, how it ended */
  outboxDossier: query(z.object({ id: zId })).returns<LetterDossier | null>(),
  /** the draft goes back to its writer with a remark; the lead stays open */
  outboxRewrite: mutation(z.object({ id: zId, note: z.string().max(500).default('') })).returns<OutboxItem[]>(),
  outboxRelease: mutation(z.object({ id: zId })).returns<OutboxItem[]>(),
  /** Lets go every held draft without remarks. */
  outboxReleaseClean: mutation(NoInput).returns<OutboxItem[]>(),
  layerGrant: mutation(z.object({ id: zId, layer: z.number().int().min(0).max(5).nullable() })).returns<AgentInfo>(),
  taskRemove: mutation(z.object({ id: zId })).returns<{ removed: boolean }>(),
  taskSet: mutation(z.object({ id: zId, status: z.enum(TASK_STATUSES), result: z.string().max(50_000).optional() })).returns<AgentTask>(),
  feedbackAdd: mutation(
    z.object({ agentId: zId, taskId: zId.optional(), verdict: z.enum(['good', 'bad']), note: z.string().trim().min(1).max(2_000) }),
  ).returns<AgentFeedback>(),
  engines: query(NoInput).returns<AgentEngine[]>(),
  engineSave: mutation(
    z.object({
      slot: z.number().int().min(1).max(24),
      name: z.string().trim().min(1).max(60),
      // an address, not an id or a key pasted into the wrong field (a Cloudflare account id broke Gemini's card)
      baseUrl: z.string().trim().min(8).max(300).regex(/^(https?:\/\/|claude-cli:\/\/)/, { message: 'адрес движка — это ссылка (https://…); ID аккаунта Cloudflare вставляй в его карточку вместо ID_АККАУНТА' }),
      model: z.string().trim().min(1).max(120),
      priority: z.number().int().min(1).max(99).prefault(10),
      enabled: z.boolean().prefault(true),
      reqCap: z.number().int().min(0).max(1_000_000).prefault(0),
      tokenCap: z.number().int().min(0).max(100_000_000).prefault(0),
      /** only sent when it changes; never returned */
      apiKey: z.string().trim().max(4000).optional(),
    }),
  ).returns<AgentEngine[]>(),
  engineRemove: mutation(z.object({ slot: z.number().int().min(1).max(24) })).returns<AgentEngine[]>(),
  /** The last trial of models on a slot's key (run/engine-trial.ts); null when there was none. */
  engineTrial: query(NoInput).returns<EngineTrial | null>(),
  /** Models the engine's service offers (asked with the stored key; the key never leaves the main process). */
  engineModels: query(z.object({ slot: z.number().int().min(1).max(24) })).returns<string[]>(),
  /** Runs the task through the engines in priority order; on a limit or an error the next engine takes over. */
  run: mutation(z.object({ id: zId })).returns<AgentTask>(),
  /** Conveyors: chains of agents, each stage handing its result to the next. */
  pipelines: query(NoInput).returns<Pipeline[]>(),
  pipelineStart: mutation(z.object({ slug: z.string().min(1).max(40), input: z.string().max(2000).prefault('') })).returns<{ runId: number }>(),
  /** Voice: Llivel speaks (Windows voice, local) and hears (Whisper: Groq when its key is there, else on this PC). */
  voiceInfo: query(z.object({ who: z.enum(['llivel', 'eye']).prefault('llivel') }).prefault({})).returns<{ tts: { voice: string; engine: string }; stt: { engine: 'groq' | 'local'; note: string }; speakers: string[]; speaker: string }>(),
  voiceSet: mutation(z.object({ speaker: z.enum(['svetlana', 'xenia', 'kseniya', 'baya', 'dmitry', 'aidar', 'eugene']), who: z.enum(['llivel', 'eye']).prefault('llivel') })).returns<{ speaker: string }>(),
  voiceSpeak: mutation(z.object({ text: z.string().trim().min(1).max(4000), who: z.enum(['llivel', 'eye']).prefault('llivel') })).returns<{ wav: string; ms: number }>(),
  /** Speech in any language → text and language (hint / translate modes). */
  voiceHearAny: mutation(z.object({ audio: z.string().min(100).max(14_000_000), mime: z.string().max(60).prefault('audio/wav') })).returns<{ text: string; lang: string; ms: number }>(),
  /** A quick card for what was heard: a hint to a question or a translation with a reply to say. */
  quickCard: mutation(z.object({ text: z.string().trim().min(2).max(2000), lang: z.string().max(5).prefault('ru'), kind: z.enum(['hint', 'translate']) })).returns<{ ru: string; native: string; ms: number }>(),
  voiceHear: mutation(z.object({ audio: z.string().min(100).max(14_000_000), mime: z.string().max(60).prefault('audio/webm') })).returns<{ text: string; engine: string; ms: number }>(),
  /** Pause the whole office: the running task stops at the next step and saves where it was; everything continues on resume (or on the next start). */
  /** What happened while the person was away (null when nothing to tell). */
  away: query(NoInput).returns<{ since: string; done: number; waiting: number; failed: number; resumed: number; top: { agent: string; title: string; status: AgentTaskStatus }[]; sections: import('./away').AwaySection[]; text: string } | null>(),
  awaySeen: mutation(NoInput).returns<null>(),
  /** The Twitch clip workers (their own folder, outside the office): read-only status for their own column. */
  twitch: query(NoInput).returns<import('./twitch').TwitchStatus | null>(),
  paused: query(NoInput).returns<{ paused: boolean }>(),
  pauseSet: mutation(z.object({ paused: z.boolean() })).returns<{ paused: boolean }>(),
  autorun: query(NoInput).returns<{ on: boolean }>(),
  autorunSet: mutation(z.object({ on: z.boolean() })).returns<{ on: boolean }>(),
  /** The quality screen: agents and engines over 7 / 14 / 30 days, what the checks caught, the owner's marks, what the system learned. */
  quality: query(z.object({ days: z.union([z.literal(7), z.literal(14), z.literal(30)]).prefault(14) }).prefault({})).returns<import('./cardinal/quality').QualityReport>(),
  /** The owner's switch over S3X://SYSTEM's self-development (the scout, the sieve, the quests); the rest of the office works on. */
  selfdevSet: mutation(z.object({ on: z.boolean() })).returns<{ on: boolean }>(),
  /** The ledger of the office's own decisions, newest first, and the day's leash (starts allowed per day, how many agents at once). */
  decisions: query(z.object({ limit: z.number().int().min(1).max(200).prefault(40) }).prefault({})).returns<AgentDecision[]>(),
  /** Hand-edit an agent's goal and rules (hot: used from its next run); reset restores the built-in text. */
  agentTune: mutation(z.object({ id: zId, goal: z.string().max(1000).prefault(''), rules: z.string().max(2000).prefault(''), reset: z.boolean().prefault(false) })).returns<AgentInfo>(),
  agentPrefer: mutation(z.object({ id: zId, slot: z.number().int().min(0).max(24) })).returns<AgentInfo>(),
  proposals: query(NoInput).returns<AgentProposal[]>(),
  routines: query(NoInput).returns<{ id: number; agent: string; title: string }[]>(),
  routineOff: mutation(z.object({ id: zId })).returns<{ ok: true }>(),
  proposalAct: mutation(z.object({ id: zId, approve: z.boolean() })).returns<{ ok: true }>(),
  /** the owner's answer to an agent's question (one of its options or his own words): the task goes on */
  proposalAnswer: mutation(z.object({ id: zId, choice: z.string().trim().min(1).max(300) })).returns<{ ok: true }>(),
  /** a word to a task: a running one takes it at its next step, a waiting one in its brief */
  taskNote: mutation(z.object({ id: zId, text: z.string().trim().min(1).max(2000) })).returns<{ ok: true; live: boolean }>(),
  leash: query(NoInput).returns<{ used: number; cap: number; parallel: number }>(),
  leashSet: mutation(z.object({ cap: z.number().int().min(0).max(1000).optional(), parallel: z.number().int().min(1).max(16).optional() })).returns<{ used: number; cap: number; parallel: number }>(),
  /** The prompt to hand to Claude Code for this agent: role, rules, what it was told before, then the task. */
  brief: query(z.object({ agentId: zId, taskId: zId.optional() })).returns<string>(),
  /** The session bridge: is it there, which sessions run, limits and context of both accounts. Starts it if needed. */
  bridgeInfo: query(NoInput).returns<BridgeInfo>(),
  /** continue = `claude --continue` (the last conversation of that account), new = a fresh one. */
  bridgeStart: mutation(z.object({ id: z.enum(SESSION_IDS), mode: z.enum(['continue', 'new']).prefault('continue') })).returns<BridgeInfo>(),
  bridgeStop: mutation(z.object({ id: z.enum(SESSION_IDS) })).returns<BridgeInfo>(),
  /** The presence floating over every window: on/off, whether clicks pass through, and bringing REVERSE forward. */
  presenceOverlay: mutation(z.object({ on: z.boolean() })).returns<{ on: boolean }>(),
  presenceOverlayState: query(NoInput).returns<{ on: boolean }>(),
  presenceMouse: mutation(z.object({ through: z.boolean() })).returns<null>(),
  presenceShowMain: mutation(NoInput).returns<null>(),
  presenceRelay: mutation(z.object({ msg: z.record(z.string(), z.unknown()) })).returns<null>(),
  /** «Посмотри на экран»: saves a picture of the screen (only on request) and returns where it lies, for the session to open. */
  presenceLook: mutation(NoInput).returns<{ path: string; width: number; height: number }>(),
  /** «Посмотри на меня»: saves one camera frame taken by the app's page (only with Settings → camera on, only on request). */
  presenceFrame: mutation(z.object({ dataUrl: z.string().max(6_000_000) })).returns<{ path: string }>(),
  /** The browser inside REVERSE: open a page, place it over the panel, go back/forward/reload/close. */
  browserOpen: mutation(z.object({ url: z.string().trim().min(1).max(2000) })).returns<BrowserPanelState>(),
  browserBounds: mutation(z.object({ rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).nullable() })).returns<null>(),
  browserNav: mutation(z.object({ action: z.enum(['back', 'forward', 'reload', 'close']) })).returns<BrowserPanelState>(),
  browserState: query(NoInput).returns<BrowserPanelState>(),
  /** A picture for a report on screen, fetched by the main process (public addresses only, images up to 4 MB) as a data URL. */
  mediaFetch: query(z.object({ url: z.string().trim().url().max(2000) })).returns<{ dataUrl: string }>(),
  /** A voice turn: after the prompt was typed into a session, how its answer stands (read from that session's transcript). */
  bridgeTurn: query(z.object({ id: z.enum(SESSION_IDS), prompt: z.string().trim().min(1).max(4000), since: z.string().max(40) })).returns<BridgeTurn>(),
});
