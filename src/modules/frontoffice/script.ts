import { FO_OFFERS } from './logic';

/** How a call goes and what to answer: one text for the caller's desk inside REVERSE and for the page sent to the caller. */
export const SCRIPT: { step: string; say: string }[] = [
  { step: '1 · Opener', say: '"Hi, is this the owner? My name is ___, I\'ll be quick, 30 seconds, is that OK?" In Florida add "I\'m local, here in Orlando". Elsewhere say "I\'m with a small web team in Florida" — never say you are local when you are not.' },
  { step: '2 · The hook + offer', say: 'Say the opening line below in your own words. It is written for the offer this company needs most (see "Offer").' },
  { step: '3 · Let them talk', say: 'Ask, then listen: "How do you handle that now?" If the main offer does not land, try the backup offer in one sentence.' },
  { step: '4 · Next step (not the sale)', say: '"Can I text you an example / your demo? If you like it, we set it up this week. What\'s the best cell to text?" → text it, then tap “Demo sent”.' },
  { step: '5 · Anything else they mention', say: 'Website, Google reviews, ads, a booking page: say "we do that too, I\'ll have the team send you an idea" and write it in the note.' },
];

export const OBJECTIONS: { q: string; a: string }[] = [
  { q: 'We already have someone answering', a: 'Great — this covers nights, weekends and the minutes when they\'re on another call. That\'s when callers hang up and dial the next company.' },
  { q: 'AI sounds robotic', a: 'That\'s why I\'m sending the demo — call it yourself and judge.' },
  { q: 'How much?', a: `AI Front Desk: ${FO_OFFERS.frontdesk.price}. AI Visibility: ${FO_OFFERS.visibility.price}. Website: ${FO_OFFERS.website.price}. For most trades one extra job a month covers it.` },
  { q: 'My nephew did the website', a: 'Totally fine, we are not replacing anyone. I just noticed it does not open well on a phone; I can send a quick before/after so you can decide.' },
  { q: 'Can you guarantee #1 in ChatGPT?', a: 'Nobody honest can. We fix what the assistants read (profile, reviews, pages) and show you every month where you appear.' },
  { q: 'Not interested', a: 'No problem — can I text you the demo anyway? If it\'s useful, you\'ll know where to find us.' },
  { q: 'Who are you / is this a scam?', a: 'Small team, I\'m the local part. Payment goes through Useme, an invoicing platform that holds the money until the work is delivered.' },
];

/** The rules the caller keeps (the same as in the friend's kit). */
export const CALL_RULES: string[] = [
  'Call on weekdays, 9–11 am and 2–4 pm THEIR time (the card shows their clock: California is 3 hours behind Florida). Business lines only.',
  'Never record a call: Florida needs the consent of everyone on the line.',
  'If they say "don\'t call" — mark it and never call that number again.',
  'Got voicemail or nobody picked up? That is the proof they need it. Leave no pitch on the machine: mark "No answer / call back" and write the day and time in the note. Next call, open with it: "I called you Tuesday at 2 and nobody picked up. A customer would have just called the next company. That\'s exactly what we fix."',
  'Promise nothing beyond the kit: no "#1 in ChatGPT", no discounts over 20%, no delivery faster than 5 days.',
];

/**
 * The friend's guide on the online desk: what each thing is for. It travels with the list, so a change here reaches
 * him with the next push, without touching the page. The colors are the page's (blue, purple, gray).
 */
