import { splitDrafts } from './letter-style';

interface DmTarget {
  saveDmDraft(id: number, text: string): void;
}

/** The text of a «## Лид #id» block: what follows «**Текст:**», without a report the model may add after it. */
export function dmText(body: string): string {
  const m = body.match(/\*\*Текст:\*\*\s*([\s\S]*)$/i) ?? body.match(/Текст:\s*([\s\S]*)$/i);
  return (m?.[1] ?? '')
    .split(/\n\s*(?:Пропущено|---|#{2,})/)[0]!
    .replace(/\s+/g, ' ')
    .trim();
}

/** Puts each Instagram/Facebook draft into its lead's card; returns how many were saved. */
export function saveDmDrafts(leads: DmTarget, text: string): number {
  let saved = 0;
  for (const block of splitDrafts(text)) {
    const id = Number(/Лид\s*#(\d+)/.exec(block.heading)?.[1]);
    const body = dmText(block.body);
    if (!id || body.length < 40) continue;
    try {
      leads.saveDmDraft(id, body);
      saved += 1;
    } catch {
      // the lead is gone
    }
  }
  return saved;
}
