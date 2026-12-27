/**
 * How a goal ended. A conveyor that reached its last stage only says that the stages ran; whether the goal is reached is
 * read from the first line of the headquarters' summary («ЦЕЛЬ: частично — …»), which is asked to compare the results
 * with the goal's own sign of done. Pure.
 */
export const GOAL_VERDICTS = ['reached', 'partly', 'missed'] as const;
export type GoalVerdict = (typeof GOAL_VERDICTS)[number];

export const VERDICT_TEXT: Record<GoalVerdict, string> = { reached: 'цель достигнута', partly: 'достигнута частично', missed: 'цель не достигнута' };

/** the summary stage of a goal's conveyor (the other conveyors end with a list made by code) */
export const GOAL_SUMMARY = /^Итог конвейера «Цель:/;

const LINE = /^[\s*_#>«]*ЦЕЛЬ\s*[:—-]+\s*[*_]*\s*(не достигнута|частично|достигнута частично|достигнута)[*_]*\s*[—:.,-]*\s*(.*)$/im;

/** The verdict and its reason; null when the summary does not name one (then the goal is not counted as reached). */
export function goalVerdict(summary: string): { verdict: GoalVerdict; why: string } | null {
  const m = LINE.exec(summary);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const verdict: GoalVerdict = word.startsWith('не') ? 'missed' : word.includes('частично') ? 'partly' : 'reached';
  return { verdict, why: m[2]!.replace(/[*_]+/g, '').trim().slice(0, 300) };
}
