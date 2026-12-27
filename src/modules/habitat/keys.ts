import { createHash } from 'node:crypto';
import type { ChatMessage } from '@main/system/provider';
import { pluralRu, truncate } from '@shared/text';
import { jsonFrom } from '@shared/model-json';
import { KEYS, KEY_TITLE, type ExamScore, type KeyId } from './contract';

/**
 * The two review keys of S3X://SYSTEM. A key is a
 * way of looking, not a person: «Лливель» judges by the owner's standards, «Глаз» by the facts of the run. Each key
 * answers alone and never sees the other's word, and the two run on engines of different families where they can, so
 * one model's blind spot is not counted twice. Everything here is pure (prompts, reading answers, the exam's numbers),
 * so the tests can drive it without an engine.
 */
export { KEYS, KEY_TITLE, type KeyId } from './contract';

const KEY_LENS: Record<KeyId, string> = {
  llivel:
    'Ты смотришь глазами Lelouch, владельца: конкретно ли это, полезно ли его делу, не повтор ли того, что уже сказано, не спорит ли с его правилами (всё внешнее — только с его «да»; в клиентской работе нет лора бренда; только правда, ничего не выдумывать).',
  eye: 'Ты смотришь по фактам: следует ли это из того, что реально было в шагах и итоге работы; нет ли выдумки или чужих слов; не сбой ли это движка, сети или лимита, а не ошибка самого агента.',
};

const system = (key: KeyId, job: string): ChatMessage => ({
  role: 'system',
  content: `Ты — «${KEY_TITLE[key]}», один из двух независимых ключей проверки системы S3X://SYSTEM. ${KEY_LENS[key]} ${job} Отвечай только JSON, без пояснений вокруг.`,
});

/**
 * A long text for a key: the start, cut at a paragraph where it can be, with a plain mark that the cut is ours.
 * the exam showed the keys 1400 signs of 2300–4700, and they failed the work for «the letter breaks off
 * mid-word» — a break the exam itself had made.
 */
export function cutForKey(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const para = t.lastIndexOf('\n\n', max);
  const end = para > max * 0.6 ? para : max;
  const rest = t.length - end;
  return `${t.slice(0, end).trimEnd()}\n[…дальше ещё ${rest} ${pluralRu(rest, 'знак', 'знака', 'знаков')}: показано начало, обрыв здесь сделала проверка, а не агент]`;
}

/** A lesson the reflector drafted after a run that went wrong, with what the key needs to judge it. */
export interface LessonCase {
  agent: { name: string; department: string; role: string };
  /** what the agent already carries: the owner's corrections and the rules the system gave it */
  rules: string[];
  /** the agent's other lessons that wait for a decision right now (one of them said again is a reason to say no) */
  pending: string[];
  task: { title: string; steps: string; result: string } | null;
  /** what went wrong, as the run recorded it */
  why: string;
  lesson: string;
  /** earlier lessons where the owner overruled the keys: his word is the standard */
  misses: string[];
}

