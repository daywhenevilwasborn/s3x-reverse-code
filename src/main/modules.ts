import { MODULES } from '@modules/index';
import type { MainModule } from './module-types';

const found = import.meta.glob<MainModule>('../modules/*/main.ts', { eager: true, import: 'default' });

/** Main-process halves of the registered modules, in registry order. */
export function loadMainModules(ids: readonly string[] = MODULES): MainModule[] {
  return ids.map((id) => {
    const module = found[`../modules/${id}/main.ts`];
    if (!module) throw new Error(`module "${id}" is registered in src/modules/index.ts but src/modules/${id}/main.ts is missing`);
    if (module.id !== id) throw new Error(`src/modules/${id}/main.ts declares id "${module.id}"`);
    return module;
  });
}
