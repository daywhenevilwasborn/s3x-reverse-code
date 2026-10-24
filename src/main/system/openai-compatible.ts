import { z } from 'zod';
import { truncate } from '@shared/text';
import type { HttpFetch } from '../core/context';
import { ProviderError, type ChatMessage, type ChatProvider, type ChatRequest, type ChatResponse, type ToolCall } from './provider';

export interface OpenAICompatibleOptions {
  /** e.g. https://openrouter.ai/api/v1, http://127.0.0.1:4000/v1 (LiteLLM), http://localhost:11434/v1 */
  baseUrl: string;
  model: string;
  apiKey: string | null;
  temperature: number;
  timeoutMs: number;
  fetch: HttpFetch;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** https everywhere; plain http only for a server on this machine (the API key must not travel in clear). */
export function checkBaseUrl(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol === 'https:') return null;
    if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return null;
    return 'base URL must be https:// (plain http is allowed only for localhost)';
  } catch {
    return 'invalid base URL';
  }
}

const ResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() })), z.null()]).optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                type: z.string().optional(),
                function: z.object({ name: z.string(), arguments: z.string().optional() }),
              }),
            )
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).optional(),
});

function toWire(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })),
    };
  }
  return { role: message.role, content: message.content };
}

export class OpenAICompatibleProvider implements ChatProvider {
  readonly id = 'openai-compatible';
  readonly name: string;
  readonly model: string;

  constructor(private readonly options: OpenAICompatibleOptions) {
    const problem = checkBaseUrl(options.baseUrl);
    if (problem) throw new ProviderError(problem);
    this.model = options.model;
    this.name = `OpenAI-compatible · ${new URL(options.baseUrl).host}`;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const body = {
      model: this.options.model,
      temperature: request.temperature ?? this.options.temperature,
      messages: request.messages.map(toWire),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
            tool_choice: 'auto',
          }
        : {}),
    };
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.options.fetch(`${this.options.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      throw new ProviderError(`request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    if (!response.ok) throw new ProviderError(`HTTP ${response.status}: ${truncate(text, 300)}`);
    let parsed: z.infer<typeof ResponseSchema>;
    try {
      parsed = ResponseSchema.parse(JSON.parse(text));
    } catch {
      throw new ProviderError(`unexpected response: ${truncate(text, 200)}`);
    }
    const choice = parsed.choices[0]!;
    const content = choice.message.content;
    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? [])
      .filter((c) => !c.type || c.type === 'function')
      .map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments ?? '{}' }));
    return {
      message: {
        content: typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : '',
        toolCalls,
      },
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}),
      ...(parsed.usage
        ? {
            usage: {
              ...(parsed.usage.prompt_tokens !== undefined ? { promptTokens: parsed.usage.prompt_tokens } : {}),
              ...(parsed.usage.completion_tokens !== undefined ? { completionTokens: parsed.usage.completion_tokens } : {}),
            },
          }
        : {}),
    };
  }
}