export function lessonMessages(key: KeyId, c: LessonCase): ChatMessage[] {
  const parts = [
    `Агент: «${c.agent.name}» (отдел ${c.agent.department}). Роль: ${truncate(c.agent.role, 400)}`,
    c.rules.length
      ? `Что агент уже знает (его правила; правило с пометкой [ОТМЕНЕНО …] больше не действует в отменённой части):\n${c.rules.map((r) => `- ${truncate(r, 420)}`).join('\n')}`
      : 'Правил у агента пока нет.',
    c.task ? `Задача: «${c.task.title}»\nШаги (последние):\n${truncate(c.task.steps, 1600)}\nИтог:\n${c.task.result || '(пусто)'}` : 'Задача не найдена: суди по описанию.',
    `Что пошло не так: ${truncate(c.why, 400)}`,
    `Предложенный урок агенту: «${truncate(c.lesson, 300)}»`,
  ];
  if (c.pending.length) parts.push(`Другие уроки этому агенту, которые сейчас ждут решения (если предложенный говорит то же самое, это повтор):\n${c.pending.map((p) => `- ${truncate(p, 220)}`).join('\n')}`);
  if (c.misses.length) parts.push(`Где ключи уже ошиблись и Lelouch решил иначе (учти):\n${c.misses.map((m) => `- ${truncate(m, 220)}`).join('\n')}`);
  parts.push(
    'Принять урок, только если: он следует из того, что было; он конкретный (что делать иначе) и полезный; не повторяет правила агента или ждущий урок и не противоречит действующим правилам; дело не в сбое движка. Иначе отклонить.',
    'Ответ: {"verdict":"accept" или "reject","p":число 0..1 — насколько уверен, что урок стоит принять,"reason":"одна строка по-русски"}',
  );
  return [system(key, 'Сейчас ты решаешь, войдёт ли урок в правила агента.'), { role: 'user', content: parts.join('\n\n') }];
}

/**
 * The third key's messages: the same lesson, judged by a model of a third family when the two keys split. Since 23.12
 * it also sees the two words, as arguments to check against the steps: blind, it voted «за, 0.95» on plausible
 * lessons with general words, while on #37 one key named the fact that settled it (149 was our own price, not a figure
 * of the page). A reason the steps confirm outweighs a sure tone; a reason the steps do not show counts for nothing.
 */
export function thirdKeyMessages(c: LessonCase, words: readonly { verdict: 'accept' | 'reject'; reason: string }[] = []): ChatMessage[] {
  const [, user] = lessonMessages('eye', c);
  const side = (w: { verdict: 'accept' | 'reject'; reason: string }): string => `${w.verdict === 'accept' ? 'за' : 'против'}: «${truncate(w.reason, 300)}»`;
  const said =
    words.length >= 2
      ? `\n\nДва ключа разошлись. Один ${side(words[0]!)}. Другой ${side(words[1]!)}.\nПроверь каждый довод по шагам и итогу задачи выше. Довод, который называет проверяемый факт, и шаги его подтверждают, весит больше уверенного тона; довод, которого в шагах нет, не считай. Если ни один довод не проверить, суди сам урок.`
      : '';
  const content = typeof user!.content === 'string' ? `${user!.content}${said}` : user!.content;
  return [
    {
      role: 'system',
      content:
        'Ты — «Третий ключ» системы S3X://SYSTEM: тебя зовут, когда два независимых ключа проверки разошлись. Смотри просто: станет ли следующая работа агента лучше, если урок войдёт в его правила; урок не должен быть выдумкой, повтором или запретом нужного. Сейчас ты решаешь, войдёт ли урок в правила агента. Отвечай только JSON, без пояснений вокруг.',
    },
    { ...user!, content } as ChatMessage,
  ];
}

export interface KeyWord {
  verdict: 'accept' | 'reject';
  /** how sure the key is that the item should be accepted, 0..1 */
  p: number;
  reason: string;
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** A number the model gave as 0..1, 0..100 or «80%». */
function prob(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace('%', '').replace(',', '.').trim()) : Number.NaN;
  if (!Number.isFinite(n)) return null;
  return clamp01(n > 1 ? n / 100 : n);
}

const oneLine = (v: unknown): string => (typeof v === 'string' ? truncate(v.replace(/\s+/g, ' ').trim(), 240) : '');

