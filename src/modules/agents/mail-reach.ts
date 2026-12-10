import type { AppContext } from '@main/core/context';
import type { SecretKey } from '@shared/secrets';
import type { MailboxId } from './outbox-types';

/**
 * Whether a letter could leave a mailbox from THIS computer at all (09.12, the balance of the office).
 *
 * Passwords are encrypted for the Windows user that saved them (safeStorage, DPAPI): on another machine they read back empty
 * and nothing can be sent. Before this check the writers did not know it: on a second PC they kept writing
 * drafts for mailboxes that could not send, 79 letters stood held and the Eye's Claude was spent on them. A mailbox
 * whose password cannot be read here now takes no drafts and no daily letters work, and says why in one line.
 */
export const NO_PASSWORD_HERE = 'пароль ящика не читается на этом компьютере, письма отсюда не уйдут';

/** The outbox asks every minute, and a password that cannot be decrypted logs a warning each time: an answer is kept for ten minutes. */
const KEEP_MS = 10 * 60_000;
const known = new WeakMap<object, Map<MailboxId, { at: number; ok: boolean }>>();

export const mailPassKey = (id: MailboxId): SecretKey => `mail.pass.${id}` as SecretKey;

export function passwordReadable(ctx: Pick<AppContext, 'secrets' | 'clock'>, id: MailboxId): boolean {
  const now = ctx.clock.now().getTime();
  let boxes = known.get(ctx.secrets);
  if (!boxes) {
    boxes = new Map();
    known.set(ctx.secrets, boxes);
  }
  const hit = boxes.get(id);
  if (hit && now - hit.at >= 0 && now - hit.at < KEEP_MS) return hit.ok;
  const ok = ctx.secrets.get(mailPassKey(id)) !== null;
  boxes.set(id, { at: now, ok });
  return ok;
}

/** A password was saved or cleared: the next question reads the store again instead of the kept answer. */
export function forgetPassword(ctx: Pick<AppContext, 'secrets'>, id: MailboxId): void {
  known.get(ctx.secrets)?.delete(id);
}
