import type { CaseFact, CaseFlag, Tone } from '../contract';

const DAY = 86_400_000;
const YOUNG_DOMAIN_DAYS = 180;
const OLD_DOMAIN_YEARS = 5;
const EXPIRES_SOON_DAYS = 30;
const YOUNG_FIRM_DAYS = 365;
const OLD_FIRM_YEARS = 3;
/** a year's report is due by the middle of the next one: two years without any is silence */
const REPORT_YEARS = 2;

const ORDER: Record<Tone, number> = { bad: 0, warn: 1, good: 2, info: 3 };

/**
 * What the facts mean, in the order of weight. Only what is known is judged: a register that did not answer (`silent`)
 * gives no flag, because «not found out» must never read as «not there».
 */
export function judge(facts: readonly CaseFact[], silent: readonly string[], now: Date): CaseFlag[] {
  const value = (key: string) => facts.find((f) => f.key === key)?.value ?? null;
  const daysSince = (key: string) => {
    const t = Date.parse(value(key) ?? '');
    return Number.isNaN(t) ? null : Math.floor((now.getTime() - t) / DAY);
  };
  const flags: CaseFlag[] = [];
  const add = (key: string, tone: Tone, arg: string | number = '') => flags.push({ key, tone, arg: String(arg) });

  if (value('company.trouble')) add('trouble', 'bad');
  if (value('company.absent')) add('absent', 'bad', value('company.absent')!);
  if (value('vat.inactive')) add('vatOff', 'bad', value('vat.inactive')!);
  if (value('dns.absent')) add('domainAbsent', 'bad', value('dns.absent')!);
  else if (silent.includes('site')) add('siteDead', 'warn');
  if (value('site.guarded')) add('siteGuarded', 'info');
  if (value('site.url')?.startsWith('http://')) add('noHttps', 'warn');

  // a domain without an open register still leaves its first picture in the web archive
  const registered = daysSince('domain.created');
  const age = registered ?? daysSince('archive.first');
  if (registered !== null && registered < YOUNG_DOMAIN_DAYS) add('domainYoung', 'warn', registered);
  else if (age !== null && age >= OLD_DOMAIN_YEARS * 365) add('domainOld', 'good', Math.floor(age / 365.25));
  const left = daysSince('domain.expires');
  if (left !== null && left > -EXPIRES_SOON_DAYS) add('domainEnds', 'warn', Math.max(0, -left));

  if (value('mail.none')) add('noMail', 'warn');
  else if (value('mail.guard') === '—') add('mailOpen', 'warn');

  const firm = daysSince('company.since');
  if (firm !== null) {
    if (firm < YOUNG_FIRM_DAYS) add('firmYoung', 'warn', firm);
    else if (firm >= OLD_FIRM_YEARS * 365) add('firmOld', 'good', Math.floor(firm / 365.25));
    const report = daysSince('company.report');
    if (firm > REPORT_YEARS * 365 + 200 && (report === null || report > REPORT_YEARS * 365)) add('noReport', 'warn');
  }
  if (value('vat.active')) add('vatOn', 'good');
  // a site that hides whose it is: only when its pages were really read
  if (value('site.url') && !value('company.name') && !value('vat.name') && !value('site.number')) add('unnamed', 'warn');
  if (value('own.lead') || value('own.gig') || value('own.bid')) add('known', 'info');
  return flags.sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);
}

/** A person is not graded: the flags only say how far the trail can be trusted to be one and the same person's. */
export function judgePerson(subject: string, facts: readonly CaseFact[]): CaseFlag[] {
  const count = (key: string) => facts.filter((f) => f.key === key).length;
  const flag = (key: string, tone: Tone, arg: string | number = ''): CaseFlag => ({ key, tone, arg: String(arg) });
  if (facts.length === 0) return [flag('personNone', 'info')];
  if (!subject.startsWith('@')) return [flag('namesakes', 'warn')];
  const linked = count('person.linked');
  return [...(count('person.profile') > 0 ? [flag('sameNick', 'warn', count('person.profile'))] : []), ...(linked ? [flag('linked', 'good', linked)] : [])];
}
