import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import './toast.css';

/**
 * The toast window page: no React, no state. The card is described by the query string
 * (tone, label, title, meta); a click asks the main process to open the related entity.
 */
declare global {
  interface Window {
    toast?: { click(): void; dismiss(): void };
  }
}

const q = new URLSearchParams(location.search);
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

$('dot').dataset['tone'] = q.get('tone') ?? 'neutral';
$('label').textContent = `S3X://SIGNAL · ${q.get('label') ?? 'system'}`;
$('title').textContent = q.get('title') ?? '';
$('meta').textContent = q.get('meta') ?? '';

$('card').addEventListener('click', () => window.toast?.click());
// the main process asks the card to slide out before the window closes
window.addEventListener('message', () => $('card').classList.add('leaving'));
