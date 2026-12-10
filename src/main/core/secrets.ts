import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DeskError, zodIssues } from '@shared/ipc';
import { SECRET_KEYS, SECRET_SCHEMAS, type SecretKey, type SecretStatus } from '@shared/secrets';
import type { EventBus } from './events';
import type { Logger } from './logger';

/** Encryption backend: Electron `safeStorage` in the app (DPAPI on Windows), a fake one in tests. */
export interface Cipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

interface SecretsFile {
  version: 1;
  entries: Partial<Record<SecretKey, string>>;
}

const isSecretKey = (key: string): key is SecretKey => (SECRET_KEYS as readonly string[]).includes(key);

/**
 * Secrets live in `secrets.json` in userData as safeStorage ciphertext (base64) — never in SQLite,
 * never in logs, never sent back to the renderer (`status()` only says which slots are set).
 */
export class SecretStore {
  private readonly warned = new Set<string>();
  constructor(
    private readonly file: string,
    private readonly cipher: Cipher,
    private readonly log: Logger,
    private readonly events: EventBus,
  ) {}

  private read(): SecretsFile {
    if (!existsSync(this.file)) return { version: 1, entries: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<SecretsFile>;
      const entries: SecretsFile['entries'] = {};
      for (const [key, value] of Object.entries(parsed.entries ?? {})) {
        if (isSecretKey(key) && typeof value === 'string') entries[key] = value;
      }
      return { version: 1, entries };
    } catch (error) {
      this.log.warn('secrets file unreadable, treating as empty', error);
      return { version: 1, entries: {} };
    }
  }

  private write(data: SecretsFile): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.file);
  }

  available(): boolean {
    return this.cipher.isAvailable();
  }

  status(): SecretStatus {
    const entries = this.read().entries;
    return Object.fromEntries(SECRET_KEYS.map((key) => [key, typeof entries[key] === 'string'])) as SecretStatus;
  }

  set(key: SecretKey, value: string): void {
    const parsed = SECRET_SCHEMAS[key].safeParse(value);
    if (!parsed.success) throw new DeskError('VALIDATION', 'invalid secret', zodIssues(parsed.error).map((i) => ({ ...i, path: key })));
    if (!this.cipher.isAvailable()) {
      throw new DeskError('UNAVAILABLE', 'OS-level encryption (safeStorage) is not available; secrets are not stored in plain text');
    }
    const data = this.read();
    data.entries[key] = this.cipher.encrypt(parsed.data).toString('base64');
    this.write(data);
    this.log.registerSecret(parsed.data);
    this.log.info(`secret "${key}" updated`);
    this.events.publish('secrets:changed', { key });
  }

  clear(key: SecretKey): void {
    const data = this.read();
    if (!(key in data.entries)) return;
    delete data.entries[key];
    this.write(data);
    this.log.info(`secret "${key}" cleared`);
    this.events.publish('secrets:changed', { key });
  }

  /** Main-process only. Never expose through IPC. */
  get(key: SecretKey): string | null {
    const encoded = this.read().entries[key];
    if (!encoded) return null;
    try {
      const value = this.cipher.decrypt(Buffer.from(encoded, 'base64'));
      this.log.registerSecret(value);
      return value;
    } catch (error) {
      // one line per key and stored value: on another computer every module asks again each round (09.12, the second
      // PC: ~460 lines an hour of the same «could not be decrypted»); a new value saved for the key is tried afresh
      const seen = `${key}\u0000${encoded}`;
      if (!this.warned.has(seen)) {
        this.warned.add(seen);
        this.log.warn(`secret "${key}" could not be decrypted (different Windows user or machine?); not repeated for this value`, error);
      }
      return null;
    }
  }
}

/** Reversible stand-in for tests and the eval runner. Not encryption. */
export const fakeCipher: Cipher = {
  isAvailable: () => true,
  encrypt: (plain) => Buffer.from(`fake:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
  decrypt: (data) => Buffer.from(data.toString('utf8').replace(/^fake:/, ''), 'base64').toString('utf8'),
};
