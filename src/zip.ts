import { Inflate, inflateSync } from 'fflate';

/** Larger than any real recording; stops a crafted file from exhausting memory. */
export const MAX_ROUTE_BYTES = 256 * 2 ** 20;

const MAX_INNER_ZIP_BYTES = 4 * 2 ** 30;

export interface ZipEntry {
  name: string;
  read(): Promise<Uint8Array>;
  /** Unpacks without holding the whole file in memory, for zips inside zips. */
  blob(): Promise<Blob>;
}

/**
 * Lists a zip by reading only its directory, so a multi-gigabyte Strava export
 * is never loaded into memory in full.
 */
export async function openZip(blob: Blob): Promise<ZipEntry[]> {
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await view(blob, tailStart, blob.size);
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This zip file is damaged or incomplete');

  let count = tail.getUint16(end + 10, true);
  let dirSize = tail.getUint32(end + 12, true);
  let dirStart = tail.getUint32(end + 16, true);
  if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || tail.getUint32(locator, true) !== 0x07064b50) {
      throw new Error('This zip file is damaged or incomplete');
    }
    const at = Number(tail.getBigUint64(locator + 8, true));
    const end64 = await view(blob, at, at + 56);
    count = Number(end64.getBigUint64(32, true));
    dirSize = Number(end64.getBigUint64(40, true));
    dirStart = Number(end64.getBigUint64(48, true));
  }

  const dir = await view(blob, dirStart, dirStart + dirSize);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (dir.getUint32(p, true) !== 0x02014b50) throw new Error('This zip file is damaged');
    const method = dir.getUint16(p + 10, true);
    let packed = dir.getUint32(p + 20, true);
    let size = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    let offset = dir.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, nameLen));

    let x = p + 46 + nameLen;
    const extraEnd = x + extraLen;
    while (x + 4 <= extraEnd) {
      const id = dir.getUint16(x, true);
      const len = dir.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xffffffff) { size = Number(dir.getBigUint64(q, true)); q += 8; }
        if (packed === 0xffffffff) { packed = Number(dir.getBigUint64(q, true)); q += 8; }
        if (offset === 0xffffffff) offset = Number(dir.getBigUint64(q, true));
      }
      x += 4 + len;
    }
    p = extraEnd + commentLen;
    if (name.endsWith('/')) continue;

    const packedBlob = async () => {
      const local = await view(blob, offset, offset + 30);
      const start = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
      return blob.slice(start, start + packed);
    };
    const unsupported = () => new Error(`${name} uses an unsupported zip compression`);

    entries.push({
      name,
      async blob() {
        const data = await packedBlob();
        if (method === 0) return data;
        if (size > MAX_INNER_ZIP_BYTES) throw new Error('The file is too large');
        if (method === 8) return inflateBlob(data, size);
        throw unsupported();
      },
      async read() {
        if (Math.max(size, packed) > MAX_ROUTE_BYTES) throw new Error('The file is too large');
        const data = new Uint8Array(await (await packedBlob()).arrayBuffer());
        if (method === 0) return data;
        if (method === 8) return inflateSync(data, { out: new Uint8Array(size) });
        throw unsupported();
      },
    });
  }
  return entries;
}

const CHUNK = 2 ** 20;

async function inflateBlob(data: Blob, size: number): Promise<Blob> {
  const parts: Blob[] = [];
  let total = 0;
  const inflate = new Inflate((out) => {
    total += out.length;
    if (total > size) throw new Error('This zip file is damaged');
    parts.push(new Blob([out as BlobPart]));
  });
  for (let at = 0; at < data.size; at += CHUNK) {
    const piece = new Uint8Array(await data.slice(at, at + CHUNK).arrayBuffer());
    inflate.push(piece, at + CHUNK >= data.size);
  }
  return new Blob(parts);
}

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}
