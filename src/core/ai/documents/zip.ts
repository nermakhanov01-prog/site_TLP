import { DocumentError } from "./errors";

const MAX_ZIP_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2_000;

/**
 * Sums declared uncompressed sizes from the ZIP central directory so a "zip bomb"
 * (DOCX, XLSX, ODT, ...) is rejected before it is inflated.
 */
export function assertSafeZip(buf: Buffer): void {
  const minEocd = 22;
  if (buf.length < minEocd) throw new DocumentError("corrupt");

  let eocd = -1;
  const lowest = Math.max(0, buf.length - (minEocd + 0xffff));
  for (let i = buf.length - minEocd; i >= lowest; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new DocumentError("corrupt");

  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) {
    throw new DocumentError("unsupported");
  }
  if (entries > MAX_ZIP_ENTRIES) throw new DocumentError("too_large");

  let offset = cdOffset;
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new DocumentError("corrupt");
    }
    const uncompressed = buf.readUInt32LE(offset + 24);
    if (uncompressed === 0xffffffff) throw new DocumentError("unsupported");
    total += uncompressed;
    if (total > MAX_ZIP_UNCOMPRESSED_BYTES) throw new DocumentError("too_large");
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    offset += 46 + nameLen + extraLen + commentLen;
  }
}

export function isZip(buf: Buffer): boolean {
  return (
    buf.length > 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}