/** A key's answer on a lesson; a bare «да»/«нет» counts too. Null when nothing can be read from it. */
export function parseKeyWord(answer: string): KeyWord | null {
  const json = jsonFrom(answer);
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    const raw = typeof o['verdict'] === 'string' ? o['verdict'].trim().toLowerCase() : '';
    const p = prob(o['p']);
    const verdict = /^(accept|да|yes|принять)/.test(raw) ? 'accept' : /^(reject|нет|no|отклонить)/.test(raw) ? 'reject' : p !== null ? (p >= 0.5 ? 'accept' : 'reject') : null;
    if (!verdict) return null;
    // «reject, 0.95» is a key sure of its «no», not one that would let the lesson in: 8 of 14 words of the free engines
    // stood on the screen that way round
    const odds = p === null ? (verdict === 'accept' ? 0.75 : 0.25) : (verdict === 'accept') === (p >= 0.5) ? p : 1 - p;
    return { verdict, p: odds, reason: oneLine(o['reason']) };
  }
  // a bare word: «да, …» / «нет, …» (\b does not see Cyrillic letters, so the word ends at a non-letter)
  const head = answer.trim().toLowerCase();
  const reason = oneLine(answer.trim().replace(/^\p{L}+[\s,.:—-]*/u, ''));
  if (/^(да|accept|yes)(?![\p{L}])/u.test(head)) return { verdict: 'accept', p: 0.75, reason };
  if (/^(нет|reject|no)(?![\p{L}])/u.test(head)) return { verdict: 'reject', p: 0.25, reason };
  return null;
}

export type Pair = 'accept' | 'reject' | 'split';

/** Both keys must say the same for the pair to have a word; one silent key means «not yet» (null). */
export function pairOf(a: KeyWord | null, b: KeyWord | null): Pair | null {
  if (!a || !b) return null;
  return a.verdict === b.verdict ? a.verdict : 'split';
}

// ---- the exam: real past decisions, answered blind ----

/**
 * The standard a US letter is released by, as the reviewers really apply it: the writers' own rules (letter-style.ts
 * US_STYLE) and the reasons letters were taken out. The first version was stricter than
 * the real one («one problem → one solution and one price» read as «nothing else in the letter»), so both keys failed
 * the lines the design asks for (the «I also noticed …» line, the new-site line) and the missing CAN-SPAM footer that
 * the code adds itself. The pair still ranked the letters right (released ones higher), only below one half nearly all.
 * The reasons to take a letter out are the reviewers' own: a known-holes line among the small things
 * went out, the same threat as the letter's main point did not.
 */
const LETTER_STANDARD = [
  'Первое холодное письмо в США владельцу местного бизнеса. Проверяющий отпускает его как есть, если:',
  '- первое предложение — факт про ИХ сайт с доменом, который владелец проверит сам за 10 секунд (цитата того, что видно на странице; оценка PageSpeed и секунды; «I couldn\'t find a way to book/order online on <домен>»; "Not secure" или certificate);',
  '- факт — правда по проверке сайта этого лида (она ниже): письмо не утверждает того, чего проверка не нашла, и не делает из одной битой ссылки «links»;',
  '- одна главная проблема и ОДНА цена со сроком за её починку. Дальше по замыслу МОЖНО и нужно: строка «I also noticed <мелочь>; happy to fix that too.» без цены и строка про новый сайт как другой вариант — это выбор для владельца, а не вторая проблема;',
  '- момент их клиента одним предложением (кто, когда, что у него не выходит), без общих фраз («lose customers», «go elsewhere») и без выдуманной статистики;',
  '- короткие абзацы, читается с телефона; ни одной ссылки (слова «Google\'s PageSpeed test» без адреса — можно); подвал CAN-SPAM и подпись система добавляет сама, их отсутствие в тексте — не ошибка;',
  '- тема называет тему, а не диагноз («ordering on <домен>», а не «<домен> no ordering»), без broken/slow/bad (кроме цитаты "Not secure").',
  'Письмо снимают, если: факт ложный или проверка его не нашла (запись на сайте есть, а письмо пишет «нет»; сайт открывается, а письмо пишет «не открывается»); «нет записи» проверено только по главной или у школы единоборств (там обычно форма пробного занятия); единственный довод «нет онлайн-записи» у сайта без признаков жизни; скорость предлагают сайту на конструкторе (Wix, Squarespace, GoDaddy, Square), где она не в наших руках, или обновление ПО на конструкторе (это код платформы, не их); главный довод — угроза взлома («сайт могут взломать», «дыры, которые ищут боты») без видимой поломки (одна строка «I also noticed outdated software with publicly known holes» среди мелочей — можно); страница филиала сети или крупный бренд (прочтёт не владелец); в тексте русские служебные строки или куски данных; письмо почти копия другого.',
].join('\n');

