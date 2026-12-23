/**
 * Vendor-neutral chat interface. Implementations: MockProvider (deterministic, default, used by
 * tests and evals) and OpenAICompatibleProvider (any /chat/completions endpoint: LiteLLM,
 * OpenRouter, local servers, ...). Add another vendor by implementing `ChatProvider`.
 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  /** JSON text exactly as produced by the model (validated with zod before use). */
  arguments: string;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** assistant messages that request tools */
  toolCalls?: ToolCall[];
  /** tool result messages */
  toolCallId?: string;
  name?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments (generated from the zod schema). */
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  signal?: AbortSignal;
}

export interface ChatResponse {
  message: { content: string; toolCalls: ToolCall[] };
  model?: string;
  /** the full id of the model that answered, when the provider names it (the CLI's «sonnet» is an alias, 23.12) */
  served?: string;
  finishReason?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface ChatProvider {
  readonly id: string;
  readonly name: string;
  /** Model identifier for display, null when not applicable. */
  readonly model: string | null;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}
