// node scripts/make-sample-memory.mjs <dir>
// A made-up shared memory (an index, theme shelves and notes that link each other) for the demo preview and the
// screenshots: the preview must never read the real memory of the computer it runs on. In English, as the pictures are.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const SHELVES = [
  ['work', 'Workflow', 34, ['Check before sending', 'Launch checklist', 'Weekly report', 'Order of branches', 'What went wrong']],
  ['design', 'Design system', 38, ['Palette', 'Grid', 'Button states', 'Rhythm of motion', 'Typography']],
  ['sites', 'Example sites', 30, ['Ziarno coffee shop', 'Zakwas bakery', 'Yoga studio', 'Photographer portfolio', 'Ceramics shop']],
  ['code', 'Code and architecture', 42, ['Module boundaries', 'Migrations', 'Two database engines', 'A core in Rust', 'Queue of confirmations']],
  ['agents', 'Agents', 32, ['Exam', 'Ladder of trust', 'Lessons', 'Guard against injected commands', 'Request budget']],
  ['research', 'Research', 26, ['Shaders', 'Email deliverability', 'Accessibility', 'Page speed', 'Search in notes']],
  ['refs', 'Reference', 20, ['Keyboard shortcuts', 'Build commands', 'File formats', 'Time zones', 'Glossary']],
];

export function makeSampleMemory(dir, now = Date.now()) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  mkdirSync(dir, { recursive: true });
  const notes = SHELVES.flatMap(([id, , count, titles]) =>
    Array.from({ length: count }, (_, i) => ({ shelf: id, slug: `note_${id}_${i + 1}`, title: i < titles.length ? titles[i] : `${titles[i % titles.length]} · ${Math.floor(i / titles.length) + 1}` })),
  );
  for (const n of notes) {
    const near = notes.filter((x) => x.shelf === n.shelf && x !== n);
    const links = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => (rnd() < 0.7 ? pick(near) : pick(notes)).slug);
    const file = join(dir, `${n.slug}.md`);
    writeFileSync(file, `---\nname: ${n.slug}\ndescription: ${n.title}\n---\n\nA sample note: ${n.title}.\n\n${links.map((l) => `[[${l}]]`).join(' ')}\n`);
    const at = new Date(now - Math.floor(rnd() * 60) * DAY);
    utimesSync(file, at, at);
  }
  for (const [id] of SHELVES) writeFileSync(join(dir, `hub_${id}.md`), notes.filter((n) => n.shelf === id).map((n) => `- [${n.title}](${n.slug}.md)`).join('\n'));
  writeFileSync(join(dir, 'MEMORY.md'), SHELVES.map(([id, title]) => `- [${title}](hub_${id}.md)`).join('\n'));
  return notes.length;
}

if (process.argv[1]?.endsWith('make-sample-memory.mjs')) {
  if (!process.argv[2]) throw new Error('usage: node scripts/make-sample-memory.mjs <dir>');
  console.log(`> sample memory: ${makeSampleMemory(process.argv[2])} notes`);
}
