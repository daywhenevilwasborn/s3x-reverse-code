import { FO_OFFERS } from './logic';

/** How a call goes and what to answer: one text for the caller's desk inside REVERSE and for the page sent to the caller. */
export const SCRIPT: { step: string; say: string }[] = [
  { step: '1 · Opener', say: '"Hi, is this the owner? My name is ___, I\'m local here in Florida — I\'ll be quick, 30 seconds, is that OK?"' },
  { step: '2 · The hook + offer', say: 'Say the opening line below in your own words. It is written for the offer this company needs most (see "Offer").' },
  { step: '3 · Let them talk', say: 'Ask, then listen: "How do you handle that now?" If the main offer does not land, try the backup offer in one sentence.' },
  { step: '4 · Next step (not the sale)', say: '"Can I text you an example / your demo? If you like it, we set it up this week. What\'s the best cell to text?" → text it, press 3.' },
  { step: '5 · Anything else they mention', say: 'Website, Google reviews, ads, a booking page: say "we do that too, I\'ll have the team send you an idea" and write it in the note.' },
];

export const OBJECTIONS: { q: string; a: string }[] = [
  { q: 'We already have someone answering', a: 'Great — this covers nights, weekends and when they\'re on another call. Most jobs come in after hours.' },
  { q: 'AI sounds robotic', a: 'That\'s why I\'m sending the demo — call it yourself and judge.' },
  { q: 'How much?', a: `AI Front Desk: ${FO_OFFERS.frontdesk.price}. AI Visibility: ${FO_OFFERS.visibility.price}. Website: ${FO_OFFERS.website.price}. One extra job a month pays for it.` },
  { q: 'My nephew did the website', a: 'Totally fine, we are not replacing anyone. I just noticed it does not open well on a phone; I can send a quick before/after so you can decide.' },
  { q: 'Can you guarantee #1 in ChatGPT?', a: 'Nobody honest can. We fix what the assistants read (profile, reviews, pages) and show you every month where you appear.' },
  { q: 'Not interested', a: 'No problem — can I text you the demo anyway? If it\'s useful, you\'ll know where to find us.' },
  { q: 'Who are you / is this a scam?', a: 'Small team, I\'m the local part. Payment goes through Useme, an invoicing platform that holds the money until the work is delivered.' },
];

/** The rules the caller keeps (the same as in the friend's kit). */
export const CALL_RULES: string[] = [
  'Call on weekdays, 9–11 am and 2–4 pm Florida time. Business lines only.',
  'Never record a call: Florida needs the consent of everyone on the line.',
  'If they say "don\'t call" — mark it and never call that number again.',
  'Promise nothing beyond the kit: no "#1 in ChatGPT", no discounts over 20%, no delivery faster than 5 days.',
];