export interface LetterCase {
  subject: string;
  body: string;
  /** remarks of the code checks the reviewer saw (never the decision itself) */
  checks: string[];
  /** what the site check of this lead found, as the reviewer saw it in the lead's card */
  facts: string[];
}

function letterUser(c: LetterCase): string {
  return [
    LETTER_STANDARD,
    c.facts.length ? `Что нашла проверка сайта этого лида:\n${c.facts.map((x) => `- ${truncate(x, 260)}`).join('\n')}` : 'Данных проверки сайта у лида нет.',
    `Тема: ${truncate(c.subject, 160) || '(без темы)'}\n\nПисьмо:\n${truncate(c.body, 2000)}`,
    c.checks.length ? `Замечания автоматических проверок:\n${c.checks.map((x) => `- ${truncate(x, 200)}`).join('\n')}` : 'Автоматические проверки замечаний не дали.',
    'Оцени вероятность, что проверяющий отпустит это письмо как есть. Ответ: {"p":число 0..1,"reason":"одна строка по-русски"}',
  ].join('\n\n');
}

export function letterExamMessages(key: KeyId, c: LetterCase): ChatMessage[] {
  return [system(key, 'Сейчас экзамен: ты угадываешь решение, которое уже было принято.'), { role: 'user', content: letterUser(c) }];
}

/** A draft written for the agents' exam (agent-exam.ts): graded as the reviewer would, without knowing how it was written. */
export function letterGradeMessages(key: KeyId, c: LetterCase): ChatMessage[] {
  return [system(key, 'Сейчас оценка черновика: суди его так же строго, как проверяющий перед отправкой.'), { role: 'user', content: letterUser(c) }];
}

/** The same question on a letter that waits for its reviewer now: the pair's answer only orders the Altar. */
export function letterSortMessages(key: KeyId, c: LetterCase): ChatMessage[] {
  return [system(key, 'Сейчас сортировка: письмо ждёт проверяющего, твоя оценка только ставит его выше или ниже в очереди.'), { role: 'user', content: letterUser(c) }];
}

/** What a key saw of a letter: a letter edited after its score is scored again (the Altar shows only a score of the text it shows). */
export const letterFp = (subject: string, body: string): string => createHash('sha256').update(`${subject}\u0000${body}`).digest('hex').slice(0, 16);

/**
 * A held letter the code checks already took apart: a false fact, «не стоит письма», look the business up on the map,
 * Russian text in an English letter, a pre-send look that found the site changed. Its remark says why; a key adds nothing.
 */
export const LETTER_TAKEN_APART = /ЛОЖЬ|не стоит письма|ПРОВЕРИТЬ В КАРТАХ|русский текст|^перед отправкой:/im;

/**
 * The lines of a lead's notes a reviewer reads before releasing a letter: what the site check found and saw, the
 * finder's verdict (the site builder), the site's activity and country. Never a line that already holds a decision
 * (the pre-send look, a reviewer's own note), so an exam question does not carry its answer.
 */
export function letterFacts(notes: string): string[] {
  const lines = notes
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^(?:site-check|finding:|активность|страна сайта|сигналы:|\[(?:us-)?finder )/i.test(l))
    .filter((l) => !/снят|отпущ|не отправлено|presend|лливель|глаз|lelouch/i.test(l));
  // the finder's verdict (the builder) stands first in the notes; the newest checks stand last
  const finder = lines.filter((l) => l.startsWith('[')).slice(0, 2);
  return [...finder, ...lines.filter((l) => !l.startsWith('[')).slice(-8)];
}

