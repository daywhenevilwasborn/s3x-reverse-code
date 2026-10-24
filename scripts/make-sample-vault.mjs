// node scripts/make-sample-vault.mjs <dir>
// A deterministic, messy Markdown vault for trying the Memory graph: ~124 notes in a few folders,
// ~62 resolved [[links]], ~49 unresolved ones, almost no frontmatter, a few #tags.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/make-sample-vault.mjs <dir>');

let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (list) => list[Math.floor(rnd() * list.length)];

const folders = {
  '': ['Home', 'Inbox', 'Ideas', 'Todo', 'Scratch'],
  Brand: ['Voice', 'Models', 'Sigils', 'Drops', 'Packaging', 'Manifest', 'Palette', 'Typography', 'Photo notes', 'Lookbook'],
  Clients: ['Zakwas', 'Linia', 'Northside', 'Barber Klos', 'Ceramics Glina', 'Fotograf Nowak', 'Yoga Oddech'],
  Projects: ['imauto stage 1', 'imauto stage 2', 'northlot demo', 'reverse', 'portfolio', 'mirra kit', 'doba kit', 'site v3'],
  Research: ['Shaders', 'Three.js notes', 'Electron', 'SQLite FTS', 'Color theory', 'Chrome material', 'Water reflection', 'Fonts', 'CRT look', 'Glitch system'],
  Daily: Array.from({ length: 40 }, (_, i) => `2026-09-${String((i % 30) + 1).padStart(2, '0')}${i >= 30 ? ' b' : ''}`),
  Misc: Array.from({ length: 41 }, (_, i) => `Note ${i + 1}`),
};
const files = [];
for (const [folder, names] of Object.entries(folders)) for (const name of names) files.push({ folder, name });

const all = files.map((f) => f.name);
const words = ['signal', 'drop', 'thread', 'fragment', 'cold', 'chrome', 'layer', 'water', 'archive', 'quiet'];
const ghostNames = ['Missing idea', 'Press kit', 'Invoice template', 'Telegram plan', 'Discord rules', 'Print vendor', 'Moodboard', 'Shipping', 'Legal', 'Newsletter', 'Case study', 'Pricing v2', 'Kickoff', 'Retro', 'Backlog', 'Wishlist'];

let resolved = 0;
let unresolved = 0;
const bodies = new Map(files.map((f) => [f.name, `# ${f.name}\n\n${pick(words)} ${pick(words)} ${pick(words)}.\n`]));
// resolved links: spread, some hubs
const hubs = ['Home', 'Voice', 'imauto stage 1', 'reverse', 'Models'];
while (resolved < 62) {
  const from = pick(all);
  const to = rnd() < 0.45 ? pick(hubs) : pick(all);
  if (from === to) continue;
  const alias = rnd() < 0.25 ? `|${pick(words)}` : rnd() < 0.15 ? `#${pick(words)}` : '';
  bodies.set(from, `${bodies.get(from)}\nsee [[${to}${alias}]]`);
  resolved += 1;
}
while (unresolved < 49) {
  const from = pick(all);
  bodies.set(from, `${bodies.get(from)}\nneeds [[${rnd() < 0.7 ? pick(ghostNames) : `${pick(words)} ${Math.floor(rnd() * 90)}`}]]`);
  unresolved += 1;
}
// a few tags, two frontmatter blocks (one links a note to a desk entity)
for (const name of ['Voice', 'Models', 'reverse']) bodies.set(name, `${bodies.get(name)}\n#brand #${name === 'reverse' ? 'work' : 'voice'}`);
bodies.set('imauto stage 1', `---\ntags: [work, client]\ndesk: project:1\n---\n${bodies.get('imauto stage 1')}`);
bodies.set('Zakwas', `---\ndesk: lead:9\n---\n${bodies.get('Zakwas')}`);

for (const f of files) {
  const path = join(dir, f.folder, `${f.name}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${bodies.get(f.name)}\n`);
}
mkdirSync(join(dir, '.obsidian'), { recursive: true });
writeFileSync(join(dir, '.obsidian', 'app.json'), '{}');
console.log(`> sample vault: ${files.length} notes, ${resolved} resolved links, ${unresolved} unresolved`);
