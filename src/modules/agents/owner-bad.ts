/**
 * The owner's real «плохо» on a piece of work. A lesson he approved is stored as a 'bad' row too (it is one of the
 * corrections every run carries), and so are the hand-written lessons («[урок …]»): those are rules, not new mistakes.
 * 13.12: counted as fresh mistakes they made the weekly quests write the same three lessons again, and — tied to the
 * task the lesson grew from — they would have stopped that weekly task for two weeks as «you rejected it».
 */
export const OWNER_BAD = (alias: string): string =>
  `${alias}.verdict = 'bad' AND ${alias}.note NOT IN (SELECT brief FROM agent_proposals WHERE kind = 'lesson') AND ${alias}.note NOT LIKE '[урок%'`;
