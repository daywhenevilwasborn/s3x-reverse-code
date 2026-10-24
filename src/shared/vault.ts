/**
 * Markdown vault (an Obsidian-style folder of notes) — pure parsing and graph building, no fs.
 *
 * Expect a sparse, messy vault: few frontmatter blocks, links by file name, many unresolved
 * links. Unresolved links become ghost nodes (the doorway unfinished), never errors.
 */
export interface VaultLink {
  /** what stands before `|` and `#`: the note name as written */
  target: string;
  heading: string | null;
  alias: string | null;
}

export interface ParsedNote {
  /** path relative to the vault root, forward slashes: `Projects/imauto.md` */
  path: string;
  /** file name without extension */
  name: string;
  folder: string;
  title: string;
  frontmatter: Record<string, string | string[]>;
  /** frontmatter tags plus #tags of the body (lowercase, no #) */
  tags: string[];
  links: VaultLink[];
  /** `lead:123`, `project:4` from the `desk:` frontmatter key */
  desk: string[];
  excerpt: string;
}

const FENCE = /^(```|~~~)/;

/** Splits `---` frontmatter from the body. Understands scalars, inline lists and `- item` lists. */
export function parseFrontmatter(source: string): { data: Record<string, string | string[]>; body: string } {
  const text = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) return { data: {}, body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0) return { data: {}, body: text };
  const block = text.slice(4, end);
  const after = text.indexOf('\n', end + 4);
  const body = after < 0 ? '' : text.slice(after + 1);
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  const unquote = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, '$2');
  for (const line of block.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const current = data[listKey];
      data[listKey] = [...(Array.isArray(current) ? current : []), unquote(item[1]!)];
      continue;
    }
    const kv = /^([A-Za-z0-9_\-. ]+?):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.trim().toLowerCase();
    const value = kv[2]!.trim();
    if (value === '') {
      listKey = key;
      data[key] = [];
    } else if (value.startsWith('[') && value.endsWith(']')) {
      listKey = null;
      data[key] = value
        .slice(1, -1)
        .split(',')
        .map(unquote)
        .filter(Boolean);
    } else {
      listKey = null;
      data[key] = unquote(value);
    }
  }
  return { data, body };
}

const asList = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : v.split(/[,\s]+/)).map((s) => s.trim()).filter(Boolean);

/** Body text without code fences and inline code (links and tags inside code do not count). */
function stripCode(body: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const line of body.split('\n')) {
    if (FENCE.test(line.trim())) {
      fenced = !fenced;
      out.push('');
      continue;
    }
    out.push(fenced ? '' : line.replace(/`[^`\n]*`/g, ''));
  }
  return out.join('\n');
}

