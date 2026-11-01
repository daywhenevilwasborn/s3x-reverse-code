import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';

export const DEPARTMENTS = ['research', 'content', 'creative', 'build', 'clients', 'analytics', 'guard', 'core'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const TASK_STATUSES = ['queued', 'running', 'waiting', 'done', 'failed'] as const;
export type AgentTaskStatus = (typeof TASK_STATUSES)[number];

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
  open: number;
  waiting: number;
  running: number;
  good: number;
  bad: number;
  /** finished tasks / failed tasks: the raw material of the level */
  done: number;
  failed: number;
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
}

export interface AgentDetail {
  agent: AgentInfo;
  tasks: AgentTask[];
  feedback: AgentFeedback[];
}

export const agentsContract = defineContract('agents', {
  /** The live feed, newest first; one agent's own events when agentId is given. */
  feed: query(z.object({ agentId: zId.optional(), limit: z.number().int().min(1).max(300).prefault(80) }).prefault({})).returns<AgentEvent[]>(),
  overview: query(NoInput).returns<AgentInfo[]>(),
  detail: query(z.object({ id: zId })).returns<AgentDetail>(),
  tasks: query(z.object({ status: z.enum(TASK_STATUSES).optional() }).prefault({})).returns<AgentTask[]>(),
  taskCreate: mutation(
    z.object({ agentId: zId, title: z.string().trim().min(1).max(200), brief: z.string().max(10_000).prefault('') }),
  ).returns<AgentTask>(),
  taskSet: mutation(z.object({ id: zId, status: z.enum(TASK_STATUSES), result: z.string().max(50_000).optional() })).returns<AgentTask>(),
  feedbackAdd: mutation(
    z.object({ agentId: zId, taskId: zId.optional(), verdict: z.enum(['good', 'bad']), note: z.string().trim().min(1).max(2_000) }),
  ).returns<AgentFeedback>(),
  engines: query(NoInput).returns<AgentEngine[]>(),
  engineSave: mutation(
    z.object({
      slot: z.number().int().min(1).max(6),
      name: z.string().trim().min(1).max(60),
      baseUrl: z.string().trim().min(8).max(300),
      model: z.string().trim().min(1).max(120),
      priority: z.number().int().min(1).max(99).prefault(10),
      enabled: z.boolean().prefault(true),
      reqCap: z.number().int().min(0).max(1_000_000).prefault(0),
      tokenCap: z.number().int().min(0).max(100_000_000).prefault(0),
      /** only sent when it changes; never returned */
      apiKey: z.string().trim().max(4000).optional(),
    }),
  ).returns<AgentEngine[]>(),
  engineRemove: mutation(z.object({ slot: z.number().int().min(1).max(6) })).returns<AgentEngine[]>(),
  /** Models the engine's service offers (asked with the stored key; the key never leaves the main process). */
  engineModels: query(z.object({ slot: z.number().int().min(1).max(6) })).returns<string[]>(),
  /** Runs the task through the engines in priority order; on a limit or an error the next engine takes over. */
  run: mutation(z.object({ id: zId })).returns<AgentTask>(),
  /** Conveyors: chains of agents, each stage handing its result to the next. */
  pipelines: query(NoInput).returns<Pipeline[]>(),
  pipelineStart: mutation(z.object({ slug: z.string().min(1).max(40), input: z.string().max(2000).prefault('') })).returns<{ runId: number }>(),
  /** Voice: Лливель speaks (Windows voice, local) and hears (Whisper: Groq when its key is there, else on this PC). */
  voiceInfo: query(NoInput).returns<{ tts: { voice: string; engine: string }; stt: { engine: 'groq' | 'local'; note: string }; speakers: string[]; speaker: string }>(),
  voiceSet: mutation(z.object({ speaker: z.enum(['svetlana', 'xenia', 'kseniya', 'baya']) })).returns<{ speaker: string }>(),
  voiceSpeak: mutation(z.object({ text: z.string().trim().min(1).max(4000) })).returns<{ wav: string; ms: number }>(),
  voiceHear: mutation(z.object({ audio: z.string().min(100).max(14_000_000), mime: z.string().max(60).prefault('audio/webm') })).returns<{ text: string; engine: string; ms: number }>(),
  /** Pause the whole office: the running task stops at the next step and saves where it was; everything continues on resume (or on the next start). */
  /** What happened while the person was away (null when nothing to tell). */
  away: query(NoInput).returns<{ since: string; done: number; waiting: number; failed: number; resumed: number; top: { agent: string; title: string; status: AgentTaskStatus }[] } | null>(),
  awaySeen: mutation(NoInput).returns<null>(),
  paused: query(NoInput).returns<{ paused: boolean }>(),
  pauseSet: mutation(z.object({ paused: z.boolean() })).returns<{ paused: boolean }>(),
  autorun: query(NoInput).returns<{ on: boolean }>(),
  autorunSet: mutation(z.object({ on: z.boolean() })).returns<{ on: boolean }>(),
  /** The prompt to hand to Claude Code for this agent: role, rules, what it was told before, then the task. */
  brief: query(z.object({ agentId: zId, taskId: zId.optional() })).returns<string>(),
});
