import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  /** Every registered value is replaced by `[secret]` before anything is written. */
  registerSecret(value: string): void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_FILE_BYTES = 1_000_000;

function describe(meta: unknown): string {
  if (meta === undefined) return '';
  if (meta instanceof Error) return ` ${meta.name}: ${meta.message}${meta.stack ? `\n${meta.stack}` : ''}`;
  try {
    return ` ${JSON.stringify(meta)}`;
  } catch {
    return ` ${String(meta)}`;
  }
}

export interface LoggerOptions {
  file?: string;
  level?: LogLevel;
  console?: boolean;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const minLevel = ORDER[options.level ?? 'info'];
  const secrets = new Set<string>();

  const redact = (text: string): string => {
    let out = text;
    for (const secret of secrets) out = out.split(secret).join('[secret]');
    return out;
  };

  const write = (level: LogLevel, message: string, meta?: unknown) => {
    if (ORDER[level] < minLevel) return;
    const line = redact(`${new Date().toISOString()} ${level.toUpperCase()} ${message}${describe(meta)}`);
    if (options.console !== false) {
      (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
    }
    if (options.file) {
      try {
        if (existsSync(options.file) && statSync(options.file).size > MAX_FILE_BYTES) {
          renameSync(options.file, `${options.file}.1`);
        }
        appendFileSync(options.file, `${line}\n`, 'utf8');
      } catch {
        // logging must never crash the app
      }
    }
  };

  return {
    debug: (m, meta) => write('debug', m, meta),
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => write('warn', m, meta),
    error: (m, meta) => write('error', m, meta),
    registerSecret: (value) => {
      if (value.length >= 6) secrets.add(value);
    },
  };
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  registerSecret: () => undefined,
};
