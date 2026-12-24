import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { MODULES } from './index';

// The rules in ARCHITECTURE.md, checked on every run: a module is a folder with a fixed shape, and other code reaches
// into it only through its public files.
const SRC = join(__dirname, '..');
const MODULES_DIR = __dirname;
const CODE = /\.(?:ts|tsx)$/;
const TEST = /\.test\.tsx?$/;
/** The files another module (or the app around the modules) may import from a module. */
const PUBLIC = new Set(['contract', 'api', 'ui-api']);

const rel = (path: string) => relative(SRC, path).split(sep).join('/');

function* codeFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* codeFiles(path);
    else if (CODE.test(name) && !name.endsWith('.d.ts')) yield path;
  }
}

/** Every module path a file imports or re-exports, static or dynamic, with comments taken out first. */
function specifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found: string[] = [];
  for (const m of code.matchAll(/\b(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/g)) found.push(m[1]!);
  for (const m of code.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(m[1]!);
  for (const m of code.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) found.push(m[1]!);
  return found;
}

/** `src/modules/<id>/<path>` for a specifier that points into the modules, else null. */
function target(from: string, spec: string): { module: string; file: string } | null {
  let path: string;
  if (spec.startsWith('@modules/')) path = `modules/${spec.slice('@modules/'.length)}`;
  else if (spec.startsWith('.')) path = posix.normalize(posix.join(posix.dirname(rel(from)), spec));
  else return null;
  const m = /^modules\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return null;
  return { module: m[1]!, file: m[2]!.replace(/\.tsx?$/, '') };
}

const moduleOf = (path: string): string | null => /^modules\/([^/]+)\//.exec(rel(path))?.[1] ?? null;
const isScreenSide = (path: string) => rel(path).startsWith('renderer/') || path.endsWith('.tsx');

describe('module boundaries', () => {
  const crossings: { from: string; module: string; file: string }[] = [];
  for (const path of codeFiles(SRC)) {
    if (TEST.test(path)) continue; // tests look inside whatever they test
    const own = moduleOf(path);
    for (const spec of specifiers(readFileSync(path, 'utf8'))) {
      const t = target(path, spec);
      if (t && t.module !== own) crossings.push({ from: rel(path), ...t });
    }
  }

  it('finds the crossings it checks (the scan itself works)', () => {
    expect(crossings.length).toBeGreaterThan(50);
  });

  it('reaches another module only through its contract, api or ui-api', () => {
    const bad = crossings.filter((c) => !PUBLIC.has(c.file)).map((c) => `${c.from} -> modules/${c.module}/${c.file}`);
    expect(bad).toEqual([]);
  });

  it('keeps main-process code out of screens and screens out of the main process', () => {
    const bad = crossings
      .filter((c) => (c.file === 'api' && isScreenSide(join(SRC, c.from))) || (c.file === 'ui-api' && !isScreenSide(join(SRC, c.from))))
      .map((c) => `${c.from} -> modules/${c.module}/${c.file}`);
    expect(bad).toEqual([]);
  });

  it('builds each public face only from its own module', () => {
    const bad: string[] = [];
    for (const id of MODULES) {
      for (const face of ['api.ts', 'ui-api.tsx']) {
        const path = join(MODULES_DIR, id, face);
        if (!existsSync(path)) continue;
        for (const spec of specifiers(readFileSync(path, 'utf8'))) {
          const t = target(path, spec);
          if (!t || t.module !== id) bad.push(`modules/${id}/${face} -> ${spec}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('import loops', () => {
  const ALIAS: Record<string, string> = { '@shared/': 'shared/', '@main/': 'main/', '@renderer/': 'renderer/', '@modules/': 'modules/' };
  /** `import type` and `import { type A }` leave no trace in the running code, so they make no loop. */
  const onlyTypes = (clause: string): boolean => /^\s*type\b/.test(clause) || (/^\s*\{[^}]*\}\s*$/.test(clause) && clause.replace(/[{}]/g, '').split(',').every((n) => !n.trim() || /^\s*type\s/.test(n)));

  const files = [...codeFiles(SRC)].filter((path) => !TEST.test(path)).map(rel);
  const known = new Set(files);
  const imports = new Map<string, string[]>();
  for (const file of files) {
    const code = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const to: string[] = [];
    for (const m of code.matchAll(/^\s*(?:import|export)\b([^;'"`]*?)\bfrom\s*['"]([^'"]+)['"]/gm)) {
      if (onlyTypes(m[1]!)) continue;
      const spec = m[2]!;
      const alias = Object.keys(ALIAS).find((a) => spec.startsWith(a));
      const base = alias ? ALIAS[alias]! + spec.slice(alias.length) : spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), spec)) : null;
      const hit = base && [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((p) => known.has(p));
      if (hit) to.push(hit);
    }
    imports.set(file, to);
  }

  it('reads the imports it checks (the scan itself works)', () => {
    expect([...imports.values()].flat().length).toBeGreaterThan(1500);
  });

  it('has none: no file needs, through any chain, a file that needs it', () => {
    const state = new Map<string, 'open' | 'done'>();
    const loops: string[] = [];
    const visit = (file: string, path: string[]): void => {
      if (state.get(file) === 'done') return;
      if (state.get(file) === 'open') return void loops.push([...path.slice(path.indexOf(file)), file].join(' -> '));
      state.set(file, 'open');
      for (const next of imports.get(file)!) visit(next, [...path, file]);
      state.set(file, 'done');
    };
    for (const file of files) visit(file, []);
    expect(loops).toEqual([]);
  });
});

describe('module shape', () => {
  const folders = readdirSync(MODULES_DIR).filter((name) => statSync(join(MODULES_DIR, name)).isDirectory());

  it('registers every module folder, and every registered module has a folder', () => {
    expect([...folders].sort()).toEqual([...MODULES].sort());
  });

  it.each([...MODULES])('%s has main.ts, contract.ts and ui.tsx, and main.ts declares the same id', (id) => {
    const dir = join(MODULES_DIR, id);
    for (const file of ['main.ts', 'contract.ts', 'ui.tsx']) expect(existsSync(join(dir, file)), `${id}/${file}`).toBe(true);
    const main = readFileSync(join(dir, 'main.ts'), 'utf8');
    expect(main).toMatch(/export default defineModule\(\{/);
    expect(main).toMatch(new RegExp(`\\bid: '${id}'`));
  });

  it.each([...MODULES])('%s numbers its migrations 001, 002, … without gaps', (id) => {
    const dir = join(MODULES_DIR, id, 'migrations');
    if (!existsSync(dir)) return;
    const names = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort();
    names.forEach((name, i) => expect(name, `${id}/migrations`).toMatch(new RegExp(`^${String(i + 1).padStart(3, '0')}_[a-z0-9_]+\\.sql$`)));
  });

  it('keeps the public faces where the registry and the scan expect them', () => {
    for (const id of MODULES) {
      const dir = join(MODULES_DIR, id);
      expect(existsSync(join(dir, 'api.tsx')), `${id}/api.tsx (main-process face must be .ts)`).toBe(false);
      expect(existsSync(join(dir, 'ui-api.ts')), `${id}/ui-api.ts (screen face must be .tsx)`).toBe(false);
      expect(dirname(join(dir, 'main.ts'))).toBe(dir);
    }
  });
});
