import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { sanitizeTheme, type ThemeFile, type ThemeOverrides } from '@shared/theme';
import type { EventBus } from './events';

/** Theme lab storage: `theme.json` in the data folder holds overrides of tokens.css. */
export class ThemeStore {
  constructor(
    private readonly file: string,
    private readonly events: EventBus,
  ) {}

  get(): ThemeOverrides {
    if (!existsSync(this.file)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<ThemeFile>;
      return sanitizeTheme(parsed.tokens);
    } catch {
      return {};
    }
  }

  save(tokens: unknown): ThemeOverrides {
    const clean = sanitizeTheme(tokens);
    const file: ThemeFile = { version: 1, tokens: clean };
    writeFileSync(this.file, JSON.stringify(file, null, 2), 'utf8');
    this.events.emit({ type: 'theme:changed' });
    return clean;
  }

  reset(): ThemeOverrides {
    rmSync(this.file, { force: true });
    this.events.emit({ type: 'theme:changed' });
    return {};
  }
}
