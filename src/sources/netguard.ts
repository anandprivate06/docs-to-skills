import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { isIP } from "node:net";

/**
 * SSRF protection: classify IP addresses that must not be fetched unless the user opts in
 * (loopback, RFC 1918 private, link-local incl. cloud metadata 169.254.169.254, CGNAT,
 * unique-local IPv6, unspecified and multicast).
 */

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const v = Number(p);
    if (v > 255) return undefined;
    n = n * 256 + v;
  }
  return n;
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8], // "this" network / unspecified
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT (RFC 6598)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

function inV4Block(n: number, base: string, bits: number): boolean {
  const b = ipv4ToInt(base) as number;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((n & mask) >>> 0) === ((b & mask) >>> 0);
}

/** Expand an IPv6 address to 8 hextets (handles `::` and an embedded IPv4 tail). */
function ipv6Hextets(ip: string): number[] | undefined {
  let addr = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] as string;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4) {
    const n = ipv4ToInt(v4[1] as string);
    if (n === undefined) return undefined;
    addr = addr.slice(0, -(v4[1] as string).length) + `${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = addr.split("::") as [string, string | undefined];
  if (addr.split("::").length > 2) return undefined;
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const missing = 8 - h.length - t.length;
  if (tail === undefined ? h.length !== 8 : missing < 1) return undefined;
  const all = [...h, ...Array(tail === undefined ? 0 : missing).fill("0"), ...t];
  const nums = all.map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN));
  return nums.some((x) => Number.isNaN(x)) ? undefined : nums;
}

export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip.replace(/^\[|\]$/g, ""));
  if (family === 4) {
    const n = ipv4ToInt(ip) as number;
    return V4_BLOCKS.some(([base, bits]) => inV4Block(n, base, bits));
  }
  if (family === 6) {
    const h = ipv6Hextets(ip);
    if (!h) return true;
    const [a, b, c, d, e, f, g, last] = h as [number, number, number, number, number, number, number, number];
    const zeroPrefix = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
    if (zeroPrefix && f === 0 && g === 0 && (last === 0 || last === 1)) return true; // :: and ::1
    if (zeroPrefix && (f === 0xffff || f === 0)) {
      // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
      return isBlockedAddress(`${g >> 8}.${g & 0xff}.${last >> 8}.${last & 0xff}`);
    }
    if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((a & 0xff00) === 0xff00) return true; // multicast
    if (a === 0x64 && b === 0xff9b) return isBlockedAddress(`${g >> 8}.${g & 0xff}.${last >> 8}.${last & 0xff}`); // NAT64
    return false;
  }
  return false;
}

export class BlockedAddressError extends Error {
  override name = "BlockedAddressError";
  readonly code = "EBLOCKED";
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

export type AddressPredicate = (ip: string) => boolean;

/**
 * Build a `lookup` for http.request that rejects blocked addresses at connect time.
 * Checking the address actually connected to (rather than a separate pre-resolution) avoids DNS-rebinding races.
 */
export function createGuardedLookup(isBlocked: AddressPredicate = isBlockedAddress) {
  return function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, options.all ? [] : "", undefined);
      const list = addresses as LookupAddress[];
      const blocked = list.find((a) => isBlocked(a.address));
      if (blocked || list.length === 0) {
        return callback(
          new BlockedAddressError(
            `refusing to connect to private/loopback/link-local address ${blocked?.address ?? "(none)"} for ${hostname} (use --allow-private / http.allowPrivateNetwork to permit)`,
          ),
          options.all ? [] : "",
          undefined,
        );
      }
      if (options.all) return callback(null, list);
      const first = list[0] as LookupAddress;
      return callback(null, first.address, first.family);
    });
  };
}

export const guardedLookup = createGuardedLookup();

/** Check an IP-literal host (or localhost) up front: lookup is not called for literals. Returns an error message or undefined. */
export function checkLiteralHost(hostname: string, isBlocked: AddressPredicate = isBlockedAddress): string | undefined {
  const h = hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(h) ? h : h === "localhost" || h.endsWith(".localhost") ? "127.0.0.1" : undefined;
  if (literal && isBlocked(literal)) {
    return `refusing to fetch private/loopback/link-local address ${h} (use --allow-private / http.allowPrivateNetwork to permit)`;
  }
  return undefined;
}