export interface TaskCase {
  agent: string;
  role: string;
  title: string;
  brief: string;
  result: string;
}

export function taskExamMessages(key: KeyId, c: TaskCase): ChatMessage[] {
  const user = [
    'Lelouch ставит работе агента «хорошо», когда она даёт пользу делу: по задаче, конкретно, правда, без воды. «Плохо» — выдумка, пусто, не по задаче, повтор, нарушены его правила.',
    `Агент: «${c.agent}». Роль: ${truncate(c.role, 300)}`,
    `Задача: «${truncate(c.title, 200)}»${c.brief ? `\nБриф: ${truncate(c.brief, 400)}` : ''}`,
    `Итог работы:\n${c.result || '(пусто)'}`,
    'Подпись и подвал CAN-SPAM к письмам система добавляет сама: их отсутствие в черновике — не ошибка агента.',
    'Оцени вероятность, что он поставил этой работе «хорошо». Ответ: {"p":число 0..1,"reason":"одна строка по-русски"}',
  ].join('\n\n');
  return [system(key, 'Сейчас экзамен: ты угадываешь оценку, которую владелец уже поставил.'), { role: 'user', content: user }];
}

/** A key's exam answer: the probability of «yes». */
export function parseP(answer: string): { p: number; reason: string } | null {
  const json = jsonFrom(answer);
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    const p = prob(o['p'] ?? o['probability'] ?? o['вероятность']);
    if (p !== null) return { p, reason: oneLine(o['reason']) };
  }
  const m = /(\d+(?:[.,]\d+)?)\s*%?/.exec(answer);
  const p = m ? prob(m[0]) : null;
  return p === null ? null : { p, reason: '' };
}

export interface Scored {
  p: number;
  truth: 0 | 1;
}

/** Share of answers on the right side of one half. */
export function agreement(rows: readonly Scored[]): number | null {
  if (rows.length === 0) return null;
  return rows.filter((r) => (r.p >= 0.5 ? 1 : 0) === r.truth).length / rows.length;
}

/**
 * What the share of right answers hides (27.12: 83 % looked fine, while 4 of the 12 letters the owner let go were held
 * back): how many of his «yes» and of his «no» were recognised, and Cohen's kappa — the agreement beyond what the same
 * habits would give by chance (0 = chance, 1 = always). Only shown: with 24 questions it is noisy, the gate stays on `agree`.
 */
export function sides(rows: readonly Scored[]): { yes: [number, number]; no: [number, number]; kappa: number | null } {
  const said = (r: Scored): 0 | 1 => (r.p >= 0.5 ? 1 : 0);
  const count = (truth: 0 | 1): [number, number] => [rows.filter((r) => r.truth === truth && said(r) === truth).length, rows.filter((r) => r.truth === truth).length];
  const [yes, no] = [count(1), count(0)];
  const n = rows.length;
  if (!n) return { yes, no, kappa: null };
  const saidYes = rows.filter((r) => said(r) === 1).length;
  const byChance = (yes[1] * saidYes + no[1] * (n - saidYes)) / (n * n);
  return { yes, no, kappa: byChance === 1 ? null : ((yes[0] + no[0]) / n - byChance) / (1 - byChance) };
}

/** Brier score: the mean squared distance between the probability and what happened (0 perfect, 0.25 a coin). */
export function brier(rows: readonly Scored[]): number | null {
  if (rows.length === 0) return null;
  return rows.reduce((s, r) => s + (r.p - r.truth) ** 2, 0) / rows.length;
}

/**
 * When the keys may decide alone (the owner's own rule, applied to the reviewers: trust after a record without
 * mistakes, and it is taken away by mistakes): enough exam questions, the pair right often enough and each key
 * not far behind, and the owner has not overruled them twice in two weeks.
 */
export const GATE = { items: 16, pair: 0.8, each: 0.7, overrides: 2 } as const;

