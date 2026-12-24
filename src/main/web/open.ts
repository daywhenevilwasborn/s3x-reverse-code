import type { HttpFetch } from '@main/core/context';
import { assertPublicUrl, type Resolve } from './public-address';

const MAX_HOPS = 5;

/**
 * Opens a stranger's address: the first one and every redirect must lead to the public internet. The one way to read an
 * address that came from a page, a model or a map, so that nobody can use the app to look into the owner's own network.
 */
export async function openPublic(http: HttpFetch, raw: string, headers: Record<string, string>, resolve?: Resolve): Promise<{ res: Response; url: string }> {
  let current = await assertPublicUrl(raw, resolve);
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const res = await http(current.toString(), { redirect: 'manual', publicOnly: true, headers, signal: AbortSignal.timeout(12_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { res, url: current.toString() };
    }
    void res.body?.cancel().catch(() => undefined);
    current = await assertPublicUrl(new URL(next, current).toString(), resolve);
  }
  throw new Error('too many redirects');
}
