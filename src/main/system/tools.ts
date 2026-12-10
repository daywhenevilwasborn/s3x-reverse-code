import { z } from 'zod';
import type { ActionKind } from '../core/actions';
import type { AppContext } from '../core/context';
import type { ToolSpec } from './provider';
import type { AssistantTool } from './tool-types';

export const PROPOSE_ACTION = 'propose_action';

export const ProposeArgsSchema = z.object({
  kind: z.string().min(1).max(60),
  payload: z.record(z.string(), z.unknown()),
  reason: z.string().max(500).optional(),
});

/** Read-only tools contributed by the active modules (names must be unique). */
export function moduleTools(ctx: AppContext): AssistantTool[] {
  const tools: AssistantTool[] = [];
  const names = new Set<string>();
  for (const module of ctx.modules) {
    for (const tool of module.tools?.(ctx) ?? []) {
      if (names.has(tool.name) || tool.name === PROPOSE_ACTION) throw new Error(`duplicate assistant tool "${tool.name}" in ${module.id}`);
      names.add(tool.name);
      tools.push(tool);
    }
  }
  return tools;
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete out['$schema'];
  return out;
}

export function toolSpec(tool: AssistantTool): ToolSpec {
  return { name: tool.name, description: tool.description, parameters: jsonSchema(tool.args) };
}

/** `propose_action` — the assistant's only path to writes and outbound messages. */
export function proposeActionSpec(kinds: readonly ActionKind[]): ToolSpec {
  const allowed = kinds.filter((k) => k.assistant);
  const catalogue = allowed
    .map((k) => `- ${k.kind}${k.outbound ? ' (sends data outside)' : ''}: payload ${JSON.stringify(jsonSchema(k.schema))}`)
    .join('\n');
  return {
    name: PROPOSE_ACTION,
    description:
      'Propose a change or an outbound message. Anything that sends data outside, and most changes, go to the pending list and run only after the user clicks confirm. Internal, reversible work (such as a task for the office) may run at once when the owner\'s autonomy level allows it: the answer then says done_automatically and carries the result, and the owner can undo it in the decision journal. Available kinds:\n' +
      catalogue,
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: allowed.map((k) => k.kind) },
        payload: { type: 'object', description: 'payload matching the schema of the kind' },
        reason: { type: 'string', description: 'one short line: why this is proposed' },
      },
      required: ['kind', 'payload'],
    },
  };
}
