// The numbers the habitat runs by: the guard's trial, the exam, the night's sleep, likeness thresholds.

/** runs of the agent after the rule before the guard judges it */
export const TRIAL_RUNS = 5;

/** the guard rolls a rule back when the agent's share of useful runs fell this much below its share before the rule */
export const GUARD_DROP = 0.2;

/** or when the owner marked this many of the trial runs «плохо» */
export const GUARD_BAD = 2;

/** a trial with too few runs this long is put aside: there is nothing to judge it by */
export const IDLE_DAYS = 30;

/** a lesson whose keys did not both answer is retried this many times, then it waits for the owner */
export const MAX_TRIES = 3;

/** the exam repeats weekly, on the same questions */
export const EXAM_EVERY_DAYS = 7;

/**
 * The exam's set of questions. A new set is chosen once, when the questions themselves change; a run is scored and
 * trusted only against its own set. Set 2: letters with what the site check found, more of them, and no
 * letter batches of the writers (one mark covered two or three letters decided both ways: the question had no answer).
 */
export const EXAM_SET = 2;

/** questions per side in a set: released and taken-out letters, good and bad marks on single tasks */
export const EXAM_LETTERS = 12;

export const EXAM_TASKS = 5;

/** letters the keys order on the Altar in a day (two model calls each): a backlog goes slowly, the newest first */
export const LETTERS_PER_DAY = 12;

/** the sleep runs once a day, from this local hour on (at night when the computer is on) */
export const SLEEP_FROM_HOUR = 3;

/** near copies of a rule (shared words over all words) are merged at night */
export const MERGE_LIKENESS = 0.8;

/**
 * A new lesson this alike to an active rule of the same agent repeats it (lessons #34–36 said what #26/#29/#30
 * said in other words and endings: 0.53–0.86 by stems, while two different rules of one agent stay at 0.4 and below).
 */
export const REPEAT_LIKENESS = 0.5;

/** repeats of the mistake under a rule after which the rule is taken for one that did not work */
export const REWRITE_AFTER = 2;

export const LOG_KEEP = 3000;

export const DAY = 86_400_000;
