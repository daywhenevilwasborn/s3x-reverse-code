import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import './toast.css';
import cards from '@shared/toast-cards.json';
import { CARD, CARD_LOOKS, TOAST_DOT, type ToastLook, type ToastTone } from '@shared/toast';

/**
 * The toast window page: no React, no state. The card is described by the query string
 * (tone, label, title, meta, and in the chrome skin its family and state); a click asks the main
 * process to open the related entity, the cross only closes it.
 */
declare global {
  interface Window {
    toast?: { click(): void; dismiss(): void };
  }
}

const q = new URLSearchParams(location.search);
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const tone = (q.get('tone') ?? 'neutral') as ToastTone;
const label = `S3X://SIGNAL · ${q.get('label') ?? 'system'}`;
const chrome = q.get('skin') === 'chrome';
if (q.get('motion') === 'reduced') document.documentElement.dataset['motion'] = 'reduced';

if (!chrome) {
  $('dot').dataset['tone'] = tone;
  $('label').textContent = label;
  $('title').textContent = q.get('title') ?? '';
  $('meta').textContent = q.get('meta') ?? '';
  $('card').addEventListener('click', () => window.toast?.click());
  // the main process asks the card to slide out before the window closes
  window.addEventListener('message', () => $('card').classList.add('leaving'));
} else {
  // only the card pictures (the scrollbar's pieces share the folder)
  const pics = import.meta.glob(['../assets/chrome/notify/card-*.png', '../assets/chrome/notify/tube-*.png', '../assets/chrome/notify/cross.png'], { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
  const pic = (name: string): string => `url("${pics[`../assets/chrome/notify/${name}.png`] ?? ''}")`;
  const wanted = q.get('look') as ToastLook;
  const look: ToastLook = CARD_LOOKS.includes(wanted) ? wanted : 'swirl';
  const g = cards.cards[look];
  const k = CARD.bodyH / cards.bodyPx;
  const note = $('note');
  $('card').hidden = true;
  note.hidden = false;
  document.documentElement.dataset['skin'] = 'chrome';
  note.dataset['look'] = look;
  if (q.get('alarm')) note.dataset['alarm'] = '1';
  if (q.get('waiting')) note.dataset['waiting'] = '1';
  const px = (v: number): string => `${Math.round(v * 100) / 100}px`;
  const vars: Record<string, string> = {
    // the card: border-image slices in picture pixels, their widths on screen
    '--w': px(CARD.capsuleW + (g.body[0]! + g.w - g.body[2]!) * k),
    '--h': px(g.h * k),
    '--sl': String(g.left),
    '--sr': String(g.right),
    '--bl': px(g.left * k),
    '--br': px(g.right * k),
    // the capsule inside the card, the end of the round socket, the lamp in it
    '--cap-l': px(g.body[0]! * k),
    '--cap-r': px((g.w - g.body[2]!) * k),
    '--cap-t': px(g.body[1]! * k),
    '--cap-b': px(g.body[3]! * k),
    '--slot': px(g.slot * k),
    '--lamp-x': px((g.slot - 0.37 * cards.bodyPx) * k),
    '--lamp': TOAST_DOT[tone] ?? TOAST_DOT.neutral,
    '--img-dark': pic(`card-${look}-dark`),
    '--img-lit': pic(`card-${look}-lit`),
    '--img-red': pic(`card-${look}-red`),
    '--life': `${Number(q.get('life')) || 7000}ms`,
  };
  // the family's timer tube under the capsule, 12px of glass high
  const t = cards.tubes[look];
  const kt = 12 / (t.body[3]! - t.body[1]!);
  Object.assign(vars, {
    '--tube-h': px(t.h * kt),
    '--tube-off': px(t.body[1]! * kt),
    '--tube-sl': String(t.left),
    '--tube-sr': String(t.right),
    '--tube-bl': px(t.left * kt),
    '--tube-br': px(t.right * kt),
    '--tube-full': pic(`tube-${look}-full`),
    '--tube-empty': pic(`tube-${look}-empty`),
  });
  // the close cross (one for every family, from the molten silver sheet), its ring 20px across
  const c = cards.cross;
  const kc = 20 / (c.body[3]! - c.body[1]!);
  Object.assign(vars, { '--cross-w': px(c.w * kc), '--cross-h': px(c.h * kc), '--cross': pic('cross') });
  for (const [name, value] of Object.entries(vars)) note.style.setProperty(name, value);

  $('n-label').textContent = label;
  $('n-title').textContent = q.get('title') ?? '';
  $('n-meta').textContent = q.get('meta') ?? '';
  note.addEventListener('click', () => window.toast?.click());
  $('n-close').addEventListener('click', (event) => {
    event.stopPropagation();
    window.toast?.dismiss();
  });
  window.addEventListener('message', () => note.classList.add('leaving'));
}
