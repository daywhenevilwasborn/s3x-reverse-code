import vm from 'node:vm';

/** A page was given its time and was still not read: nothing it says is known, so nothing may be said about it. */
export class TooLongToRead extends Error {
  constructor(ms: number) {
    super(`the page could not be taken apart in ${ms / 1000} s`);
    this.name = 'TooLongToRead';
  }
}

const slot: { job: (() => unknown) | undefined } = { job: undefined };
const call = new vm.Script('slot.job()');
const room = vm.createContext({ slot });

/**
 * Runs the reading of a stranger's page with a hard stop. Pages are taken apart by regular expressions in the main
 * process, and a page can be built so that an innocent one runs for minutes (300 KB of «<») or for ever, and the whole
 * app stands still. No review finds every such expression; the engine's own stop ends any of them. One call costs 0.1 ms.
 * This is a clock, not a sandbox: the job is our own code, only the text it reads is foreign.
 */
export function withinTime<T>(job: () => T, ms = 3000): T {
  const outer = slot.job;
  slot.job = job;
  try {
    return call.runInContext(room, { timeout: ms }) as T;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new TooLongToRead(ms);
    throw error;
  } finally {
    slot.job = outer;
  }
}
