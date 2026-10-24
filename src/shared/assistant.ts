/** Shapes of an assistant turn, shared by the main process and the UI. */
export interface TraceEntry {
  tool: string;
  args: unknown;
  ok: boolean;
  error: string | null;
  /** characters of the (possibly truncated) result passed to the model */
  chars: number;
  truncated: boolean;
  /** records the answer may cite, e.g. "lead:12" */
  records: string[];
}

export interface AnswerMeta {
  provider: string;
  model: string | null;
  steps: number;
  trace: TraceEntry[];
  citations: string[];
  /** citations of records that no tool returned in this turn */
  unverified: string[];
  /** ids of actions proposed in this turn (pending until confirmed) */
  proposals: number[];
  error: string | null;
}
