import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppPaths, PhotoAsk, Platform } from '@main/core/context';

/**
 * A picture of the fault a letter is about, kept beside the letter: whoever decides on it sees what the owner of the
 * site will see, without opening any site (the check had proved every fault in a browser, and the reviewer still had to
 * take its word or go and look). One small JPEG per lead, next to the database; it holds nothing but a public page.
 */
export interface SitePhoto {
  /** data URL */
  image: string;
  /** what is on it, in Russian for the owner */
  caption: string;
  /** the problem it was taken for; '' on pictures from before 24.12 */
  problem: string;
  at: string;
}

const KEEP_DAYS = 45;

export interface PhotoPlan {
  url: string;
  ask: PhotoAsk;
  caption: string;
}

/** What to photograph for a problem; null = a picture says nothing about it (speed, a certificate, a dead address). */
export function photoPlan(problem: string, seen: string, siteUrl: string): PhotoPlan | null {
  const home = /^https?:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`;
  const computer = { screen: 'computer' } as const;
  switch (problem) {
    case 'broken_links': {
      const m = /^(?:«(.*?)» → )?(\/\S*?)(?:,|$)/.exec(seen);
      if (!m) return null;
      return { url: new URL(m[2]!, home).href, ask: computer, caption: `${m[1] ? `ссылка «${m[1]}»` : 'одна из ссылок'} ведёт сюда: ${m[2]}` };
    }
    case 'placeholder':
    case 'raw_code': {
      const words = /"([^"]{3,60})"/.exec(seen)?.[1];
      return words ? { url: home, ask: { ...computer, text: words }, caption: `${problem === 'raw_code' ? 'код виден как текст' : 'текст шаблона на странице'}: «${words}»` } : null;
    }
    case 'broken_media': {
      const image = seen.split(', ')[0]?.trim();
      return image ? { url: home, ask: { ...computer, image }, caption: `картинка не загрузилась: ${image}` } : null;
    }
    case 'no_booking':
      return { url: home, ask: computer, caption: 'первый экран сайта: записи и заказа нет ни здесь, ни на внутренних страницах' };
    case 'legacy':
    case 'no_mobile':
      return { url: home, ask: { screen: 'phone' }, caption: 'так сайт выглядит на телефоне' };
    default:
      return null;
  }
}

export class SitePhotos {
  constructor(private readonly deps: { paths: Pick<AppPaths, 'dataDir'>; platform?: Pick<Platform, 'photograph'>; now: () => Date }) {}

  private get folder(): string {
    return join(this.deps.paths.dataDir, 'proofs');
  }

  /**
   * False when this fault has no picture, cannot be seen on the page or the app has no browser (tests). An older picture
   * of a fault that is no longer there goes: it would vouch for a letter that is not true any more.
   */
  async take(leadId: number, problem: string, seen: string, siteUrl: string): Promise<boolean> {
    const plan = photoPlan(problem, seen, siteUrl);
    if (!plan || !this.deps.platform?.photograph) return false;
    let jpeg = await this.deps.platform.photograph(plan.url, plan.ask);
    // words and pictures may stand on the phone's page only
    if (!jpeg && (plan.ask.text || plan.ask.image) && plan.ask.screen === 'computer') jpeg = await this.deps.platform.photograph(plan.url, { ...plan.ask, screen: 'phone' });
    if (!jpeg) {
      for (const ext of ['jpg', 'json']) rmSync(join(this.folder, `${leadId}.${ext}`), { force: true });
      return false;
    }
    mkdirSync(this.folder, { recursive: true });
    writeFileSync(join(this.folder, `${leadId}.jpg`), jpeg);
    writeFileSync(join(this.folder, `${leadId}.json`), JSON.stringify({ caption: plan.caption, problem, at: this.deps.now().toISOString() }), 'utf8');
    return true;
  }

  /** Where the picture lies, for the answer to somebody who asked to see it. */
  fileOf(leadId: number): string | null {
    const file = join(this.folder, `${leadId}.jpg`);
    return existsSync(file) ? file : null;
  }

  of(leadId: number): SitePhoto | null {
    try {
      const { caption, problem = '', at } = JSON.parse(readFileSync(join(this.folder, `${leadId}.json`), 'utf8')) as { caption: string; problem?: string; at: string };
      return { image: `data:image/jpeg;base64,${readFileSync(join(this.folder, `${leadId}.jpg`)).toString('base64')}`, caption, problem, at };
    } catch {
      return null; // no picture was taken for this lead
    }
  }

  /** Pictures older than a month and a half go: the letter has long been sent or dropped. */
  sweep(): number {
    let gone = 0;
    let names: string[] = [];
    try {
      names = readdirSync(this.folder);
    } catch {
      return 0; // the folder appears with the first picture
    }
    for (const name of names) {
      const file = join(this.folder, name);
      if (this.deps.now().getTime() - statSync(file).mtimeMs < KEEP_DAYS * 86_400_000) continue;
      rmSync(file, { force: true });
      gone += 1;
    }
    return gone;
  }
}