const WIKILINK = /!?\[\[([^\[\]|#\n]+?)(?:#([^\[\]|\n]*))?(?:\|([^\[\]\n]*))?\]\]/g;
const TAG = /(?:^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu;

export function parseNote(path: string, source: string): ParsedNote {
  const clean = path.replace(/\\/g, '/');
  const slash = clean.lastIndexOf('/');
  const file = slash >= 0 ? clean.slice(slash + 1) : clean;
  const name = file.replace(/\.md$/i, '');
  const folder = slash >= 0 ? clean.slice(0, slash) : '';
  const { data, body } = parseFrontmatter(source);
  const code = stripCode(body);

  const links: VaultLink[] = [];
  for (const m of code.matchAll(WIKILINK)) {
    const target = m[1]!.trim();
    if (target) links.push({ target, heading: m[2]?.trim() || null, alias: m[3]?.trim() || null });
  }

  const tags = new Set<string>(asList(data['tags'] ?? data['tag']).map((t) => t.replace(/^#/, '').toLowerCase()));
  for (const line of code.split('\n')) {
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue; // a heading, not a tag
    for (const m of line.matchAll(TAG)) tags.add(m[1]!.toLowerCase());
  }

  const h1 = /^#\s+(.+)$/m.exec(code)?.[1]?.trim();
  const title = (typeof data['title'] === 'string' && data['title']) || h1 || name;
  const excerpt = code
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/!?\[\[([^\]|#]+)[^\]]*\]\]/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
  const desk = asList(data['desk']).filter((d) => /^(lead|project|task|client):\d+$/.test(d));
  return { path: clean, name, folder, title, frontmatter: data, tags: [...tags].sort(), links, desk, excerpt };
}

/* ------------------------------------------------------------------ graph */

export interface VaultNode {
  id: string;
  type: 'note' | 'ghost';
  /** display name: the note title or the unresolved link text */
  label: string;
  folder: string;
  tags: string[];
  /** in + out links (distinct neighbours) */
  degree: number;
  desk: string[];
}

export interface VaultGraph {
  nodes: VaultNode[];
  /** undirected, de-duplicated */
  edges: { a: string; b: string }[];
  /** note id → ids that link to it */
  backlinks: Record<string, string[]>;
  /** note id → ids it links to */
  outlinks: Record<string, string[]>;
  unresolved: number;
  resolved: number;
}

const key = (s: string): string => s.trim().toLowerCase();

/** Resolves `[[name]]` or `[[folder/name]]` by file name; the same folder wins ties, then the shortest path. */
export function resolveLink(target: string, from: ParsedNote, byName: ReadonlyMap<string, ParsedNote[]>, byPath: ReadonlyMap<string, ParsedNote>): ParsedNote | null {
  const t = target.replace(/\.md$/i, '').replace(/\\/g, '/');
  const exact = byPath.get(key(t));
  if (exact) return exact;
  const base = t.includes('/') ? t.slice(t.lastIndexOf('/') + 1) : t;
  const candidates = byName.get(key(base)) ?? [];
  if (candidates.length === 0) return null;
  if (t.includes('/')) {
    const suffix = `/${key(t)}`;
    const hit = candidates.find((c) => `/${key(c.path.replace(/\.md$/i, ''))}`.endsWith(suffix));
    if (hit) return hit;
  }
  return [...candidates].sort((a, b) => Number(b.folder === from.folder) - Number(a.folder === from.folder) || a.path.length - b.path.length || a.path.localeCompare(b.path))[0] ?? null;
}

export function buildVaultGraph(notes: readonly ParsedNote[]): VaultGraph {
  const byName = new Map<string, ParsedNote[]>();
  const byPath = new Map<string, ParsedNote>();
  for (const n of notes) {
    byName.set(key(n.name), [...(byName.get(key(n.name)) ?? []), n]);
    byPath.set(key(n.path.replace(/\.md$/i, '')), n);
  }
  const nodes = new Map<string, VaultNode>();
  for (const n of notes) nodes.set(n.path, { id: n.path, type: 'note', label: n.title, folder: n.folder, tags: n.tags, degree: 0, desk: n.desk });
  const edgeKeys = new Set<string>();
  const edges: VaultGraph['edges'] = [];
  const backlinks: Record<string, string[]> = {};
  const outlinks: Record<string, string[]> = {};
  let resolved = 0;
  let unresolved = 0;
  const add = (from: string, to: string) => {
    if (from === to) return;
    (outlinks[from] ??= []);
    if (!outlinks[from]!.includes(to)) outlinks[from]!.push(to);
    (backlinks[to] ??= []);
    if (!backlinks[to]!.includes(from)) backlinks[to]!.push(from);
    const k = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edges.push({ a: from, b: to });
  };
  for (const n of notes) {
    for (const link of n.links) {
      const hit = resolveLink(link.target, n, byName, byPath);
      if (hit) {
        resolved += 1;
        add(n.path, hit.path);
      } else {
        unresolved += 1;
        const id = `ghost:${key(link.target)}`;
        if (!nodes.has(id)) nodes.set(id, { id, type: 'ghost', label: link.target, folder: '', tags: [], degree: 0, desk: [] });
        add(n.path, id);
      }
    }
  }
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
    degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
  }
  for (const node of nodes.values()) node.degree = degree.get(node.id) ?? 0;
  return { nodes: [...nodes.values()], edges, backlinks, outlinks, resolved, unresolved };
}

/** Notes within `depth` links (1–3) of `center`, ignoring link direction, with the edges among them. */
export function localGraph(graph: VaultGraph, center: string, depth: number): { nodes: VaultNode[]; edges: VaultGraph['edges']; levels: Record<string, number> } {
  const d = Math.max(1, Math.min(3, Math.trunc(depth)));
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    adj.set(e.a, [...(adj.get(e.a) ?? []), e.b]);
    adj.set(e.b, [...(adj.get(e.b) ?? []), e.a]);
  }
  const levels: Record<string, number> = { [center]: 0 };
  let frontier = [center];
  for (let level = 1; level <= d; level += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const nb of adj.get(id) ?? []) {
        if (nb in levels) continue;
        levels[nb] = level;
        next.push(nb);
      }
    }
    frontier = next;
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes = Object.keys(levels).map((id) => byId.get(id)).filter((n): n is VaultNode => !!n);
  const ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b)), levels };
}

export interface Constellation {
  nodes: { id: string; label: string; count: number; ghosts: number }[];
  edges: { a: string; b: string; weight: number }[];
}

/** The whole vault as a constellation: one star per folder, sized by notes, threads weighted by links. */
export function constellation(graph: VaultGraph): Constellation {
  const folderOf = (n: VaultNode): string => (n.type === 'ghost' ? '·' : n.folder || '/');
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const stars = new Map<string, { count: number; ghosts: number }>();
  for (const n of graph.nodes) {
    const f = folderOf(n);
    const s = stars.get(f) ?? { count: 0, ghosts: 0 };
    if (n.type === 'ghost') s.ghosts += 1;
    else s.count += 1;
    stars.set(f, s);
  }
  const weights = new Map<string, number>();
  for (const e of graph.edges) {
    const a = folderOf(byId.get(e.a)!);
    const b = folderOf(byId.get(e.b)!);
    if (a === b) continue;
    const k = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    weights.set(k, (weights.get(k) ?? 0) + 1);
  }
  return {
    nodes: [...stars].map(([id, s]) => ({ id, label: id, ...s })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)),
    edges: [...weights].map(([k, weight]) => ({ a: k.split('\u0000')[0]!, b: k.split('\u0000')[1]!, weight })),
  };
}

/** Which notes match a query: title, file name, tags (a `#word` matches a tag) or the excerpt. */
export function searchVault(notes: readonly ParsedNote[], query: string): Set<string> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  if (words.length === 0) return out;
  for (const n of notes) {
    const hay = `${n.title} ${n.name} ${n.tags.join(' ')} ${n.excerpt}`.toLowerCase();
    if (words.every((w) => (w.startsWith('#') ? n.tags.some((t) => t.startsWith(w.slice(1))) : hay.includes(w)))) out.add(n.path);
  }
  return out;
}

export type ColorMode = 'folder' | 'tag' | 'type';

/** Group a node belongs to for colouring. */
export function colorGroup(node: VaultNode, mode: ColorMode): string {
  if (node.type === 'ghost') return 'ghost';
  if (mode === 'type') return node.desk.length > 0 ? 'desk' : 'note';
  if (mode === 'tag') return node.tags[0] ?? 'untagged';
  return node.folder.split('/')[0] || '/';
}
