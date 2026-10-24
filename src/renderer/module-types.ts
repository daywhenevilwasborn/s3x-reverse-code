import type { ComponentType } from 'react';
import type { SigilName } from './components/glyphs';
import type { NavParams } from './store/nav';

export interface ScreenProps {
  params: NavParams;
}

export interface PaletteCommand {
  id: string;
  title: string;
  /** extra words matched by the palette filter */
  keywords?: string;
  run: () => void;
}

/** Renderer half of a module (`src/modules/<id>/ui.tsx`, default export). */
export interface UiModule {
  id: string;
  title: string;
  /** ♠ spade · ⚜ fleur · ⟡ diamond · ○ ring — the sigil also picks the module's accent tint */
  sigil: SigilName;
  Screen: ComponentType<ScreenProps>;
  /** Commands contributed to the Ctrl+K palette (navigation commands are added automatically). */
  commands?: () => PaletteCommand[];
}

export function defineUi(module: UiModule): UiModule {
  return module;
}
