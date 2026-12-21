// Every Russian text the interface can show, read out of the code (not guessed by a regex): string literals, template
// literals as «text {0} text», JSX text, sums of literals.
//
//   npm run i18n            interface texts that pl-dict.json or en-dict.json does not have yet (the coverage test
//                           src/renderer/i18n/coverage.test.ts fails on the same list)
//   npm run i18n -- --main  the same for texts written in the main process: statuses and logs that reach a screen
//                           matter, prompts to the agents do not, so this list is only advice
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RU = /[а-яё]/i;
/** the only screens that write their texts through innerHTML */
const HTML_FILES = /[\\/]Lenses[\\/]/;

/** What a person sees: the screens, the shared texts. Not here: dev pages, shaders, words the voice listens for. */
const NOT_SHOWN = /renderer\/dev\/|Title\/(stage|earth|liquid|shards|blackhole|logo)\.ts|i18n\/translator|lib\/(intents|converse|voice|session-voice|wake|live-controls|live-plate|live-glass)\.ts|shared\/(site-mail|web-versions)/;
export const isInterface = (file) => (file.startsWith('src/renderer/') || file.endsWith('.tsx') || file.startsWith('src/shared/')) && !NOT_SHOWN.test(file);

function files(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

/** «a ${x} b» → «a {0} b»; null when the node is not a fixed text. */
function textOf(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return { parts: [node.value] };
  if (node.type === 'TemplateLiteral') {
    const parts = [];
    node.quasis.forEach((q, i) => {
      parts.push(q.value.cooked ?? q.value.raw);
      if (i < node.expressions.length) parts.push(null);
    });
    return { parts };
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const a = textOf(node.left);
    const b = textOf(node.right);
    if (a && b) return { parts: [...a.parts, ...b.parts] };
  }
  return null;
}

function render(parts) {
  let n = 0;
  return parts.map((p) => (p === null ? `{${n++}}` : p)).join('');
}

/** «{3} a {5}» → «{0} a {1}» */
function renumber(text) {
  let n = 0;
  return text.replace(/\{\d+\}/g, () => `{${n++}}`);
}

/** All Russian texts of one file. */
export function textsOf(path, source = readFileSync(path, 'utf8')) {
  const found = [];
  const add = (text, node) => {
    // a string given to innerHTML becomes several text nodes on the screen: each piece is a text of its own
    const pieces = HTML_FILES.test(path) && /<\/?[a-z][^>]*>/i.test(text) ? text.split(/<[^<>]+>/).map(renumber) : [text];
    for (const piece of pieces) {
      const t = piece.trim();
      if (t && RU.test(t.replace(/\{\d+\}/g, ''))) found.push({ text: t, line: source.slice(0, node.start).split('\n').length });
    }
  };
  const { program } = parseSync(path, source);
  const walk = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, parent));
    if (typeof node.type !== 'string') return;
    if (node.type === 'JSXText') {
      // the way React reads it: lines trimmed and joined by one space
      add(node.value.split('\n').map((l, i) => (i ? l.trimStart() : l)).map((l, i, all) => (i < all.length - 1 ? l.trimEnd() : l)).filter(Boolean).join(' '), node);
      return;
    }
    const t = textOf(node);
    if (t) {
      const key = parent?.type === 'Property' && parent.key === node && !parent.computed;
      if (!key) add(render(t.parts), node);
      // the values inside may hold texts of their own: `${ok ? 'да' : 'нет'}`
      const inner = (n) => {
        if (n.type === 'TemplateLiteral') n.expressions.forEach((e) => walk(e, n));
        else if (n.type === 'BinaryExpression') {
          inner(n.left);
          inner(n.right);
        }
      };
      inner(node);
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      walk(node[k], node);
    }
  };
  walk(program, null);
  return found;
}

export function scan(filter = () => true) {
  const out = [];
  for (const p of files(join(ROOT, 'src'))) {
    const file = relative(ROOT, p).replace(/\\/g, '/');
    if (!filter(file)) continue;
    for (const t of textsOf(p)) out.push({ file, ...t });
  }
  return out;
}

/** Texts missing from a dictionary, each once. One letter is a key of the Russian keyboard («ы» for Ctrl+S), not a text. */
export function missing(dictionaries, filter = isInterface) {
  const seen = new Map();
  for (const t of scan(filter)) if (t.text.length > 1 && !seen.has(t.text) && !dictionaries.every((d) => t.text in d)) seen.set(t.text, t);
  return [...seen.values()];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dict = (name) => JSON.parse(readFileSync(join(ROOT, 'src/renderer/i18n', name), 'utf8'));
  const list = missing([dict('pl-dict.json'), dict('en-dict.json')], process.argv.includes('--main') ? (f) => !isInterface(f) && !f.startsWith('src/renderer/') : isInterface);
  for (const t of list) console.log(`${t.file}:${t.line}  ${JSON.stringify(t.text)}`);
  console.log(`${list.length} without a translation`);
}
