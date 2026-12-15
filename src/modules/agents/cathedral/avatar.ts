/**
 * The owner's own figure in the cathedral: what he can change about it, the defaults, and a strict reader for the
 * stored copy (anything unknown or broken falls back to the default, so a bad save can never break the scene).
 */

export const AVATAR_OPTIONS = {
  build: ['slim', 'regular', 'broad'],
  head: ['hood', 'helm', 'mask', 'bare'],
  coat: ['long', 'short', 'none'],
  finish: ['chrome', 'onyx', 'gold', 'pearl'],
  accent: ['#c2585f', '#9a60ff', '#7fb2ff', '#c9a46a', '#e8ecf1'],
  sigil: ['none', 'spade', 'diamond', 'crown'],
} as const;

export interface AvatarConfig {
  build: (typeof AVATAR_OPTIONS.build)[number];
  head: (typeof AVATAR_OPTIONS.head)[number];
  coat: (typeof AVATAR_OPTIONS.coat)[number];
  finish: (typeof AVATAR_OPTIONS.finish)[number];
  accent: (typeof AVATAR_OPTIONS.accent)[number];
  sigil: (typeof AVATAR_OPTIONS.sigil)[number];
  cape: boolean;
  /** 0.9 … 1.15 of the agents' height */
  height: number;
  name: string;
}

export const DEFAULT_AVATAR: AvatarConfig = {
  build: 'regular',
  head: 'hood',
  coat: 'long',
  finish: 'onyx',
  accent: '#c2585f',
  sigil: 'crown',
  cape: true,
  height: 1.08,
  name: 'Lelouch',
};

/** Labels for the editor, in Russian like the rest of the interface. */
export const AVATAR_LABELS: Record<string, string> = {
  build: 'Сложение',
  head: 'Голова',
  coat: 'Плащ',
  finish: 'Материал',
  accent: 'Акцент',
  sigil: 'Знак',
  cape: 'Накидка',
  height: 'Рост',
  name: 'Имя',
  slim: 'тонкое',
  regular: 'обычное',
  broad: 'широкое',
  hood: 'капюшон',
  helm: 'шлем',
  mask: 'маска',
  bare: 'без',
  long: 'длинный',
  short: 'короткий',
  none: 'нет',
  chrome: 'хром',
  onyx: 'оникс',
  gold: 'золото',
  pearl: 'жемчуг',
  spade: 'пика',
  diamond: 'ромб',
  crown: 'корона',
};

const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);

/** Reads a stored avatar: unknown keys are ignored, wrong values take the default, numbers are clamped. */
export function readAvatar(raw: string | null | undefined): AvatarConfig {
  let o: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) o = parsed as Record<string, unknown>;
  } catch {
    o = {};
  }
  const d = DEFAULT_AVATAR;
  const h = typeof o.height === 'number' && Number.isFinite(o.height) ? Math.min(1.15, Math.max(0.9, o.height)) : d.height;
  // oxlint-disable-next-line eslint/no-control-regex -- strips control characters from a user-given name
  const name = typeof o.name === 'string' ? o.name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24) : d.name;
  return {
    build: pick(AVATAR_OPTIONS.build, o.build, d.build),
    head: pick(AVATAR_OPTIONS.head, o.head, d.head),
    coat: pick(AVATAR_OPTIONS.coat, o.coat, d.coat),
    finish: pick(AVATAR_OPTIONS.finish, o.finish, d.finish),
    accent: pick(AVATAR_OPTIONS.accent, o.accent, d.accent),
    sigil: pick(AVATAR_OPTIONS.sigil, o.sigil, d.sigil),
    cape: typeof o.cape === 'boolean' ? o.cape : d.cape,
    height: h,
    name: name || d.name,
  };
}
