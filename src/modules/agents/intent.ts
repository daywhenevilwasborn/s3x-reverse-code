/**
 * The commander's intent of a task (the mechanic «Замысел задачи»): why it is done, by what sign it is done, and what
 * must not be touched. A plan breaks on the first surprise; an agent that knows the why can act on it when the letter
 * of the task no longer fits. The intent is read from the task's own text — lines that start with «Зачем:»,
 * «Готово, если:» (or «Успех:») and «Граница:» — so nothing new has to be filled in, and a task without them works as
 * before. Pure.
 */
export interface Intent {
  why: string;
  success: string;
  limit: string;
}

const FIELDS: [keyof Intent, RegExp][] = [
  ['why', /^(зачем|цель|why)$/i],
  ['success', /^(готово,? если|признак успеха|успех|success|done when)$/i],
  ['limit', /^(граница|границы|нельзя|не трогать|limit)$/i],
];

export function intentOf(text: string): Intent | null {
  const out: Intent = { why: '', success: '', limit: '' };
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[-•*]?\s*([^:—]{2,24}?)\s*[:—]\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const field = FIELDS.find(([, re]) => re.test(m[1]!.trim()));
    if (field && !out[field[0]]) out[field[0]] = m[2]!.slice(0, 400);
  }
  return out.why || out.success || out.limit ? out : null;
}

/** The card's block: the intent first, so the agent reads the task through it. */
export function intentBlock(i: Intent | null): string {
  if (!i) return 'Замысел не указан: прежде чем делать, одной строкой назови для себя, зачем это владельцу и по какому признаку будет видно, что готово.';
  const lines = [i.why && `- зачем: ${i.why}`, i.success && `- готово, если: ${i.success}`, i.limit && `- граница (не трогать): ${i.limit}`].filter(Boolean);
  return `Замысел задачи (если обстоятельства изменились — действуй по замыслу, а не по букве; границу не переходи никогда):\n${lines.join('\n')}`;
}

/** The closing line of the card: with a sign of success, the agent says whether it is met. */
export function closingLine(i: Intent | null): string {
  const base = 'В конце: что сделано, что осталось, что ждёт решения человека.';
  return i?.success ? `${base} И отдельной строкой: признак «${i.success}» — выполнен или нет, и чем это видно.` : base;
}
