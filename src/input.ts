import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import { createInflateRaw, crc32, inflateRawSync } from 'node:zlib';
import type { Readable, Transform } from 'node:stream';

const WINDOW = 1024 * 1024;
const MAX_HEADER = 256 * 1024;
const FAST_LIMIT = 2 * 1024 * 1024;
export type ChunkConsumer = (bytes: Buffer, offset: number, inner: number) => void;
export type Checkpoint = (read: number) => Promise<void> | undefined;

// Reuse one compressed input window. Never keep an archive-sized Buffer.
class Window {
  private storage = Buffer.allocUnsafe(WINDOW);
  private start = -1;
  private end = -1;
  constructor(
    readonly fd: number,
    readonly size: number,
  ) {}
  at(pos: number, need = 1) {
    if (pos < this.start || pos + need > this.end) {
      this.start = this.end = pos;
      const end = Math.min(pos + this.storage.length, this.size);
      while (this.end < end) {
        const n = readSync(this.fd, this.storage, this.end - pos, end - this.end, this.end);
        if (!n) throw new Error('The archive changed during the scan.');
        this.end += n;
      }
    }
    return this.storage.subarray(pos - this.start, this.end - this.start);
  }
}

export function gzipHeader(buf: Buffer): number {
  if (buf.length < 10 || buf[0] !== 31 || buf[1] !== 139 || buf[2] !== 8 || buf[3] & 224)
    throw new Error('Invalid gzip header.');
  const flags = buf[3];
  let n = 10;
  if (flags & 4) {
    if (n + 2 > buf.length) throw new Error('Incomplete gzip extra field.');
    n += buf.readUInt16LE(n) + 2;
  }
  for (const flag of [8, 16]) {
    if (flags & flag) {
      const e = buf.indexOf(0, n);
      if (e < 0) throw new Error('Unterminated gzip file name or comment.');
      n = e + 1;
    }
  }
  if (flags & 2) {
    if (n + 2 > buf.length || buf.readUInt16LE(n) !== (crc32(buf.subarray(0, n)) & 65535))
      throw new Error('Invalid gzip header checksum.');
    n += 2;
  }
  if (n > MAX_HEADER || n >= buf.length) throw new Error('Oversized or incomplete gzip header.');
  return n;
}

function checkTrailer(data: Buffer, crc: number, size: number) {
  if (data.length < 8) throw new Error('Incomplete gzip trailer.');
  if (data.readUInt32LE(0) !== crc || data.readUInt32LE(4) !== size >>> 0)
    throw new Error('Invalid gzip CRC or member size.');
}

// Propagate source errors to the consumer and close all streams on early exit.
export async function* transformStream(source: Readable, codec: Transform): AsyncGenerator<Buffer> {
  source.on('error', (e) => codec.destroy(e));
  source.pipe(codec);
  try {
    for await (const c of codec) yield c as Buffer;
  } finally {
    source.unpipe(codec);
    source.destroy();
    codec.destroy();
  }
}