export const GUIDE: { title: string; items: string[] }[] = [
  {
    title: 'New: two kinds of calls — start with the small ones',
    items: [
      '<b>Big</b> cards are the money: the <b class="o-frontdesk">AI Front Desk</b> for trades in Florida ($497 + $297 a month, every month). One good call there is worth twenty small ones, so we do not want to waste them on our first tries.',
      '<b>Small jobs</b> are every US business we found with a phone (cafes, salons, dentists, studios…): a website fix from $39, online booking, a new website. Low stakes, quick yes or no. <b>Practice here first</b>: learn the opener, the pause, how to get past "send me an email", what makes an owner say "ok, tell me more". When a small call goes well ten times in a row, the big ones are ready for you.',
      'Every small card says what is wrong with their website (we checked it) and the exact price. Do not improvise prices: the card has them.',
      '<b>✉ We wrote to them</b> — some of them already got a short email from us about the same problem. Say so: "we sent you a short note about your website, did you see it?" It makes the call warmer. If they replied, the card says it.',
      '<b>The toolbar</b> at the top stays with you while you scroll: All / Big / Small, a search box, and menus — <b>Status</b>, <b>Offer</b>, <b>Niche</b>, <b>State</b>, <b>City</b>, <b>Written to</b>, <b>Sort</b> (best first, by niche, city, state, name). Long menus have their own search. What you picked shows as chips under the menus: tap a chip to drop it, or "Clear all". "To call" hides the finished and the warm ones so the list is only what to dial now.',
      '<b>Done</b> cards (said yes, not interested, don\'t call) get a banner and leave the "To call" list, so nothing hangs there twice. You can still find them under "Done" for a week.',
      '<b>Their time</b> is on every card: the businesses are all over the US now. Red means it is outside 9–5 on a weekday there: call later.',
      '<b>Tips</b> (the panel on the right, "Why they need it") — notes for the big cards: why a missed call hurts each trade and what to ask. "why they need it ›" on a card opens its trade there. Fold the panel away with × or "Hide tips" and bring it back with "Tips".',
    ],
  },
  {
    title: 'What you sell (the color of the card says which)',
    items: [
      'Colors: <b class="o-frontdesk">blue — AI Front Desk</b>, <b class="o-visibility">purple — AI Visibility</b>, <b class="o-fix">orange — Website fix</b>, <b class="o-newsite">green — New website</b>, <b class="o-refresh">gray — Website refresh</b> (nothing broken found: an easy practice call). The <b>Offer</b> menu filters by them.',
      '<b class="o-frontdesk">AI Front Desk</b> — the main one. An AI receptionist answers the company\'s phone when nobody picks up: at night, on weekends, while the crew is on a job. It talks like a person, says it is an assistant, books the job and sends the owner the details. They keep their number: calls they miss forward to it. Best where a missed call is a lost job: urgent trades (AC, plumbing, water damage, roofing, towing, locksmiths, garage doors, electricians, trees after a storm) and small crews whose owner is on the job all day (appliance repair, pest, pool, handyman, auto shops). Vacation rental managers too: guests call at night.',
      '<b class="o-visibility">AI Visibility</b> — the backup, and a careful one. We work on what ChatGPT and Google\'s AI read (their Google profile, reviews, directories, website) so the assistants name them more often, and we report every month. It is slow (months) and nobody can promise a spot. Offer it only if the front desk is a no and they care about AI or marketing.',
      '<b class="o-website">Website</b> — the backup when their website is plainly broken (not made for phones, "Not secure", years old), and the main offer of every small job: the one fix the card names, at its price. "Our work" on a small card opens our portfolio: text it after the call instead of a demo.',
      'The demo: "their demo" opens a receptionist with their company\'s name. Try it yourself once before the first call, so you know what they will hear.',
    ],
  },
  {
    title: 'Your card, top to bottom',
    items: [
      '<b>Call</b> dials them. <b>their website</b> — look at it for 20 seconds before calling. <b>text the demo</b> opens a text with their demo link, ready to send.',
      '<b>Offer</b> — what to sell this company, the price and why. <b>If no</b> — the backup, in one sentence.',
      '<b>Opening</b> — what to say after the hello, in your own words. <b>AI check</b> — what an AI assistant answered when we asked for their trade in their city.',
      '<b>Note</b> — owner\'s name, best cell, email, when to call back, what they said. It is saved when you leave the field.',
    ],
  },
  {
    title: 'The marks and what happens after',
    items: [
      '<b>No answer / call back</b> — the card stays on top. Nobody picked up? Write the day and time: that is your opening next time.',
      '<b>Interested</b> — they want to hear more. Write what exactly in the note; the team prepares.',
      '<b>Demo sent</b> (on small jobs: <b>Example sent</b>) — you texted the demo or our work. Call back in a day or two: "did you have a look?"',
      '<b>Said yes</b> — write the owner\'s name, cell and email in the note and tell them: "the team will contact you today to set it up". From here we do the setup and the payment. Never take money yourself.',
      '<b>Not interested</b> — closed, and we stop emailing them too. <b>Don\'t call</b> — closed for good, never call or write to them again.',
      'Marks reach the team within minutes. With no signal they wait on the phone and go out by themselves.',
    ],
  },
];
