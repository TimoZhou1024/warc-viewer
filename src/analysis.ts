import { createReadStream, statSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import type { Analysis, FieldMap, FieldName } from './types';
import { normalizeLang } from './warc';
import { readRange, transformStream, collect } from './input';

export const ALIASES: Record<FieldName, string[]> = {
  recordId: [
    'warc_record_id',
    'warcRecordId',
    'WARC-Record-ID',
    'record_id',
    'recordId',
    'warc_id',
    'warc.record_id',
    'warc_headers.WARC-Record-ID',
  ],
  offset: ['offset', 'warc_offset', 'warc.offset', 'warc_record_offset'],
  innerOffset: ['innerOffset', 'inner_offset', 'warc.innerOffset'],
  url: ['url', 'uri', 'WARC-Target-URI', 'warc_target_uri', 'target_uri', 'warc.url'],
  language: [
    'language',
    'lang',
    'language_code',
    'metadata.language',
    'metadata.lang',
    'meta.language',
    'meta.lang',
  ],
  apo: ['apo_text', 'apo.text', 'apo', 'extracted_text', 'extracted', 'raw_text', 'text'],
  clean: ['clean_text', 'cleaned_text', 'clean.text', 'cleaned', 'clean', 'filtered_text', 'final_text'],
  duplicate: [
    'duplicate_ratio',
    'dup_ratio',
    'dup_rate',
    'duplicate_score',
    'duplication',
    'duplicate',
    'is_duplicate',
    'metrics.duplicate_ratio',
  ],
  quality: [
    'quality_score',
    'quality',
    'score',
    'metrics.quality_score',
    'scores.quality',
    'metrics.quality',
  ],
  tokens: [
    'token_count',
    'num_tokens',
    'tokens',
    'n_tokens',
    'metrics.token_count',
    'stats.tokens',
    'metadata.token_count',
  ],
  reason: [
    'filter_reason',
    'filter_reasons',
    'filtered_reason',
    'drop_reason',
    'rejection_reason',
    'reason',
    'reasons',
    'filter.reason',
  ],
};
const MAX_LINE = 16 * 1024 * 1024;
const aliasPaths = new Map(
  Object.values(ALIASES)
    .flat()
    .map((a) => [a, a.split('.')]),
);
export interface SidecarRow {
  key: string;
  line: number;
  start: number;
  bytes: number;
  filtered: number;
  language: string;
}
export interface FileStamp {
  size: number;
  mtimeMs: number;
  ino: number;
}
export function fileStamp(file: string): FileStamp {
  const stat = statSync(file);
  if (!stat.isFile()) throw new Error('Expected a regular file.');
  return { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino };
}
export function checkFile(file: string, before: FileStamp) {
  const now = fileStamp(file);
  if (now.size !== before.size || now.mtimeMs !== before.mtimeMs || now.ino !== before.ino)
    throw new Error('File changed on disk. Reopen the archive or reattach the JSONL file.');
}

export function pick(data: unknown, field: FieldName, fields: FieldMap): unknown {
  const path = fields[field];
  for (const alias of typeof path === 'string' && path.trim() ? [path.trim()] : ALIASES[field]) {
    let obj = data;
    const keys =
      obj && typeof obj === 'object' && Object.hasOwn(obj, alias)
        ? [alias]
        : (aliasPaths.get(alias) ?? alias.split('.'));
    for (const key of keys) {
      if (obj === null || typeof obj !== 'object' || !Object.hasOwn(obj, key)) {
        obj = null;
        break;
      }
      obj = (obj as Record<string, unknown>)[key];
    }
    if (obj != null && (typeof obj !== 'object' || Array.isArray(obj))) return obj;
  }
}
export function value(x: unknown): string {
  if (x == null) return '';
  if (Array.isArray(x))
    return x
      .filter((v) => v != null && typeof v !== 'object')
      .map(String)
      .join('\n');
  return String(x);
}
export function joinKey(obj: unknown, fields: FieldMap) {
  const id = value(pick(obj, 'recordId', fields))
    .trim()
    .replace(/^<|>$/g, '');
  if (id) return 'i:' + id;
  const offset = value(pick(obj, 'offset', fields)).trim();
  if (offset) {
    const inner = value(pick(obj, 'innerOffset', fields)).trim() || '0';
    if (
      !/^\d+$/.test(offset) ||
      !/^\d+$/.test(inner) ||
      !Number.isSafeInteger(+offset) ||
      !Number.isSafeInteger(+inner)
    )
      return '';
    return 'o:' + Number(offset) + ':' + Number(inner);
  }
  const url = value(pick(obj, 'url', fields)).trim();
  return url ? 'u:' + url : '';
}
export function analysisValues(
  data: unknown,
  fields: FieldMap,
  limit: number,
  match: string,
  line: number,
): Analysis {
  let clipped = false;
  const get = (key: FieldName, cap = 4096) => {
    const v = pick(data, key, fields);
    if (v == null) return null;
    const s = value(v);
    if (Buffer.byteLength(s) <= cap) return s;
    clipped = true;
    return new TextDecoder().decode(Buffer.from(s).subarray(0, cap), { stream: true });
  };
  return {
    apo: get('apo', limit),
    clean: get('clean', limit),
    duplicate: get('duplicate') ?? '',
    quality: get('quality') ?? '',
    tokens: get('tokens') ?? '',
    reason: get('reason') ?? '',
    clipped,
    match,
    line,
  };
}

export async function* lines(source: AsyncIterable<Buffer>, limit = MAX_LINE) {
  let parts: Buffer[] = [],
    n = 0,
    start = 0,
    line = 0;
  for await (const c of source) {
    let p = 0;
    while (p < c.length) {
      const end = c.indexOf(10, p);
      const last = end < 0 ? c.length : end;
      n += last - p;
      if (n <= limit) parts.push(c.subarray(p, last));
      else parts = [];
      p = last + 1;
      if (end < 0) break;
      yield { line: ++line, start, bytes: n, data: n > limit ? null : Buffer.concat(parts, n) };
      start += n + 1;
      parts = [];
      n = 0;
    }
  }
  if (n) yield { line: ++line, start, bytes: n, data: n > limit ? null : Buffer.concat(parts, n) };
}
export async function indexAnalysis(
  file: string,
  fields: FieldMap,
  add: (r: SidecarRow) => void,
  update: (bytes: number, bad: number) => void,
  signal?: AbortSignal,
) {
  const source = createReadStream(file, { highWaterMark: 256 * 1024, signal });
  const data = /\.gz$/i.test(file) ? transformStream(source, createGunzip()) : source;
  let bad = 0,
    last = 0;
  try {
    for await (const { line, start, bytes, data: buf } of lines(data)) {
      if (signal?.aborted) throw new Error('Cancelled.');
      if (performance.now() - last > 120) {
        update(source.bytesRead, bad);
        last = performance.now();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (!buf) {
        bad++;
        continue;
      }
      const s = buf.toString('utf8').trim();
      if (!s) continue;
      let obj: unknown;
      try {
        obj = JSON.parse(s);
      } catch {
        bad++;
        continue;
      }
      const key = joinKey(obj, fields);
      if (!key || key.length > 128 * 1024) {
        bad++;
        continue;
      }
      const reason = value(pick(obj, 'reason', fields)).trim();
      const language = normalizeLang(value(pick(obj, 'language', fields)));
      add({ key, line, start, bytes, filtered: reason && reason !== 'false' ? 1 : 0, language });
    }
    update(source.bytesRead, bad);
    return bad;
  } finally {
    source.destroy();
  }
}

export async function readAnalysis(
  file: string,
  fields: FieldMap,
  row: SidecarRow,
  limit: number,
  signal?: AbortSignal,
) {
  const gzip = /\.gz$/i.test(file);
  const { data } = await collect(
    readRange(file, gzip, gzip ? 0 : row.start, gzip ? row.start : 0, row.bytes, signal),
    MAX_LINE,
  );
  const parsed = JSON.parse(data.toString('utf8').trim());
  if (joinKey(parsed, fields) !== row.key) throw new Error('Analysis key changed. Reattach the JSONL.');
  const via = row.key.startsWith('i:') ? 'ID' : row.key.startsWith('o:') ? 'offset' : 'URL';
  return analysisValues(parsed, fields, limit, via, row.line);
}
