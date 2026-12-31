import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** What the section keeps next to the database: world lists and map tiles. All of it can be fetched again, so it is in no backup. */
export interface Stored {
  bytes: Buffer;
  /** when it was written, ms */
  at: number;
}

export async function readStored(path: string): Promise<Stored | null> {
  try {
    const [bytes, info] = await Promise.all([readFile(path), stat(path)]);
    return { bytes, at: Math.round(info.mtimeMs) };
  } catch {
    return null;
  }
}

/** Written beside and moved into place: a half-written file is never read. `at` = the moment it was read from its source, ms. */
export async function writeStored(path: string, bytes: Uint8Array | string, at: number): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(tmp, bytes);
    await utimes(tmp, at / 1000, at / 1000);
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
