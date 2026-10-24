import { MODULES } from '@modules/index';
import type { UiModule } from './module-types';

const found = import.meta.glob<UiModule>('../modules/*/ui.tsx', { eager: true, import: 'default' });

/** Renderer halves of the registered modules, in registry (= navigation) order. */
export const uiModules: UiModule[] = MODULES.map((id) => {
  const module = found[`../modules/${id}/ui.tsx`];
  if (!module) throw new Error(`module "${id}" is registered in src/modules/index.ts but src/modules/${id}/ui.tsx is missing`);
  return module;
});

export const uiModule = (id: string): UiModule | undefined => uiModules.find((m) => m.id === id);