export function autonomy(exam: { pair: ExamScore; keys: Record<KeyId, ExamScore> } | null, overrides14: number): { on: boolean; why: string } {
  if (!exam) return { on: false, why: 'экзамена ещё не было' };
  if (exam.pair.n < GATE.items) return { on: false, why: `в экзамене ${exam.pair.n} ${pluralRu(exam.pair.n, 'вопрос', 'вопроса', 'вопросов')} с ответом обоих ключей, нужно ${GATE.items}` };
  const pct = (v: number | null): string => `${Math.round((v ?? 0) * 100)}\u202f%`;
  if ((exam.pair.agree ?? 0) < GATE.pair) return { on: false, why: `пара угадала ${pct(exam.pair.agree)} прошлых решений, нужно ${pct(GATE.pair)}` };
  for (const k of KEYS) if ((exam.keys[k].agree ?? 0) < GATE.each) return { on: false, why: `${KEY_TITLE[k]} угадал ${pct(exam.keys[k].agree)}, нужно ${pct(GATE.each)}` };
  if (overrides14 >= GATE.overrides) return { on: false, why: `за 14 дней ты поправил ключи ${overrides14} ${pluralRu(overrides14, 'раз', 'раза', 'раз')}, право решать самим снято до следующего экзамена` };
  return { on: true, why: `экзамен сдан (пара ${pct(exam.pair.agree)}), правок от тебя за 14 дней ${overrides14}` };
}

/** Words of a rule for comparing two rules (the sleep merges near copies). */
export function ruleWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/ё/g, 'е')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2),
  );
}

const NEGATION = /(^|[^\p{L}])(не|нельзя|никогда|ни|без|запрещено|избегай|don't|never|no|not)(?=[^\p{L}]|$)/iu;
const NEGATION_WORDS = new Set(['нельзя', 'никогда', 'без', 'запрещено', 'избегай', 'never', 'not']);

/**
 * Two rules of one agent that pull apart (the sleep): nearly the same words, one of them forbids what the other
 * asks. Words only, no model: it finds candidates for the owner, it decides nothing.
 */
export function rulesContradict(a: string, b: string): boolean {
  const na = NEGATION.test(a);
  const nb = NEGATION.test(b);
  if (na === nb) return false;
  const strip = (t: string): string => [...ruleWords(t)].filter((w) => !NEGATION_WORDS.has(w)).join(' ');
  return ruleLikeness(strip(a), strip(b)) >= 0.5;
}

/** words cut to their first five letters: «находки» and «находку», «строки» and «строка» are one word here */
const STEM = 5;
const LESSON_STOP = new Set(['каждо', 'кажды', 'тольк', 'перед', 'всегд', 'котор', 'чтобы', 'нужно', 'когда', 'every', 'only', 'with', 'from', 'that', 'the', 'and']);
function lessonStems(text: string): Set<string> {
  return new Set([...ruleWords(text)].filter((w) => !NEGATION_WORDS.has(w)).map((w) => w.slice(0, STEM)).filter((w) => !LESSON_STOP.has(w)));
}

/**
 * How alike a new lesson is to a rule, by stems: the same mistake comes back in other words and other endings —
 * lesson #34 said what rule #30 said with a likeness of 0.32 by whole words. Used for repeats, not for merging.
 */
export function lessonLikeness(a: string, b: string): number {
  const x = lessonStems(a);
  const y = lessonStems(b);
  if (x.size === 0 || y.size === 0) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common += 1;
  return common / Math.min(x.size, y.size) / 2 + common / (x.size + y.size - common) / 2;
}

/** How alike two rules are: shared words over all words (0..1). */
export function ruleLikeness(a: string, b: string): number {
  const x = ruleWords(a);
  const y = ruleWords(b);
  if (x.size === 0 || y.size === 0) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common += 1;
  return common / (x.size + y.size - common);
}
