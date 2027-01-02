import { decodeEntities } from '@main/web/html';
import { str } from '../feeds/common';

/**
 * Social networks as anybody sees them without signing in: the title and the line a page shows about itself. Nothing is
 * signed in to and nothing is got round: a place that shuts its door to programs is simply not on this list.
 */
export interface Seen {
  name?: string;
  says?: string;
  links?: string[];
}
export interface SocialSite {
  source: string;
  /** the address a person would open */
  url: (nick: string) => string;
  /** the address that is asked, when it is another one */
  ask?: (nick: string) => string;
  /** null = there is no such profile, or the place does not show it to a stranger */
  read: (body: string, nick: string) => Seen | null;
}

/** One `<meta>` of a page, whichever way round its attributes stand. */
export function meta(html: string, name: string): string {
  for (const tag of html.match(/<meta\b[^>]{0,3000}>/gi) ?? []) {
    if (!new RegExp(`(?:property|name)="${name}"`, 'i').test(tag)) continue;
    const value = /content="([^"]*)"/i.exec(tag)?.[1];
    // some places encode twice
    if (value) return decodeEntities(decodeEntities(value)).trim();
  }
  return '';
}

const json = (body: string): Record<string, unknown> => JSON.parse(body) as Record<string, unknown>;
/** «Name (@nick) • Instagram photos»: the name is what stands before the nick */
const before = (title: string, cut: RegExp): string => title.split(cut)[0]!.trim();
/** a page whose title is the place's own (a door, «log in») is no profile */
const titled = (html: string, cut: RegExp, none = /^$/): string | null => {
  const title = meta(html, 'og:title');
  return !title || none.test(title) ? null : before(title, cut);
};

