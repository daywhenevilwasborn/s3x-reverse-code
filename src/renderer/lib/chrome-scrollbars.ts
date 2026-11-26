import css from '../styles/chrome-scrollbars.css?inline';

/**
 * The chrome skin's scrollbars (styles/chrome-scrollbars.css, generated). They cannot live in chrome.css under
 * `:root[data-skin='chrome']`: this Chromium drops a scrollbar rule that has both an ancestor and a state
 * (`:vertical`, `:hover`, `:start`), so the rules are bare and the sheet is in the page only while the skin is on.
 */
export function setChromeScrollbars(on: boolean): void {
  const id = 'chrome-scrollbars';
  const el = document.getElementById(id);
  if (!on) {
    el?.remove();
    return;
  }
  if (el) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  // last in <head>, after the base and site scrollbars it replaces
  document.head.appendChild(style);
}
