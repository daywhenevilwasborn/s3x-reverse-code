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
  'agents.key.1',
  'agents.key.2',
  'agents.key.3',
  'agents.key.4',
  'agents.key.5',
  'agents.key.6',
  'agents.key.7',
  'agents.key.8',
  'agents.key.9',
  'agents.key.10',
  'agents.key.11',
  'agents.key.12',
  'agents.key.13',
  'agents.key.14',
  'agents.key.15',
  'agents.key.16',
  'agents.key.17',
  'agents.key.18',
  'agents.key.19',
  'agents.key.20',
  'agents.key.21',
  'agents.key.22',
  'agents.key.23',
  'agents.key.24',
  'pulse.aisstream',
  'pulse.helius',
  'mail.pass.us',
  'mail.pass.pl',
  'mail.pass.us.2',
  'mail.pass.us.3',
  'mail.pass.us.4',
  'mail.pass.pl.2',
  'mail.pass.pl.3',
  'mail.pass.pl.4',
  'team.dbToken',
  'pagespeed.key',
  'companieshouse.key',
  'etsy.key',
  'calldesk.secret',
  'reddit.app',
  'portfolio.secret',
  'telegram.token',
  'sunbiz.pass',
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
  'pagespeed.key': token,
  'companieshouse.key': token,
  'etsy.key': token,
  // the online caller's desk (Cloudflare secret DESK_SECRET): the same value in both places
  'calldesk.secret': z.string().trim().min(24, { message: 'secretTooShort' }).max(256).regex(/^\S+$/, { message: 'noSpaces' }),
  // the portfolio's visit counter (Cloudflare secret VISITS_SECRET): the same value in both places
  'portfolio.secret': z.string().trim().min(24, { message: 'secretTooShort' }).max(256).regex(/^\S+$/, { message: 'noSpaces' }),
  // the Eye's own bot (@BotFather → /newbot): «123456789:AA…»; only its owner's phone is listened to
  'telegram.token': z.string().trim().max(100).regex(/^\d{6,12}:[\w-]{30,60}$/, { message: 'telegramToken' }),
  // a Reddit «script» or «web» app: client_id:secret (app-only, read-only access to public posts)
  'reddit.app': z.string().trim().max(200).regex(/^[\w-]{10,40}:[\w-]{10,60}$/, { message: 'redditApp' }),
  'agents.key.1': token,
  'agents.key.2': token,
  'agents.key.3': token,
  'agents.key.4': token,
  'agents.key.5': token,
  'agents.key.6': token,
  'agents.key.7': token,
  'agents.key.8': token,
  'agents.key.9': token,
  'agents.key.10': token,
  'agents.key.11': token,
  'agents.key.12': token,
  'agents.key.13': token,
  'agents.key.14': token,
  'agents.key.15': token,
  'agents.key.16': token,
  'agents.key.17': token,
  'agents.key.18': token,
  'agents.key.19': token,
  'agents.key.20': token,
  'agents.key.21': token,
  'agents.key.22': token,
  'agents.key.23': token,
  'agents.key.24': token,
  'pulse.aisstream': token,
  'pulse.helius': token,
  'sunbiz.pass': token,
  // app passwords are often written with spaces
  'mail.pass.us': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.pl': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.us.2': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.us.3': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.us.4': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.pl.2': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.pl.3': z.string().trim().min(1, { message: 'required' }).max(500),
  'mail.pass.pl.4': z.string().trim().min(1, { message: 'required' }).max(500),
  // the shared team database token (Turso): a long JWT, no spaces
  'team.dbToken': z.string().trim().min(20, { message: 'secretTooShort' }).max(4000).regex(/^\S+$/, { message: 'noSpaces' }),
};
