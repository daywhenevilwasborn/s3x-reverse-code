/** The JSON a model was asked for: its ```json block, else the outermost brackets. */
export function jsonFrom(answer: string): unknown {
  const tries: string[] = [];
  const block = /```json\s*([\s\S]*?)```/i.exec(answer)?.[1];
  if (block) tries.push(block);
  for (const [open, close] of [
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    const a = answer.indexOf(open);
    const b = answer.lastIndexOf(close);
    if (a >= 0 && b > a) tries.push(answer.slice(a, b + 1));
  }
  for (const t of tries) {
    try {
      return JSON.parse(t.trim()) as unknown;
    } catch {
      // the next way of reading it
    }
  }
  return null;
}
