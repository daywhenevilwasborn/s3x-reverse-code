import { describe, expect, it } from 'vitest';
import { buildGalaxy } from './galaxy';

const md = (file: string, text: string) => ({ file, text, mtimeMs: 1 });

describe('the memory as a galaxy', () => {
  it('puts notes on their theme shelf, names shelves from the index, turns links into threads and folds tiny themes', () => {
    const g = buildGalaxy(
      [
        md('MEMORY.md', '- [Открытые напоминания](hub_brand.md) — reminders\n## Полки\n- [REVERSE](hub_reverse.md) — всё\n- [Бренд S.3.X.](hub_brand.md) — лор\n- [Агенты к действию](project_agents.md)'),
        md('hub_reverse.md', '- [Офис](project_office.md)\n- [[project-agents]]'),
        md('hub_brand.md', '- [Лор](lore_world.md)\n- [Модели](model_a.md)'),
        md('model_a.md', 'models'),
        md('project_office.md', '---\nname: project-office\ndescription: офис агентов\n---\nСвязано: [[project-agents]], [[nowhere]]'),
        md('project_agents.md', '---\nname: project-agents\n---\n# Agents'),
        md('lore_world.md', 'world'),
        md('feedback_a.md', 'a'),
        md('user_lelouch.md', 'he'),
      ],
      [{ path: 'inspo/sites.md', name: 'sites', folder: 'inspo', title: 'Сайты', frontmatter: {}, tags: [], links: [{ target: 'project_office', heading: null, alias: null }], desk: [], excerpt: 'x', mtimeMs: 2 }],
    );
    const note = (id: string) => g.notes.find((n) => n.id === id)!;
    expect(note('m:project_office.md')).toMatchObject({ cluster: 'reverse', description: 'офис агентов', links: ['m:project_agents.md'] });
    expect(note('m:project_agents.md')).toMatchObject({ cluster: 'reverse', title: 'Агенты к действию' });
    expect(g.clusters.find((c) => c.id === 'brand')!.title).toBe('Бренд S.3.X.');
    // the vault note links into the memory; the dangling [[nowhere]] is dropped
    expect(note('v:inspo/sites.md').links).toEqual(['m:project_office.md']);
    // themes of one or two notes join the reference shelf
    expect(note('m:feedback_a.md').cluster).toBe('refs');
    expect(g.clusters.every((c) => c.count >= 1)).toBe(true);
    expect(g.notes.some((n) => n.path === 'MEMORY.md')).toBe(false);
  });
});
