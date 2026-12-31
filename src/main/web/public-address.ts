import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * What counts as the public internet. Agents and checks read pages of strangers, and a stranger's page (or a redirect, or
 * a name in his DNS) can point at this computer or the router behind it. The rule is written once, here, and asked twice:
 * `assertPublicUrl` before a request, and `publicLookup` at the moment of the connection, because a name may resolve to a
 * public address for the check and to a private one a second later (DNS rebinding).
 */

/** IPv4 ranges that are not the public internet (IANA special-purpose registry). */
const PRIVATE_V4: readonly [net: string, prefix: number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  // 198.18.0.0/15 (benchmarks) is left open on purpose: VPN clients with «fake IP» DNS answer every public name from it
];

/** IPv6 ranges that are not the public internet, and the old tunnels (Teredo, 6to4) that can carry a private IPv4 inside. */
const PRIVATE_V6: readonly [net: string, prefix: number][] = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];

const closed = new BlockList();
for (const [net, prefix] of PRIVATE_V4) {
  closed.addSubnet(net, prefix, 'ipv4'); // an IPv4-mapped address (::ffff:7f00:1) is matched by this rule too
  closed.addSubnet(`64:ff9b::${net}`, 96 + prefix, 'ipv6'); // the same range behind NAT64
}
for (const [net, prefix] of PRIVATE_V6) closed.addSubnet(net, prefix, 'ipv6');

/** A private, loopback, link-local or otherwise non-public address (v4 and v6). Anything that is not an address counts as one. */
export function privateAddress(ip: string): boolean {
  const version = isIP(ip);
  return version === 0 || closed.check(ip, version === 4 ? 'ipv4' : 'ipv6');
}

/** An address written out as this computer or its home network: a stranger's page in a window of ours has no business there. */
export const OWN_NETWORK = /^(?:https?|wss?):\/\/(?:localhost\b|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[(?:::1|f[cd]|fe80))/i;

export type Resolve = (host: string) => Promise<string[]>;

const systemResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** Throws unless the address is public http(s). The host is resolved, so a name pointing to a private address is refused too. */
export async function assertPublicUrl(raw: string, resolve: Resolve = systemResolve): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('not a valid address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http(s) addresses');
  if (u.username || u.password) throw new Error('addresses with a login are not read');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)\.?$/i.test(host)) throw new Error('local addresses are closed');
  const ips = isIP(host) ? [host] : await resolve(host);
  if (ips.length === 0) throw new Error('the host does not resolve');
  if (ips.some(privateAddress)) throw new Error('private network addresses are closed');
  return u;
}

type SystemLookup = (host: string, options: LookupOptions, done: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => void;

/**
 * The `lookup` of a socket: resolves the name for the connection itself and refuses it when any answer is private, so the
 * address that was checked is the address that is connected to. Sockets skip it for a literal IP: `assertPublicUrl` has it.
 */
export function publicLookupWith(system: SystemLookup): LookupFunction {
  return (host, options, done) =>
    system(host, options, (error, address, family) => {
      const found = typeof address === 'string' ? [address] : (address ?? []).map((a) => a.address);
      if (!error && (found.length === 0 || found.some(privateAddress))) {
        return done(Object.assign(new Error('private network addresses are closed'), { code: 'EPRIVATE' }), '');
      }
      done(error, address, family);
    });
}

export const publicLookup: LookupFunction = publicLookupWith(dnsLookup as SystemLookup);
