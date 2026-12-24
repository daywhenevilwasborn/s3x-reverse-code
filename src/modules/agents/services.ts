/**
 * The office's services, one of each per app: the agents, their runner, the letters going out and coming in, the voice.
 */
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { vaultService } from '@modules/notes/api';
import { InboxService } from './mail/inbox';
import { OutboxService } from './mail/outbox';
import { AgentRunner } from './run/runner';
import { AgentsService } from './service';
import { sharedVoice, VoiceService } from './voice';

export const agentsService = perContext((ctx: AppContext) => new AgentsService(ctx));

/** Reads a vault note for an agent; any problem (no vault, closed zone, missing file) just means "no material". */
export const reader = (ctx: AppContext) => (rel: string): string | null => {
  try {
    return vaultService(ctx).read(rel).content;
  } catch {
    return null;
  }
};

export const outboxService = perContext((ctx: AppContext) => new OutboxService(ctx, agentsService(ctx)));
export const inboxService = perContext((ctx: AppContext) => new InboxService(ctx, agentsService(ctx), () => outboxService(ctx).boxes.readable().map((b) => ({ ...b, access: outboxService(ctx).boxes.imapAccess(b.id) }))));

export const voiceService = perContext((ctx: AppContext) => new VoiceService(ctx, agentsService(ctx), undefined, sharedVoice(ctx.log), undefined, null));

export const agentRunner = perContext((ctx: AppContext) => new AgentRunner(agentsService(ctx), ctx, reader(ctx)));
