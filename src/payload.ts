import { createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from 'node:zlib';
import { Readable } from 'node:stream';
import { collect, readRange, transformStream } from './input';
import { MAX_HEADER, httpPart, parseHeaders } from './warc';
import { errorText, type Preview, type RecordRow } from './types';

export async function* unchunk(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let pending = Buffer.alloc(0);
  let left = 0,
    terminator = false;
  for await (const chunk of source) {
    let c = chunk;
    while (c.length) {
      if (left > 0) {
        const n = Math.min(left, c.length);
        yield c.subarray(0, n);
        c = c.subarray(n);
        left -= n;
        if (!left) terminator = true;
      } else {
        const i = c.indexOf(10);
        const part = i < 0 ? c : c.subarray(0, i);
        if (part.length + pending.length > 8192) throw new Error('Oversized HTTP chunk header.');
        pending = Buffer.concat([pending, part]);
        if (i < 0) break;
        const line = pending.toString('ascii').trim();
        pending = Buffer.alloc(0);
        c = c.subarray(i + 1);
        if (terminator) {
          if (line) throw new Error('Invalid HTTP chunk terminator.');
          terminator = false;
          continue;
        }
        const size = line.split(';')[0].trim();
        if (!/^[a-f0-9]+$/i.test(size) || !Number.isSafeInteger(parseInt(size, 16)))
          throw new Error('Invalid HTTP chunk size.');
        left = parseInt(size, 16);
        if (!left) return;
      }
    }
  }
  throw new Error('Truncated chunked HTTP body.');
}

async function* decodeDeflate(stream: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const iter = stream[Symbol.asyncIterator]();
  const first: Buffer[] = [];
  try {
    let n = 0;
    while (n < 2) {
      const part = await iter.next();
      if (part.done) break;
      first.push(part.value);
      n += part.value.length;
    }
    const head = Buffer.concat(first);
    const wrapped = head.length >= 2 && (head[0] & 15) === 8 && head.readUInt16BE(0) % 31 === 0;
    async function* all() {
      yield head;
      while (true) {
        const value = await iter.next();
        if (value.done) return;
        yield value.value;
      }
    }
    yield* transformStream(
      Readable.from(all(), { objectMode: false }),
      wrapped ? createInflate() : createInflateRaw(),
    );
  } finally {
    await iter.return?.();
  }
}

function decode(stream: AsyncIterable<Buffer>, encoding: string) {
  const chain = encoding
    .split(',')
    .map((s) => s.toLowerCase().trim())
    .filter(Boolean)
    .reverse();
  if (chain.length > 4) throw new Error('Too many HTTP content encodings.');
  for (const codec of chain) {
    if (codec === 'identity') continue;
    if (codec === 'chunked') {
      stream = unchunk(stream);
      continue;
    }
    if (codec === 'deflate') {
      stream = decodeDeflate(stream);
      continue;
    }
    const decoder =
      codec === 'gzip' || codec === 'x-gzip'
        ? createGunzip()
        : codec === 'br'
          ? createBrotliDecompress()
          : null;
    if (!decoder) throw new Error('Unsupported HTTP content encoding: ' + codec.slice(0, 80));
    stream = transformStream(Readable.from(stream, { objectMode: false }), decoder);
  }
  return stream;
}
interface Source {
  warc: string;
  http: ReturnType<typeof httpPart>;
  charset: string;
  raw: AsyncIterable<Buffer>;
  close: () => Promise<void>;
}
async function openRecord(
  file: string,
  gzip: boolean,
  row: RecordRow,
  signal?: AbortSignal,
): Promise<Source> {
  const iter = readRange(file, gzip, row.offset, row.innerOffset, row.headerBytes + row.length, signal);
  const close = async () => {
    await iter.return(undefined);
  };
  try {
    const chunks: Buffer[] = [];
    const need = row.headerBytes + Math.min(row.length, MAX_HEADER);
    let n = 0;
    while (n < need) {
      const part = await iter.next();
      if (part.done) break;
      chunks.push(part.value);
      n += part.value.length;
    }
    const buf = Buffer.concat(chunks);
    const warc = buf.subarray(0, row.headerBytes).toString('utf8').trimEnd();
    const h = parseHeaders(warc);
    if (
      !warc.startsWith('WARC/') ||
      h.get('warc-record-id') !== row.rid ||
      Number(h.get('content-length')) !== row.length
    )
      throw new Error('Record changed. Rebuild the index.');
    const block = buf.subarray(row.headerBytes);
    const http = httpPart(block, h.get('content-type'), row.kind);
    const charset =
      (http.get('content-type') || h.get('content-type')).match(
        /charset\s*=\s*["']?([a-z0-9_.:-]+)/i,
      )?.[1] || h.get('warc-identified-content-charset');
    async function* raw() {
      if (block.length > http.size) yield block.subarray(http.size);
      yield* iter;
    }
    return { warc, http, charset, raw: raw(), close };
  } catch (e) {
    await close();
    throw e;
  }
}

function decoded(src: Source, row: RecordRow) {
  if (src.http.incomplete) throw new Error('Missing HTTP header terminator within 128 KiB.');
  if (row.length === src.http.size) return src.raw;
  const transfer = src.http.get('transfer-encoding');
  const content = src.http.get('content-encoding');
  return decode(decode(src.raw, transfer), content);
}

export async function* payloadStream(file: string, gzip: boolean, row: RecordRow, signal?: AbortSignal) {
  const src = await openRecord(file, gzip, row, signal);
  try {
    yield* decoded(src, row);
  } finally {
    await src.close();
  }
}
export async function* recordStream(file: string, gzip: boolean, row: RecordRow, signal?: AbortSignal) {
  yield* readRange(file, gzip, row.offset, row.innerOffset, row.headerBytes + row.length, signal);
  yield Buffer.from('\r\n\r\n');
}

function textView(bytes: Buffer, mime: string, suggested: string) {
  const sample = bytes.subarray(0, 4096);
  const isText =
    /^(text\/|message\/)|(?:json|xml|javascript|ecmascript|yaml|warc-fields|x-www-form-urlencoded)/i.test(
      mime,
    );
  const bom =
    sample[0] === 255 && sample[1] === 254
      ? 'utf-16le'
      : sample[0] === 254 && sample[1] === 255
        ? 'utf-16be'
        : sample[0] === 239 && sample[1] === 187 && sample[2] === 191
          ? 'utf-8'
          : '';
  const charset =
    bom ||
    suggested ||
    sample.toString('latin1').match(/<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([a-z0-9_.:-]+)/i)?.[1] ||
    'utf-8';
  const binary =
    bytes.length > 0 &&
    !/^utf-16/i.test(charset) &&
    (sample.includes(0) ||
      (!isText &&
        (/^(image|audio|video|font)\//.test(mime) ||
          /pdf|zip|octet-stream/.test(mime) ||
          sample.filter((c) => c < 8 || (c >= 14 && c < 32)).length > sample.length * 0.02)));
  if (binary) {
    const lines: string[] = [];
    for (let i = 0; i < Math.min(4096, bytes.length); i += 16) {
      const b = bytes.subarray(i, i + 16);
      lines.push(
        i.toString(16).padStart(8, '0') +
          '  ' +
          (b.toString('hex').match(/../g) || []).join(' ').padEnd(47) +
          '  ' +
          b.toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
      );
    }
    return { binary, payload: lines.join('\n'), encoding: 'HEX', warning: '' };
  }
  let decoder: TextDecoder,
    warning = '';
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder();
    warning = 'Unknown charset ' + charset.slice(0, 60) + '. Using UTF-8.';
  }
  return { binary, payload: decoder.decode(bytes), encoding: decoder.encoding, warning };
}
export async function preview(
  file: string,
  gzip: boolean,
  row: RecordRow,
  limit: number,
  signal?: AbortSignal,
): Promise<Preview> {
  let src = await openRecord(file, gzip, row, signal);
  try {
    let result: { data: Buffer; clipped: boolean },
      warning = '';
    try {
      result = await collect(decoded(src, row), limit);
    } catch (err) {
      if (signal?.aborted) throw err;
      await src.close();
      src = await openRecord(file, gzip, row, signal);
      result = await collect(src.raw, limit);
      warning = errorText(err) + ' Showing the stored bytes.';
    }
    const view = textView(result.data, row.mime, src.charset);
    return {
      row,
      warc: src.warc,
      http: src.http.raw,
      ...view,
      clipped: result.clipped || (view.binary && result.data.length > 4096),
      warning: warning || view.warning,
    };
  } finally {
    await src.close();
  }
}
