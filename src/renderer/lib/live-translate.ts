import type { UiLanguage } from '@shared/domain';
import { loadUiLanguage, tr } from '../i18n/language';

/**
 * The Polish and the English interface, laid over the Russian one at runtime. Most screens write their Russian text
 * straight in the code, so instead of rewriting every screen this layer swaps text nodes and a few attributes
 * (placeholder, title, aria-label) for their translation (i18n/translator.ts). What the person types (inputs, text
 * areas, editable notes) and data from the base (names of leads, results of agents) are left as they are. Switching
 * back restores every original. Text drawn on a canvas is out of its reach: that code calls tr() itself.
 */

const ATTRS = ['placeholder', 'title', 'aria-label'] as const;
const SKIP = 'textarea, input, [contenteditable="true"], script, style, code, pre, [data-no-translate]';

/** original Russian of every node we changed, and what we wrote, so React updates and switching back both work */
const original = new WeakMap<Node, string>();
const written = new WeakMap<Node, string>();
const originalAttr = new WeakMap<Element, Map<string, string>>();

let observer: MutationObserver | null = null;

function skip(node: Node): boolean {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !el || !!el.closest(SKIP);
}

function doText(node: Text): void {
  if (skip(node)) return;
  const now = node.data;
  // React changed the text since our swap: the new value is the new original
  if (written.get(node) !== now) original.set(node, now);
  const src = original.get(node) ?? now;
  const next = tr(src);
  if (next !== now) {
    written.set(node, next);
    node.data = next;
  } else written.set(node, now);
}

function doAttrs(el: Element): void {
  if (el.closest('script, style, [data-no-translate]')) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v === null) continue;
    let saved = originalAttr.get(el);
    if (!saved) {
      saved = new Map();
      originalAttr.set(el, saved);
    }
    const mine = saved.get(`${a}:w`);
    if (mine !== v) saved.set(a, v);
    const src = saved.get(a) ?? v;
    const next = tr(src);
    saved.set(`${a}:w`, next);
    if (next !== v) el.setAttribute(a, next);
  }
}

function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    doText(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
  if (root.nodeType === Node.ELEMENT_NODE) doAttrs(root as Element);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) doText(n as Text);
    else doAttrs(n as Element);
  }
}

/** Shows the interface in this language. Safe to call again with the same one. */
export async function setUiLanguage(next: UiLanguage): Promise<void> {
  if (!(await loadUiLanguage(next))) return;
  document.documentElement.lang = next;
  if (next === 'ru' && !observer) return;
  walk(document.body);
  if (next === 'ru') {
    observer?.disconnect();
    observer = null;
  } else if (!observer) {
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'characterData') doText(r.target as Text);
        else if (r.type === 'attributes') doAttrs(r.target as Element);
        else r.addedNodes.forEach((n) => walk(n));
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
  }
}
