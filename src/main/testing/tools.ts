import { toDayKey } from '@shared/dates';
import type { AppContext } from '../core/context';
import { readOnlyView } from '../db/readonly';
import type { AssistantTool, ToolContext } from '../system/tool-types';

/** Finds a module tool by name and runs it the way the assistant would (args parsed by zod). */
export function runTool(ctx: AppContext, name: string, args: unknown, userText = ''): unknown {
  const tool = ctx.modules.flatMap((m) => m.tools?.(ctx) ?? []).find((t: AssistantTool) => t.name === name);
  if (!tool) throw new Error(`tool ${name} not found`);
  const now = ctx.clock.now();
  const toolCtx: ToolContext = { db: readOnlyView(ctx.db), now, today: toDayKey(now), settings: ctx.settings.get(), userText };
  return tool.run(tool.args.parse(args), toolCtx);
}
