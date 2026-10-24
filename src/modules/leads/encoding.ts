/**
 * Excel on Windows saves "CSV" in the ANSI code page (cp1250 for Polish, cp1251 for Russian)
 * unless "CSV UTF-8" is chosen. Decode UTF-8 strictly first, then guess the legacy code page.
 */
export function decodeTextFile(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Cyrillic letters in cp1251 live in 0xC0–0xFF; Polish diacritics in cp1250 are spread over 0x8C–0xFF.
    let cyrillicRange = 0;
    let highBytes = 0;
    for (const b of bytes) {
      if (b >= 0x80) highBytes += 1;
      if (b >= 0xc0) cyrillicRange += 1;
    }
    const encoding = highBytes > 0 && cyrillicRange / highBytes > 0.8 ? 'windows-1251' : 'windows-1250';
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      return new TextDecoder('latin1').decode(bytes);
    }
  }
}
