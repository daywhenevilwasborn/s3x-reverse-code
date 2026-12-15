// The SMTP transport the outbox sends through: nodemailer in the app, a fake that tests plug in.
import nodemailer from 'nodemailer';

export interface Mailer {
  sendMail(message: { from: string; to: string; subject: string; text: string; headers?: Record<string, string> }): Promise<unknown>;
  verify(): Promise<unknown>;
}

export interface MailerConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

export type MailerFactory = (cfg: MailerConfig) => Mailer;

const defaultFactory: MailerFactory = (cfg) =>
  nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    // Proton Bridge talks from localhost with its own certificate
    ...(cfg.host === '127.0.0.1' || cfg.host === 'localhost' ? { tls: { rejectUnauthorized: false } } : {}),
  }) as unknown as Mailer;

let factory: MailerFactory = defaultFactory;

/** Tests plug a fake mailer in here. */
export function setMailerFactory(f: MailerFactory | null): void {
  factory = f ?? defaultFactory;
}

/** A transport for one mailbox, from the factory in use. */
export const mailerFor = (cfg: MailerConfig): Mailer => factory(cfg);
