/** How the page of a webcam is opened on the card. */

/** The id of the YouTube video an address leads to; '' = it is something else, or a channel. */
export function videoOf(raw: string): string {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^(?:www|m)\./, '');
    const id = host === 'youtu.be' ? url.pathname.slice(1) : host === 'youtube.com' || host === 'youtube-nocookie.com' ? (url.searchParams.get('v') ?? /^\/(?:live|embed|shorts)\/([^/]+)/.exec(url.pathname)?.[1] ?? '') : '';
    return /^[\w-]{11}$/.test(id) ? id : '';
  } catch {
    return '';
  }
}

/** YouTube asks a program that shows its player to say that it is one, or calls every video broken; a generic name, as in `UA`. */
export const REFERRER = 'https://osint-map.app/';

/** What the small window opens: YouTube's own player without the page around it, or the owner's page as it is. */
export function pageOf(url: string): { url: string; referrer?: string } {
  const video = videoOf(url);
  return video ? { url: `https://www.youtube-nocookie.com/embed/${video}?autoplay=1&mute=1`, referrer: REFERRER } : { url };
}