async function streamMember(
  file: string,
  start: number,
  offset: number,
  consume: ChunkConsumer,
  check: Checkpoint,
) {
  const codec = createInflateRaw({ chunkSize: 128 * 1024 });
  const source = createReadStream(file, { start, highWaterMark: 128 * 1024 });
  let n = 0,
    crc = 0;
  // InflateRaw stops at the first deflate boundary. bytesWritten excludes trailing input.
  // Output can end before the source EOF. Destroy source on that event, not the codec.
  source.on('error', (e) => codec.destroy(e));
  source.pipe(codec);
  try {
    for await (const chunk of codec) {
      const data = chunk as Buffer;
      crc = crc32(data, crc);
      consume(data, offset, n);
      n += data.length;
      const pending = check(start + codec.bytesWritten);
      if (pending) await pending;
    }
    return { crc, n, end: start + codec.bytesWritten };
  } finally {
    source.unpipe(codec);
    source.destroy();
    codec.destroy();
  }
}
function fastInflate(data: Buffer) {
  try {
    const result = inflateRawSync(data, {
      info: true,
      maxOutputLength: FAST_LIMIT,
      chunkSize: 32768,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    return { data: result.buffer, used: result.engine.bytesWritten };
  } catch (e) {
    if (['Z_BUF_ERROR', 'ERR_BUFFER_TOO_LARGE'].includes((e as NodeJS.ErrnoException).code || ''))
      return null;
    throw e;
  }
}

export async function scanFile(
  file: string,
  size: number,
  gzip: boolean,
  consume: ChunkConsumer,
  check: Checkpoint,
  onStreamStart?: () => void,
  onStreamFail?: () => void,
) {
  const fd = openSync(file, 'r');
  const win = new Window(fd, size);
  let pos = 0;
  try {
    while (pos < size) {
      if (!gzip) {
        const data = win.at(pos);
        consume(data, pos, 0);
        pos += data.length;
      } else {
        let data = win.at(pos, Math.min(8192, size - pos));
        if (data[0] === 0 && pos > 0) {
          let i = 0;
          while (i < data.length && data[i] === 0) i++;
          pos += i;
          continue;
        }
        let header: number;
        try {
          header = gzipHeader(data);
        } catch (e) {
          if (data.length >= MAX_HEADER || data.length === size - pos) throw e;
          data = win.at(pos, MAX_HEADER + 1);
          header = gzipHeader(data);
        }
        let result = fastInflate(data.subarray(header));
        if (!result && data.length < WINDOW && data.length < size - pos) {
          data = win.at(pos, WINDOW);
          result = fastInflate(data.subarray(header));
        }
        if (result) {
          const end = pos + header + result.used;
          checkTrailer(win.at(end, 8), crc32(result.data), result.data.length);
          consume(result.data, pos, 0);
          pos = end + 8;
        } else {
          onStreamStart?.();
          try {
            const large = await streamMember(file, pos + header, pos, consume, check);
            checkTrailer(win.at(large.end, 8), large.crc, large.n);
            pos = large.end + 8;
          } catch (e) {
            onStreamFail?.();
            throw e;
          }
        }
      }
      const pending = check(pos);
      if (pending) await pending;
    }
  } catch (e) {
    throw new Error('At file byte ' + pos + ': ' + (e instanceof Error ? e.message : String(e)));
  } finally {
    closeSync(fd);
  }
}

// A regular gunzip stream may validate the next member before delivering
// the last bytes of this record. Stop at each deflate boundary instead.
async function* members(file: string, offset: number, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    let headerWindow = Buffer.allocUnsafe(4096);
    while (offset < size) {
      if (signal?.aborted) throw new Error('Cancelled.');
      const loadHeader = () =>
        headerWindow.subarray(0, readSync(fd, headerWindow, 0, headerWindow.length, offset));
      let b = loadHeader();
      if (!b.length) break;
      if (b[0] === 0) {
        let i = 0;
        while (i < b.length && !b[i]) i++;
        offset += i;
        continue;
      }
      let header: number;
      try {
        header = gzipHeader(b);
      } catch (e) {
        if (b.length < 4096 || headerWindow.length > MAX_HEADER) throw e;
        headerWindow = Buffer.allocUnsafe(MAX_HEADER + 1);
        b = loadHeader();
        header = gzipHeader(b);
      }
      const start = offset + header;
      const input = createReadStream(file, { start, highWaterMark: 65536, signal });
      const codec = createInflateRaw({ chunkSize: 65536 });
      yield* transformStream(input, codec);
      offset = start + codec.bytesWritten + 8;
    }
  } finally {
    closeSync(fd);
  }
}

export async function* readRange(
  file: string,
  gzip: boolean,
  offset: number,
  skip: number,
  take: number,
  signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  if (!take) return;
  const stream = gzip
    ? members(file, offset, signal)
    : createReadStream(file, {
        start: offset + skip,
        end: offset + skip + take - 1,
        highWaterMark: 65536,
        signal,
      });
  let remaining = take;
  if (!gzip) skip = 0;
  for await (const c of stream) {
    if (signal?.aborted) throw new Error('Cancelled.');
    let b = c as Buffer;
    if (skip >= b.length) {
      skip -= b.length;
      continue;
    }
    if (skip) {
      b = b.subarray(skip);
      skip = 0;
    }
    if (b.length > remaining) b = b.subarray(0, remaining);
    remaining -= b.length;
    yield b;
    if (!remaining) return;
  }
  if (remaining > 0) throw new Error('The requested record is incomplete. Rebuild the index.');
}

export async function collect(
  stream: AsyncIterable<Buffer>,
  limit: number,
): Promise<{ data: Buffer; clipped: boolean }> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    if (n + c.length > limit) {
      parts.push(c.subarray(0, limit - n));
      return { data: Buffer.concat(parts), clipped: true };
    }
    parts.push(c);
    n += c.length;
  }
  return { data: Buffer.concat(parts, n), clipped: false };
}