export const SOCIAL: SocialSite[] = [
  {
    source: 'Instagram',
    url: (n) => `https://www.instagram.com/${n}/`,
    read: (b) => {
      const name = titled(b, /\s*\(@|\s*•/);
      return name === null ? null : { name, says: /on Instagram: "([\s\S]*)"$/.exec(meta(b, 'description'))?.[1] ?? '' };
    },
  },
  {
    source: 'Threads',
    url: (n) => `https://www.threads.com/@${n}`,
    read: (b, n) => {
      const name = titled(b, /\s*\(@|\s*•/, /log in/i);
      // a Threads account is an Instagram account with the same nick, by the way the two are built
      return name === null ? null : { name, says: meta(b, 'og:description').split(' • ').slice(2).join(' ').replace(/\s*See the latest[\s\S]*$/, ''), links: [`https://instagram.com/${n}`] };
    },
  },
  { source: 'TikTok', url: (n) => `https://www.tiktok.com/@${n}`, ask: (n) => `https://www.tiktok.com/oembed?url=https://www.tiktok.com/@${n}`, read: (b) => ({ name: str(json(b)['author_name']) }) },
  {
    source: 'YouTube',
    url: (n) => `https://www.youtube.com/@${n}`,
    read: (b) => {
      const name = titled(b, /$^/);
      return name === null ? null : { name, says: meta(b, 'og:description') };
    },
  },
  { source: 'X', url: (n) => `https://x.com/${n}`, ask: (n) => `https://publish.twitter.com/oembed?url=https://twitter.com/${n}`, read: (b) => (json(b)['url'] ? {} : null) },
  {
    source: 'Telegram',
    url: (n) => `https://t.me/${n}`,
    read: (b) => {
      const name = titled(b, /$^/, /^Telegram(?::|$)/);
      const says = meta(b, 'og:description');
      return name === null ? null : { name: /[\p{L}\d]/u.test(name) ? name : '', says: /^You can (?:contact|view)/.test(says) ? '' : says };
    },
  },
  // what Facebook and LinkedIn add under the name is often the town a person lives in: only the title is taken
  {
    source: 'Facebook',
    url: (n) => `https://www.facebook.com/${n}`,
    read: (b) => {
      const name = titled(b, /\s*\|\s*/, /^(?:Facebook|Log in)/i);
      return name === null ? null : { name };
    },
  },
  {
    source: 'LinkedIn',
    url: (n) => `https://www.linkedin.com/in/${n}`,
    read: (b) => {
      const name = titled(b, / [-–|] /, /^(?:LinkedIn|Sign)/i);
      return name === null ? null : { name };
    },
  },
  {
    source: 'Twitch',
    url: (n) => `https://www.twitch.tv/${n}`,
    read: (b) => {
      const name = titled(b, / - Twitch$/, /^Twitch$/);
      return name === null ? null : { name, says: meta(b, 'og:description').replace(/\s*—? ?\S+ streams live on Twitch![\s\S]*$/, '') };
    },
  },
  {
    source: 'Pinterest',
    url: (n) => `https://www.pinterest.com/${n}/`,
    read: (b) => {
      const name = titled(b, /\s*\(|\s*\|/, /^Pinterest$/);
      return name === null ? null : { name };
    },
  },
  {
    source: 'Steam',
    url: (n) => `https://steamcommunity.com/id/${n}`,
    ask: (n) => `https://steamcommunity.com/id/${n}/?xml=1`,
    read: (b) => (/<steamID64>/.test(b) ? { name: /<steamID><!\[CDATA\[([\s\S]*?)\]\]>/.exec(b)?.[1] ?? '' } : null),
  },
  { source: 'SoundCloud', url: (n) => `https://soundcloud.com/${n}`, ask: (n) => `https://soundcloud.com/oembed?format=json&url=https://soundcloud.com/${n}`, read: (b) => ({ name: str(json(b)['title']), says: str(json(b)['description']) }) },
  {
    source: 'Dribbble',
    url: (n) => `https://dribbble.com/${n}`,
    read: (b) => {
      const name = titled(b, /$^/);
      return name === null ? null : { name };
    },
  },
  { source: 'Medium', url: (n) => `https://medium.com/@${n}`, ask: (n) => `https://medium.com/feed/@${n}`, read: (b) => (/<rss/.test(b) ? { name: /<title><!\[CDATA\[Stories by ([\s\S]*?) on Medium\]\]>/.exec(b)?.[1] ?? '' } : null) },
  {
    source: 'Patreon',
    url: (n) => `https://www.patreon.com/${n}`,
    read: (b) => {
      const name = titled(b, /\s*\|\s*/, /^Patreon$/);
      return name === null ? null : { name };
    },
  },
  {
    // a page made to say «all these are mine»: the best tie between profiles there is
    source: 'Linktree',
    url: (n) => `https://linktr.ee/${n}`,
    read: (b) => {
      const name = titled(b, /\s*\|\s*Linktree/);
      if (name === null) return null;
      const own = /"socialLinks":(\[[^\]]*\])/.exec(b)?.[1] ?? '';
      return { links: [...own.matchAll(/"url":"(https?:[^"]+)"/g)].map((m) => m[1]!.replace(/\\u002F|\\\//g, '/')).slice(0, 15) };
    },
  },
  { source: 'VK', url: (n) => `https://vk.com/${n}`, read: (b) => (/<html/i.test(b) ? {} : null) },
];

/** Where the first part of a path is the nick. */
export const SOCIAL_HOSTS = ['x.com', 'twitter.com', 'instagram.com', 'threads.com', 'threads.net', 'tiktok.com', 't.me', 'youtube.com', 'facebook.com', 'twitch.tv', 'pinterest.com', 'soundcloud.com', 'dribbble.com', 'medium.com', 'patreon.com', 'linktr.ee', 'vk.com'];
/** first parts of a path that are the place's own, not a nick */
const OWN_PATHS = new Set(['channel', 'c', 'user', 'watch', 'shorts', 'playlist', 'results', 'profile.php', 'people', 'groups', 'pages', 'events', 'marketplace', 'p', 'reel', 'reels', 'stories', 'explore', 'share', 'sharer', 'intent', 'search', 'hashtag', 'i', 's', 'joinchat', 'pin', 'tag', 'directory', 'videos', 'discover', 'music', 'login', 'home', 'watchparty', 'posts', 'story.php', 'photo', 'photo.php']);

/** The nick an address of a profile holds, or ''. */
export function nickIn(url: string): string {
  if (!URL.canParse(url)) return '';
  const u = new URL(url);
  const host = u.hostname.replace(/^(?:www|m|mobile)\./, '').replace(/^[a-z]{2}\.(?=linkedin\.com$|pinterest\.com$|facebook\.com$)/, '');
  const [first = '', second = ''] = u.pathname.split('/').filter(Boolean);
  if (host === 'linkedin.com') return first === 'in' ? second : '';
  if (host === 'steamcommunity.com') return first === 'id' ? second : '';
  return SOCIAL_HOSTS.includes(host) && !OWN_PATHS.has(first.toLowerCase()) ? first.replace(/^@/, '') : '';
}

/** Addresses of profiles and sites written out in somebody's own words. */
export const linksIn = (text: string): string[] => [...text.matchAll(/(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/@?[\w.-]+/gi)].map((m) => (/^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`).replace(/[.,]+$/, '')).filter((u) => nickIn(u)).slice(0, 10);

/**
 * A way to write or call that the person put into an open profile: a mail address, or a phone written for strangers,
 * that is with the code of the country. Nothing is guessed and no base of numbers is asked.
 */
export function contactsIn(text: string): string[] {
  const plain = text.replace(/<[^>]+>/g, ' ').replace(/\s?[([](?:at|собака)[)\]]\s?/gi, '@').replace(/\s?[([]dot[)\]]\s?/gi, '.');
  const mail = [...plain.matchAll(/[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase()).filter((m) => !/noreply|no-reply|@(?:\dx|sentry)|\.(?:png|jpe?g|webp|gif|svg)$/.test(m));
  const phone = [...plain.matchAll(/(?<![\w+])\+\d[\d\s().-]{7,18}\d/g)].map((m) => m[0].replace(/[^\d+]/g, '')).filter((p) => p.length >= 10 && p.length <= 16);
  return [...new Set([...mail, ...phone])].slice(0, 4);
}

/** On a person's own site only what is made to be pressed, «write» and «call», counts as given for contact. */
export function contactsOnSite(html: string): string[] {
  const hrefs = [...html.matchAll(/href\s*=\s*["'](mailto|tel):([^"'?]+)/gi)].map((m) => {
    const value = decodeEntities(m[2]!);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  });
  return contactsIn(hrefs.join(' , '));
}
