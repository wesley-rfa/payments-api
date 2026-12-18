import { BlockList, isIP, isIPv4 } from 'node:net';
import { MAX_URL_LENGTH } from './webhook-endpoint.js';

/** What may be called, beyond public HTTPS (research R2). Both are refused in production. */
export interface UrlPolicyOptions {
  allowHttp: boolean;
  /** Lower-case host names or IP addresses allowed to be (or resolve to) blocked addresses. */
  allowedPrivateHosts: readonly string[];
}

export type UrlCheck =
  | { ok: true; url: URL }
  | { ok: false; reason: 'invalid' | 'not_allowed'; detail: string };

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::', 96], // IPv4-compatible (deprecated)
  ['64:ff9b::', 96], // NAT64
  ['2001::', 32], // Teredo
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['64:ff9b:1::', 48], // local-use NAT64
  ['::ffff:0:0:0', 96], // SIIT IPv4-translated (::ffff:0:a.b.c.d)
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['ff00::', 8], // multicast
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

/** The IPv4 address inside an IPv4-mapped IPv6 address (`::ffff:a.b.c.d` or `::ffff:7f00:1`). */
function mappedIPv4(address: string): string | null {
  const match = /^::ffff:(.+)$/i.exec(address);
  if (!match) return null;
  const rest = match[1]!;
  if (isIPv4(rest)) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!hex) return null;
  const high = Number.parseInt(hex[1]!, 16);
  const low = Number.parseInt(hex[2]!, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/**
 * Whether an IP address is loopback, private, link-local, reserved or one of
 * the IPv6 forms that can carry such an address. Anything that is not an IP
 * address counts as blocked.
 */
export function isBlockedAddress(address: string): boolean {
  const plain = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(plain);
  if (family === 4) return blocked.check(plain, 'ipv4');
  if (family !== 6) return true;
  const mapped = mappedIPv4(plain);
  if (mapped !== null) return blocked.check(mapped, 'ipv4');
  return blocked.check(plain, 'ipv6');
}

/**
 * The URL's host without IPv6 brackets or a trailing dot (`localhost.` is
 * `localhost`), lower-cased.
 */
export const hostOf = (url: URL): string =>
  url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();

const isLocalName = (host: string) =>
  host === 'localhost' || host.endsWith('.localhost');

/**
 * Checks a webhook URL on registration, update and before each attempt
 * (FR-002). Host names are checked again against DNS answers at delivery.
 */
export function checkUrl(raw: string, options: UrlPolicyOptions): UrlCheck {
  if (raw.length > MAX_URL_LENGTH)
    return { ok: false, reason: 'invalid', detail: 'too long' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid', detail: 'not an absolute URL' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, reason: 'invalid', detail: 'scheme must be https' };
  if (url.username !== '' || url.password !== '')
    return {
      ok: false,
      reason: 'invalid',
      detail: 'credentials are not allowed',
    };
  if (url.hash !== '' || raw.includes('#'))
    return {
      ok: false,
      reason: 'invalid',
      detail: 'fragments are not allowed',
    };
  if (url.protocol === 'http:' && !options.allowHttp)
    return { ok: false, reason: 'not_allowed', detail: 'scheme must be https' };
  const host = hostOf(url);
  if (host === '')
    return { ok: false, reason: 'invalid', detail: 'host is missing' };
  if (options.allowedPrivateHosts.includes(host)) return { ok: true, url };
  if (isIP(host) !== 0 ? isBlockedAddress(host) : isLocalName(host))
    return {
      ok: false,
      reason: 'not_allowed',
      detail: 'private or reserved address',
    };
  return { ok: true, url };
}
