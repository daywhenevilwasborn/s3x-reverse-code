import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline, Readable, type Transform } from 'node:stream';
import { constants, createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { privateAddress, publicLookup } from './public-address';

/** the statuses a Response may not carry a body with */
const NO_BODY = new Set([204, 205, 304]);

const DECODERS: Record<string, () => Transform> = {
  // a server that cuts the last bytes of the stream is read as browsers read it: up to where it stopped
  gzip: () => createGunzip({ finishFlush: constants.Z_SYNC_FLUSH }),
  deflate: () => createInflate({ finishFlush: constants.Z_SYNC_FLUSH }),
  br: () => createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH }),
};

function responseOf(message: http.IncomingMessage): Response {
  const status = message.statusCode ?? 0;
  if (status < 200 || status > 599) throw new Error(`HTTP ${status}`);
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i]!, message.rawHeaders[i + 1]!);
  if (NO_BODY.has(status)) {
    message.resume();
    return new Response(null, { status, headers });
  }
  const decoder = DECODERS[(headers.get('content-encoding') ?? '').trim().toLowerCase()]?.();
  if (decoder) {
    // the length of the packed body says nothing about the text the caller reads
    headers.delete('content-encoding');
    headers.delete('content-length');
    pipeline(message, decoder, () => undefined); // an error reaches the reader through the body itself
  }
  return new Response(Readable.toWeb(decoder ?? message) as ReadableStream<Uint8Array>, { status, headers });
}

/**
 * One GET to the public internet that cannot reach this computer or its network: the address is checked by the socket
 * itself (`publicLookup`), so there is no moment between the check and the connection. A redirect is handed back, not
 * followed: the caller checks where it leads (`openPublic`). The platform's fetch takes no such lookup.
 */
export function publicFetch(url: string, init: Pick<RequestInit, 'headers' | 'signal'> = {}, lookup: LookupFunction = publicLookup): Promise<Response> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const host = target.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && privateAddress(host)) return reject(new Error('private network addresses are closed'));
    const headers = new Headers(init.headers);
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
    const request = (target.protocol === 'https:' ? https : http).request(target, { headers: Object.fromEntries(headers), lookup, ...(init.signal ? { signal: init.signal } : {}) });
    request.on('error', reject);
    request.on('response', (message) => {
      try {
        resolve(responseOf(message));
      } catch (error) {
        message.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.end();
  });
}
