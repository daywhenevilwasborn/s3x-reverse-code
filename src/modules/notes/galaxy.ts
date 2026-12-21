import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseFrontmatter, type ParsedNote } from '@shared/vault';

/**
 * The memory as a galaxy (from the «Second Brain» reference): every note a star, every link a thread, the themes
 * clusters around the Eye. Two sources: the shared memory of the Eye and Llivel (a folder of .md notes that link each
 * other with [[name]] and (file.md)), read only; and the open zones of the Obsidian vault, as the vault already allows.
 */
export interface GalaxyNote {
  /** `m:<file>` for the memory, `v:<path>` for the vault */
  id: string;
  source: 'memory' | 'vault';
  path: string;
  title: string;
  description: string;
  cluster: string;
  links: string[];
  mtimeMs: number;
}
export interface GalaxyCluster {
  id: string;
  title: string;
  count: number;
}
export interface MemoryGalaxy {
  notes: GalaxyNote[];
  clusters: GalaxyCluster[];
  links: number;
  memoryPath: string;
}

/** where the shared memory lives on this computer (the Eye's folder is a link to the same place) */
export const MEMORY_DIRS = ['D:/.claude/projects/C--Users-me/memory', 'D:/claude-eye/projects/C--Users-me/memory', `${process.env.USERPROFILE ?? 'C:/Users/me'}/.claude/projects/C--Users-me/memory`];

/** REVERSE_MEMORY points at another folder: the demo preview gets a made-up memory, never the real one */
export function memoryDir(): string {
  const own = process.env['REVERSE_MEMORY'];
  if (own) return own;
  return MEMORY_DIRS.find((d) => existsSync(d) && statSync(d).isDirectory()) ?? '';
}

/** notes that are not on a theme shelf fall into one by the kind in their file name */
const KIND: [RegExp, string, string][] = [
  [/^feedback_/, 'rules', 'Правила'],
  [/^(reference|setup)_/, 'refs', 'Справка'],
  [/^user_/, 'people', 'Люди'],
  [/^(model|lore)_/, 'brand', 'Бренд S.3.X.'],
  [/^project_/, 'projects', 'Проекты'],
];

const norm = (s: string): string => s.toLowerCase().replace(/\.md$/, '').replace(/[_\s]+/g, '-');
const MD_LINK = /\[([^\]]+)\]\(([^)\s]+\.md)\)/g;
const WIKI = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;

