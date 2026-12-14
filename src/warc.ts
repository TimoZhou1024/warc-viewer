import type { RecordRow } from './types';

export const MAX_HEADER = 128 * 1024;
export const BODY_PREFIX = MAX_HEADER + 16 * 1024;
const newline = (b: number) => b === 13 || b === 10;
export function headerEnd(b: Buffer) {
  const crlf = b.indexOf('\r\n\r\n');
  const lf = b.indexOf('\n\n', 0);
  if (lf >= 0 && (crlf < 0 || lf < crlf)) return lf + 2;
  return crlf < 0 ? -1 : crlf + 4;
}
export function parseHeaders(text: string) {
  const lines = text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const first = lines.shift()?.trim() ?? '';
  const fields = new Map<string, string>();
  for (const line of lines) {
    const split = line.indexOf(':');
    if (split > 0) {
      const key = line.slice(0, split).trim().toLowerCase();
      const value = line.slice(split + 1).trim();
      if (!fields.has(key)) fields.set(key, value);
      else if (key === 'content-length' && fields.get(key) !== value && first.startsWith('WARC/'))
        throw new Error('Conflicting WARC Content-Length headers.');
    }
  }
  return { first, get: (name: string) => fields.get(name) ?? '' };
}

export function httpPart(bytes: Buffer, warcType: string, kind: string) {
  const head = bytes.subarray(0, MAX_HEADER);
  const leading = head.subarray(0, 64).toString('latin1');
  const isHttp =
    /^application\/http\b/i.test(warcType) ||
    (/^HTTP\/[\d.]+\s+\d{3}\b/i.test(leading) && ['response', 'revisit'].includes(kind));
  const end = isHttp ? headerEnd(head) : -1;
  const raw = end > 0 ? head.subarray(0, end).toString('latin1').trimEnd() : '';
  const h = parseHeaders(raw);
  return {
    raw,
    get: h.get,
    status: h.first.match(/^HTTP\/[\d.]+\s+(\d{3})\b/i)?.[1] ?? '',
    size: Math.max(0, end),
    incomplete: isHttp && end < 0 && bytes.length > 0,
  };
}

function languageHint(b: Buffer) {
  const t = b.subarray(0, 16384).toString('latin1');
  return t.match(/<html\b[^>]*?\s(?:xml:)?lang\s*=\s*["']?([a-zA-Z0-9_-]{1,32})/i)?.[1] ?? '';
}
export function normalizeLang(lang: string) {
  return lang
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[\s,;]+/g, ',')
    .slice(0, 100)
    .replace(/^,|,$/g, '');
}
function makeRow(
  no: number,
  offset: number,
  innerOffset: number,
  headerBytes: number,
  length: number,
  h: ReturnType<typeof parseHeaders>,
  prefix: Buffer,
): RecordRow {
  const kind = h.get('warc-type').toLowerCase().slice(0, 64) || 'unknown';
  const url = h.get('warc-target-uri').replace(/^<|>$/g, '');
  let domain = '';
  if (url) {
    try {
      domain = new URL(url).hostname.toLowerCase();
    } catch {
      /* URNs and malformed capture targets stay searchable. */
    }
  }
  const http = httpPart(prefix, h.get('content-type'), kind);
  const mime = (
    http.get('content-type') ||
    h.get('warc-identified-payload-type') ||
    h.get('content-type')
  )
    .split(';')[0]
    .trim()
    .toLowerCase()
    .slice(0, 256);
  const lang =
    h.get('warc-identified-content-language') ||
    http.get('content-language') ||
    h.get('content-language') ||
    (mime.includes('html') && !http.get('content-encoding')
      ? languageHint(prefix.subarray(http.size))
      : '');

  return {
    no,
    offset,
    innerOffset,
    headerBytes,
    length,
    kind,
    rid: h.get('warc-record-id'),
    url,
    domain,
    date: h.get('warc-date').slice(0, 128),
    status: http.status,
    mime,
    language: normalizeLang(lang),
    truncated: h.get('warc-truncated').slice(0, 256),
  };
}

// State spans both input chunks and gzip member boundaries. Only headers and
// a bounded prefix are retained while a very large content block is skipped.
export class WarcParser {
  private header = Buffer.alloc(0);
  private offset = 0;
  private inner = 0;
  private body?: {
    headers: ReturnType<typeof parseHeaders>;
    headerBytes: number;
    length: number;
    left: number;
    parts: Buffer[];
    kept: number;
  };
  count = 0;
  constructor(
    private gzip: boolean,
    private emit: (r: RecordRow) => void,
  ) {}
  push = (chunk: Buffer, offset: number, inner: number) => {
    let p = 0;
    while (p < chunk.length) {
      if (!this.body) {
        if (!this.header.length) {
          while (p < chunk.length && newline(chunk[p])) p++;
          if (p === chunk.length) return;
          this.offset = offset + (this.gzip ? 0 : p);
          this.inner = this.gzip ? inner + p : 0;
        }
        const part = chunk.subarray(p, p + MAX_HEADER - this.header.length);
        const data = this.header.length ? Buffer.concat([this.header, part]) : part;
        const end = headerEnd(data);
        if (end < 0) {
          if (data.length >= MAX_HEADER)
            throw new Error('Missing WARC header terminator or header exceeds 128 KiB.');
          this.header = Buffer.from(data);
          return;
        }
        p += end - this.header.length;
        this.header = Buffer.alloc(0);
        const h = parseHeaders(data.subarray(0, end).toString('utf8'));
        if (!/^WARC\/(?:1\.[01]|0\.\d{1,2})$/i.test(h.first))
          throw new Error('Expected a WARC version line at record ' + (this.count + 1) + '.');
        const size = h.get('content-length');
        if (!/^[0-9]+$/.test(size) || !Number.isSafeInteger(Number(size)))
          throw new Error('Invalid WARC Content-Length at record ' + (this.count + 1) + '.');
        this.body = {
          headers: h,
          length: Number(size),
          left: Number(size),
          headerBytes: end,
          parts: [],
          kept: 0,
        };
      }
      const b = this.body;
      const n = Math.min(b.left, chunk.length - p);
      const prefix = chunk.subarray(p, p + Math.min(n, BODY_PREFIX - b.kept));
      p += n;
      b.left -= n;
      if (b.left) {
        if (prefix.length) {
          b.parts.push(Buffer.from(prefix));
          b.kept += prefix.length;
        }
      } else {
        const data = b.parts.length ? Buffer.concat([...b.parts, prefix]) : prefix;
        const row = makeRow(
          this.count + 1,
          this.offset,
          this.inner,
          b.headerBytes,
          b.length,
          b.headers,
          data,
        );
        this.emit(row);
        this.count++;
        this.body = undefined;
      }
    }
  };
  finish() {
    if (this.body)
      throw new Error('Truncated WARC content block. Missing ' + this.body.left + ' bytes.');
    if (this.header.length) throw new Error('Incomplete WARC header.');
    if (!this.count) throw new Error('No WARC records found.');
  }
}
