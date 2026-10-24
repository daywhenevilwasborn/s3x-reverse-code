import { describe, expect, it } from 'vitest';
import { buildVaultGraph, colorGroup, constellation, localGraph, parseFrontmatter, parseNote, searchVault } from './vault';

describe('frontmatter', () => {
  it('reads scalars, inline lists and block lists; a note without it is all body', () => {
    const { data, body } = parseFrontmatter('---\ntitle: "Imauto"\ntags: [brand, work]\naliases:\n  - ia\n  - auto\ndesk: lead:123\n---\n# Heading\ntext');
    expect(data).toEqual({ title: 'Imauto', tags: ['brand', 'work'], aliases: ['ia', 'auto'], desk: 'lead:123' });
    expect(body).toBe('# Heading\ntext');
    expect(parseFrontmatter('just text').data).toEqual({});
    expect(parseFrontmatter('---\nnever closed\ntext').body).toContain('never closed');
  });
});

describe('note parser', () => {
  const note = parseNote(
    'Projects\\imauto.md',
    [
      '---',
      'tags: [work]',
      'desk: lead:12, project:3',
      '---',
      '# Imauto · stage 1',
      'See [[Brand voice]], [[Brand voice|the voice]], [[Clients/Acme#Contacts|Acme]] and ![[logo.png]].',
      'Tags: #design #Stage-1 and not a heading',
      '## Not a tag',
      '```',
      '[[inside code]] #nottag',
      '```',
      'inline `[[code link]]` too',
    ].join('\n'),
  );
  it('takes name, folder and title from the path and the first heading', () => {
    expect(note).toMatchObject({ path: 'Projects/imauto.md', name: 'imauto', folder: 'Projects', title: 'Imauto · stage 1' });
  });
  it('finds wikilinks with aliases and headings, ignoring code', () => {
    expect(note.links).toEqual([
      { target: 'Brand voice', heading: null, alias: null },
      { target: 'Brand voice', heading: null, alias: 'the voice' },
      { target: 'Clients/Acme', heading: 'Contacts', alias: 'Acme' },
      { target: 'logo.png', heading: null, alias: null },
    ]);
  });
  it('collects tags from frontmatter and body (not headings, not code) and desk links', () => {
    expect(note.tags).toEqual(['design', 'stage-1', 'work']);
    expect(note.desk).toEqual(['lead:12', 'project:3']);
  });
});

const n = (path: string, body = '') => parseNote(path, body);

describe('graph', () => {
  const notes = [
    n('Home.md', 'See [[Brand]] and [[Missing idea]] and [[Missing Idea]].'),
    n('Notes/Brand.md', 'Back to [[Home]] and [[Projects/Imauto]]'),
    n('Projects/Imauto.md', '[[Brand]]'),
    n('Archive/Brand.md', 'an older note with the same name'),
    n('Archive/Old.md', 'see [[Brand]]'),
  ];
  const g = buildVaultGraph(notes);
  const node = (id: string) => g.nodes.find((x) => x.id === id)!;

  it('resolves by file name; unresolved links become one ghost node per name (case-insensitive)', () => {
    expect(g.resolved).toBe(5);
    expect(g.unresolved).toBe(2);
    expect(g.nodes.filter((x) => x.type === 'ghost')).toHaveLength(1);
    expect(node('ghost:missing idea').label).toBe('Missing idea');
  });

  it('prefers the same folder, then the shortest path, when names collide', () => {
    expect(g.outlinks['Archive/Old.md']).toEqual(['Archive/Brand.md']); // same folder wins
    expect(g.outlinks['Projects/Imauto.md']).toEqual(['Notes/Brand.md']); // else the shortest path
    expect(g.outlinks['Home.md']).toContain('Notes/Brand.md');
  });

  it('has backlinks, degree and no duplicate or self edges', () => {
    expect(g.backlinks['Home.md']).toEqual(['Notes/Brand.md']);
    expect(node('Home.md').degree).toBe(2);
    const keys = g.edges.map((e) => [e.a, e.b].sort().join('|'));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('local graph by depth 1–3 around a note, clamped', () => {
    const one = localGraph(g, 'Notes/Brand.md', 1);
    expect(one.nodes.map((x) => x.id).sort()).toEqual(['Home.md', 'Notes/Brand.md', 'Projects/Imauto.md']);
    const two = localGraph(g, 'Notes/Brand.md', 2);
    expect(two.levels['ghost:missing idea']).toBe(2);
    expect(localGraph(g, 'Notes/Brand.md', 9).nodes.length).toBe(two.nodes.length);
    expect(localGraph(g, 'Notes/Brand.md', 0).nodes.length).toBe(one.nodes.length);
  });

  it('global view aggregates by folder; search finds titles, tags and #tag', () => {
    const c = constellation(g);
    expect(c.nodes.map((x) => x.id)).toContain('Projects');
    expect(c.edges.every((e) => e.a !== e.b)).toBe(true);
    const tagged = [n('A.md', '#alpha text about cats'), n('B.md', 'dogs')];
    expect([...searchVault(tagged, '#alp')]).toEqual(['A.md']);
    expect([...searchVault(tagged, 'cats text')]).toEqual(['A.md']);
    expect(searchVault(tagged, '').size).toBe(0);
  });

  it('colour groups by folder, first tag, or desk link', () => {
    expect(colorGroup(node('Notes/Brand.md'), 'folder')).toBe('Notes');
    expect(colorGroup(node('ghost:missing idea'), 'folder')).toBe('ghost');
    expect(colorGroup(buildVaultGraph([n('x.md', '#t')]).nodes[0]!, 'tag')).toBe('t');
    expect(colorGroup(buildVaultGraph([parseNote('d.md', '---\ndesk: lead:1\n---\n')]).nodes[0]!, 'type')).toBe('desk');
  });
});

describe('a sparse, messy vault', () => {
  it('does not fall over on empty files, odd names and cyclic links', () => {
    const notes = [n('empty.md', ''), n('dir/Ünï cödé.md', '[[empty]] [[dir/Ünï cödé]]'), n('a.md', '[[b]]'), n('b.md', '[[a]]')];
    const g = buildVaultGraph(notes);
    expect(g.nodes).toHaveLength(4);
    expect(g.edges).toHaveLength(2);
  });
});
