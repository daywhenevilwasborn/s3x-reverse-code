import { defineContract, mutation, NoInput, query } from '@shared/ipc';

export interface TelegramState {
  /** the bot's token is in the secrets */
  configured: boolean;
  /** a phone is paired: only its chat is listened to */
  paired: boolean;
  /** the bot's @name, once Telegram told it */
  bot: string;
  /** the long poll is running */
  polling: boolean;
  lastAt: string | null;
  lastError: string;
  /** a pairing code waiting to be sent to the bot (shown once, never stored in the clear) */
  pairing: { code: string; until: string; link: string } | null;
}

export const telegramContract = defineContract('telegram', {
  state: query(NoInput).returns<TelegramState>(),
  /** a fresh one-time code for 10 minutes: send it to the bot from the phone to pair it */
  pairStart: mutation(NoInput).returns<TelegramState>(),
  unpair: mutation(NoInput).returns<TelegramState>(),
  /** one message to the paired phone, to see that the line works */
  test: mutation(NoInput).returns<{ ok: boolean; error: string }>(),
});
