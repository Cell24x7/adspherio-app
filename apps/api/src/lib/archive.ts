/**
 * Minimal readers for the two archive types our data imports download (GEO-01, GEO-02):
 * - ZIP (GeoNames dumps): stored or deflated entries, no encryption, no ZIP64
 * - tar.gz (MaxMind GeoLite2): regular files only
 * Entry names are only matched, never used as file paths, so a crafted archive cannot write files.
 */
import { gunzipSync, inflateRawSync } from 'node:zlib';

const MAX_ENTRY_BYTES = 1024 * 1024 * 1024; // 1 GB

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveError';
  }
}

/** Returns the bytes of the first ZIP entry whose name matches, or null. */
export function readZipEntry(zip: Buffer, match: (name: string) => boolean): Buffer | null {
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveError('Not a ZIP file');
  const entries = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new ArchiveError('Broken ZIP directory');
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const size = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (!match(name)) continue;
    if (size > MAX_ENTRY_BYTES) throw new ArchiveError(`${name} is too large`);
    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new ArchiveError('Broken ZIP entry');
    const start =
      localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const data = zip.subarray(start, start + compressedSize);
    if (method === 0) return Buffer.from(data);
    if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
    throw new ArchiveError(`Unsupported ZIP compression ${method.toString()}`);
  }
  return null;
}

/** Returns the bytes of the first regular file in a .tar.gz whose name matches, or null. */
export function readTarGzEntry(tgz: Buffer, match: (name: string) => boolean): Buffer | null {
  const tar = gunzipSync(tgz, { maxOutputLength: MAX_ENTRY_BYTES });
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) =>
      header.toString('utf8', start, start + length).replace(/\0.*$/s, '');
    const prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1) || '0';
    const dataStart = offset + 512;
    if ((type === '0' || type === '') && match(name))
      return Buffer.from(tar.subarray(dataStart, dataStart + size));
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}
