import { MockProvider } from '@main/system/mock-provider';
import type { ChatProvider, ChatRequest, ChatResponse } from '@main/system/provider';
import type { AgentRunner } from './runner';

/** The office engines as one provider: the Eye (Ctrl+J) and the agents share the same brain, the same switching and the same daily budgets. */
export class OfficeProvider implements ChatProvider {
  readonly id = 'office';
  readonly name = 'Движки офиса агентов';
  readonly model = null;

  /** `preferSlot` is read on every request, so a settings change applies without a restart (0 = the usual order). */
  constructor(
    private readonly runner: AgentRunner,
    private readonly preferSlot: () => number = () => 0,
  ) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const response = await this.runner.engines.chat(null, request.messages, request.tools ?? [], false, request.signal, this.preferSlot());
    // every engine resting or out of budget: the Eye keeps answering offline, as before
    return response ?? new MockProvider().chat(request);
  }
}
