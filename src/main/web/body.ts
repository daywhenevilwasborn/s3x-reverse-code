/**
 * The first `max` bytes of an answer. The reading stops there: a stranger's page says nothing honest about its size (no
 * Content-Length, or a small archive that unpacks into gigabytes), and `res.text()` would take all of it into memory.
 */
export async function readCapped(res: Response, max: number): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(), cut: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  if (size > max) void reader.cancel().catch(() => undefined);
  return { bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, max)), cut: size > max };
}

/** The same as text (UTF-8, a broken byte does not throw). */
export async function readCappedText(res: Response, max: number): Promise<string> {
  return new TextDecoder('utf-8', { fatal: false }).decode((await readCapped(res, max)).bytes);
}
