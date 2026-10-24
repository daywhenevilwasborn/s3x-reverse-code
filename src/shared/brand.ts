/**
 * The working name of the app lives here (and is repeated only in i18n/ru.ts, which imports it).
 * Rename here: window title, tray, readouts, backups and the about screen follow.
 */
export const BRAND = {
  /** Product name shown in the window title, tray and about screen. */
  name: 'S3X REVERSE',
  /** Top-left readout of the shell. */
  readout: 'S3X://REVERSE',
} as const;

/**
 * Folder name of the data directory inside %APPDATA%. It keeps the name of the first release so an
 * existing database, theme and persona stay where they are after the rename.
 */
export const DATA_DIR_NAME = 'S3X DESK';

/** Names that previous releases wrote into backup manifests (still accepted on restore). */
export const LEGACY_BACKUP_APPS = ['S3X DESK'] as const;