/** Builds the galaxy from raw memory files ({file, text, mtimeMs}) and the parsed open vault notes. Pure. */
export function buildGalaxy(memory: { file: string; text: string; mtimeMs: number }[], vault: (ParsedNote & { mtimeMs: number })[]): Omit<MemoryGalaxy, 'memoryPath'> {
  const index = memory.find((m) => m.file === 'MEMORY.md');
  const titles = new Map<string, string>();
  // the index and the shelves name the notes better than their file names
  for (const m of memory) for (const [, t, f] of m.text.matchAll(MD_LINK)) if (!titles.has(norm(f!))) titles.set(norm(f!), t!.replace(/\*+/g, '').trim());
  // a shelf is named by the index's «shelves» list, which comes after the reminders that also point at it
  for (const [, t, f] of index?.text.matchAll(MD_LINK) ?? []) if (f!.startsWith('hub_')) titles.set(norm(f!), t!.replace(/\*+/g, '').trim());
  // the theme shelves (hub_*.md) are the clusters; their titles come from the index
  const hubs = memory.filter((m) => /^hub_.*\.md$/.test(m.file));
  const clusterOf = new Map<string, string>();
  const clusters = new Map<string, GalaxyCluster>();
  for (const h of hubs) {
    const id = norm(h.file).replace(/^hub-/, '');
    clusters.set(id, { id, title: titles.get(norm(h.file)) ?? id, count: 0 });
    clusterOf.set(norm(h.file), id);
    for (const [, , f] of h.text.matchAll(MD_LINK)) if (!clusterOf.has(norm(f!))) clusterOf.set(norm(f!), id);
    for (const [, w] of h.text.matchAll(WIKI)) if (!clusterOf.has(norm(w!))) clusterOf.set(norm(w!), id);
  }
  const notes: GalaxyNote[] = [];
  const byKey = new Map<string, string>();
  for (const m of memory) {
    if (m === index) continue;
    const { data, body } = parseFrontmatter(m.text);
    const key = norm(m.file);
    const name = typeof data['name'] === 'string' ? norm(data['name']) : key;
    let cluster = clusterOf.get(key) ?? clusterOf.get(name);
    if (!cluster) {
      const k = KIND.find(([re]) => re.test(m.file));
      cluster = k ? k[1] : 'projects';
      if (!clusters.has(cluster)) clusters.set(cluster, { id: cluster, title: k ? k[2] : 'Проекты', count: 0 });
    }
    const heading = /^#+\s+(.+)$/m.exec(body)?.[1];
    const id = `m:${m.file}`;
    byKey.set(key, id);
    byKey.set(name, id);
    notes.push({
      id,
      source: 'memory',
      path: m.file,
      title: titles.get(key) ?? heading?.trim() ?? m.file.replace(/\.md$/, '').replace(/_/g, ' '),
      description: typeof data['description'] === 'string' ? data['description'] : '',
      cluster,
      links: [...new Set([...[...body.matchAll(WIKI)].map((x) => norm(x[1]!)), ...[...body.matchAll(MD_LINK)].map((x) => norm(x[2]!))])],
      mtimeMs: m.mtimeMs,
    });
  }
  for (const v of vault) {
    const top = v.folder.split('/').filter(Boolean).slice(0, 2).join(' / ') || 'Obsidian';
    const cid = `vault:${top}`;
    if (!clusters.has(cid)) clusters.set(cid, { id: cid, title: `Obsidian · ${top}`, count: 0 });
    const id = `v:${v.path}`;
    byKey.set(norm(v.name), id);
    notes.push({ id, source: 'vault', path: v.path, title: v.title, description: v.excerpt.slice(0, 160), cluster: cid, links: v.links.map((l) => norm(l.target)), mtimeMs: v.mtimeMs });
  }
  // links become ids; a link to a note that does not exist is dropped (the doorway unfinished)
  let links = 0;
  for (const n of notes) {
    n.links = [...new Set(n.links.map((k) => byKey.get(k)).filter((x): x is string => !!x && x !== n.id))];
    links += n.links.length;
  }
  for (const n of notes) clusters.get(n.cluster)!.count += 1;
  // a theme of one or two notes is not a cluster: they join the reference shelf
  for (const c of Array.from(clusters.values())) { // a copy: the loop may add the refs cluster
    if (c.count >= 3 || c.id === 'refs') continue;
    if (!clusters.has('refs')) clusters.set('refs', { id: 'refs', title: 'Справка', count: 0 });
    for (const n of notes) if (n.cluster === c.id) n.cluster = 'refs';
    clusters.get('refs')!.count += c.count;
    c.count = 0;
  }
  // and a reference shelf that is still that small joins the projects
  const refs = clusters.get('refs');
  if (refs && refs.count > 0 && refs.count < 3) {
    if (!clusters.has('projects')) clusters.set('projects', { id: 'projects', title: 'Проекты', count: 0 });
    for (const n of notes) if (n.cluster === 'refs') n.cluster = 'projects';
    clusters.get('projects')!.count += refs.count;
    refs.count = 0;
  }
  return { notes, clusters: [...clusters.values()].filter((c) => c.count > 0).sort((a, b) => b.count - a.count), links };
}

/** Reads the memory folder: .md files at its top level only. */
export function readMemory(dir: string): { file: string; text: string; mtimeMs: number }[] {
  if (!dir) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.md$/i.test(e.name))
    .slice(0, 2000)
    .map((e) => {
      const full = join(dir, e.name);
      const st = statSync(full);
      return { file: e.name, text: st.size > 400_000 ? '' : readFileSync(full, 'utf8'), mtimeMs: st.mtimeMs };
    });
}

/** One memory note's text: a bare .md file name inside the memory folder, nothing else. */
export function readMemoryNote(dir: string, file: string): { path: string; content: string; mtimeMs: number } {
  if (!dir || basename(file) !== file || !/^[\w.-]+\.md$/i.test(file)) throw new Error('not a memory note');
  const full = join(dir, file);
  return { path: file, content: readFileSync(full, 'utf8'), mtimeMs: statSync(full).mtimeMs };
}
