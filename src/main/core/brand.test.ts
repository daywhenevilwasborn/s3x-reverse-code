import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { BRAND } from '@shared/brand';
import { BACKUP_APP, inspectBackup } from './backup';

function backupOf(app: string): Uint8Array {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE schema_version (module TEXT, version INTEGER, name TEXT, applied_at TEXT)');
  const bytes = new Uint8Array(db.serialize());
  db.close();
  return zipSync({ 'manifest.json': strToU8(JSON.stringify({ app, format: 1, version: '0', createdAt: '2026-10-16T00:00:00Z', schema: {} })), 'desk.db': bytes });
}

describe('brand rename', () => {
  it('new backups carry the new name; backups of the first release (S3X DESK) are still restorable', () => {
    expect(BACKUP_APP).toBe(BRAND.name);
    expect(inspectBackup(backupOf(BRAND.name), {}).manifest.app).toBe(BRAND.name);
    expect(inspectBackup(backupOf('S3X DESK'), {}).manifest.app).toBe('S3X DESK');
    expect(() => inspectBackup(backupOf('Something Else'), {})).toThrow(/manifest/);
  });
});
