import { describe, expect, it } from 'vitest';
import { dmText, saveDmDrafts } from './dm-drafts';
import { DM_TASK } from '../run/recipes/letters';

describe('Instagram/Facebook drafts go into the lead card (2026-11-05)', () => {
  it('reads each block, keeps only the message text and saves it by lead id', () => {
    const text = `## Лид #12: Map Coffee
**Канал:** instagram
**Причина (из проверки):** нет своего сайта
**Текст:**
Hi! Lulu here, an independent web designer working from Europe. I couldn't find a site for MAP Coffee, only Instagram.
I can put together a simple page with your real menu and hours. Interested?

Пропущено без письма:
- x

## Лид #13: Short
**Текст:** hi`;
    const saved: [number, string][] = [];
    expect(saveDmDrafts({ saveDmDraft: (id, t) => saved.push([id, t]) }, text)).toBe(1);
    expect(saved[0]![0]).toBe(12);
    expect(saved[0]![1]).toBe("Hi! Lulu here, an independent web designer working from Europe. I couldn't find a site for MAP Coffee, only Instagram. I can put together a simple page with your real menu and hours. Interested?");
    expect(dmText('no text here')).toBe('');
  });

  it('knows a DM task by its title', () => {
    expect(DM_TASK.test('Сообщения в Instagram следующим лидам США')).toBe(true);
    expect(DM_TASK.test('Личные сообщения лидам Польши')).toBe(true);
    expect(DM_TASK.test('Письма следующим лидам США')).toBe(false);
  });
});
