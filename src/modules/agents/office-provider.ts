import { MockProvider } from '@main/system/mock-provider';
import type { ChatProvider, ChatRequest, ChatResponse } from '@main/system/provider';
import type { AgentRunner } from './runner';

/** The office engines as one provider: the Eye (Ctrl+J) and the agents share the same brain, the same switching and the same daily budgets. */
export class OfficeProvider implements ChatProvider {
  readonly id = 'office';
  readonly name = 'Движки офиса агентов';
  readonly model = null;

  constructor(private readonly runner: AgentRunner) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const response = await this.runner.chat(null, request.messages, request.tools ?? [], false, request.signal);
    // every engine resting or out of budget: the Eye keeps answering offline, as before
    return response ?? new MockProvider().chat(request);
  }
}
