/**
 * Reading a session's terminal screen (the raw bytes the bridge keeps). Pure, so it is tested.
 *
 * Why: Claude Code opens with «Is this a project you trust?» in the home folder every time (the answer is not kept
 * for the home folder), and the cursor stands on «No, exit». A voice request typed into it with Enter picked
 * «No, exit» and the session closed with code 1. So nothing is typed while that question is on the screen.
 */
// oxlint-disable-next-line eslint/no-control-regex -- matches terminal escape sequences on purpose
const ANSI = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

export const plainScreen = (raw: string): string => raw.replace(ANSI, ' ').replace(/[ \t]+/g, ' ');

/** Is the trust question the last thing on the screen (not answered yet, session not closed)? */
export function trustPending(raw: string): boolean {
  const at = raw.lastIndexOf('trust this folder');
  if (at < 0) return false;
  const after = raw.slice(at);
  if (/сессия закрыта/.test(after)) return false;
  // the question is the last thing only while next to nothing follows it («Enter to confirm · Esc to cancel»); once it
  // is answered the session draws its whole screen after it. (Footers differ between modes, so no marker is trusted.)
  return after.replace(/\s+/g, ' ').trim().length < 400;
}

/**
 * Is the session waiting for a person — a permission question, a choice — at the bottom of its screen? A voice
 * request cannot answer it, so the voice says so and opens the session window instead of waiting in silence.
 */
export function questionPending(plain: string): boolean {
  const tail = plain.slice(-1600);
  return /Do you want to (proceed|make this edit|create|run|allow)|tell Claude what to do differently|Enter to confirm/i.test(tail);
}
