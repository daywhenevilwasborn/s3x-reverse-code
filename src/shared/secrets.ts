import { z } from 'zod';
import { isHttpsUrl } from './text';

/**
 * Secret slots. Values are encrypted with Electron safeStorage in the main process and are never
 * returned to the renderer; the renderer only sees which slots are set.
 */
export const SECRET_KEYS = [
  'assistant.apiKey',
  'discord.webhookUrl',
  'feeds.pollUrl',
  'feeds.pollToken',
  'webhook.secret',
  'site.notifySecret',
] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];
export type SecretStatus = Record<SecretKey, boolean>;

const DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com']);

export function isDiscordWebhookUrl(value: unknown): boolean {
  if (!isHttpsUrl(value)) return false;
  const url = new URL(String(value));
  return DISCORD_HOSTS.has(url.hostname) && /^\/api\/(v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname);
}

const token = z.string().trim().min(1, { message: 'required' }).max(4000).regex(/^\S+$/, { message: 'noSpaces' });

export const SECRET_SCHEMAS: Record<SecretKey, z.ZodType<string>> = {
  'assistant.apiKey': token,
  'discord.webhookUrl': z.string().trim().refine(isDiscordWebhookUrl, { message: 'discordWebhook' }),
  'feeds.pollUrl': z.string().trim().max(2000).refine(isHttpsUrl, { message: 'httpsUrl' }),
  'feeds.pollToken': token,
  'webhook.secret': z.string().trim().min(16, { message: 'secretTooShort' }).max(256).regex(/^\S+$/, { message: 'noSpaces' }),
  'site.notifySecret': token,
};
