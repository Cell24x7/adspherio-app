/**
 * IP address ranges (FRD-02): blocklist ranges and data-centre ranges, IPv4 and IPv6 (CIDR).
 * Addresses become BigInts; a sorted list of [start, end] answers "is this IP inside?" by binary
 * search.
 */
import { BlockList, isIP } from 'node:net';

function ipv4ToBig(ip: string): bigint {
  return ip.split('.').reduce((acc, part) => (acc << 8n) + BigInt(Number(part)), 0n);
}

function ipv6ToBig(ip: string): bigint {
  let address = ip.toLowerCase();
  // IPv4 tail (::ffff:1.2.3.4)
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (v4) {
    const n = ipv4ToBig(v4[1]!);
    address = address.replace(v4[1]!, `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`);
  }
  const [head = '', tail = ''] = address.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = address.includes('::') ? (tail ? tail.split(':') : []) : [];
  const missing = 8 - headParts.length - tailParts.length;
  const parts = [
    ...headParts,
    ...Array.from({ length: Math.max(0, missing) }, () => '0'),
    ...tailParts,
  ];
  return parts.reduce((acc, part) => (acc << 16n) + BigInt(parseInt(part || '0', 16)), 0n);
}

export interface IpKey {
  family: 4 | 6;
  value: bigint;
}

/** Normalises an address (IPv4-mapped IPv6 counts as IPv4). Null when not an IP. */
export function ipKey(ip: string): IpKey | null {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const address = mapped ? mapped[1]! : ip;
  const family = isIP(address);
  if (family === 4) return { family: 4, value: ipv4ToBig(address) };
  if (family === 6) return { family: 6, value: ipv6ToBig(address) };
  return null;
}

/** [start, end] of a CIDR (or a single address). Null when invalid. */
export function cidrRange(cidr: string): { family: 4 | 6; start: bigint; end: bigint } | null {
  const [address = '', bitsText] = cidr.trim().split('/');
  const key = ipKey(address);
  if (!key) return null;
  const width = key.family === 4 ? 32 : 128;
  const bits = bitsText === undefined ? width : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > width) return null;
  const hostBits = BigInt(width - bits);
  const mask = (1n << hostBits) - 1n;
  const start = key.value & ~mask & ((1n << BigInt(width)) - 1n);
  return { family: key.family, start, end: start | mask };
}

/** Sorted, merged ranges with a fast lookup. */
export class IpRangeSet {
  private readonly ranges: Record<4 | 6, { start: bigint; end: bigint }[]> = { 4: [], 6: [] };

  constructor(cidrs: Iterable<string>) {
    for (const cidr of cidrs) {
      const range = cidrRange(cidr);
      if (range) this.ranges[range.family].push({ start: range.start, end: range.end });
    }
    for (const family of [4, 6] as const) {
      const sorted = this.ranges[family].sort((a, b) =>
        a.start < b.start ? -1 : a.start > b.start ? 1 : 0,
      );
      const merged: { start: bigint; end: bigint }[] = [];
      for (const range of sorted) {
        const last = merged.at(-1);
        if (last && range.start <= last.end + 1n) {
          if (range.end > last.end) last.end = range.end;
        } else merged.push({ ...range });
      }
      this.ranges[family] = merged;
    }
  }

  get size(): number {
    return this.ranges[4].length + this.ranges[6].length;
  }

  has(ip: string): boolean {
    const key = ipKey(ip);
    if (!key) return false;
    const list = this.ranges[key.family];
    let low = 0;
    let high = list.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const range = list[mid]!;
      if (key.value < range.start) high = mid - 1;
      else if (key.value > range.end) low = mid + 1;
      else return true;
    }
    return false;
  }
}

/** Private, loopback and other non-public addresses (local development traffic). */
const PRIVATE = new BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
export function isPrivateIp(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const address = mapped ? mapped[1]! : ip;
  const family = isIP(address);
  return family === 4
    ? PRIVATE.check(address, 'ipv4')
    : family === 6
      ? PRIVATE.check(address, 'ipv6')
      : false;
}
