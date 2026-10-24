import { createContext } from 'react';
import type { SigilName } from '../components/glyphs';

/** The sigil of the module whose screen is rendered (screen headers show it). */
export const ModuleSigil = createContext<SigilName | null>(null);
