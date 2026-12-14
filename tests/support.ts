import { gzipSync } from 'node:zlib';
import { closeSync, mkdtempSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { scanFile } from '../src/input';
import { WarcParser } from '../src/warc';
import type { RecordRow } from '../src/types';

export function directory(t: TestContext) {
  const path = mkdtempSync(resolve('.test', 'run-'));
  t.after(async () => {
    // Let pending stream close callbacks release Windows handles between retries.
    await rm(path, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  });
  return path;
}
export const sample = resolve('samples/demo.warc.gz');
export const jsonl = resolve('samples/demo.analysis.jsonl');
export function record(
  data: Buffer | string,
  options: {
    url?: string;
    id?: string;
    kind?: string;
    headers?: string[];
    mime?: string;
    version?: string;
  } = {},
) {
  const body = Buffer.from(data);
  const h = [
    options.version || 'WARC/1.1',
    'WARC-Type: ' + (options.kind || 'response'),
    'WARC-Record-ID: <urn:uuid:' + (options.id || '1') + '>',
    'WARC-Target-URI: ' + (options.url || 'https://news.example.org/path?q=1'),
    'Content-Type: ' + (options.mime || 'application/http; msgtype=response'),
    'Content-Length: ' + body.length,
    ...(options.headers || []),
  ];
  return Buffer.concat([Buffer.from(h.join('\r\n') + '\r\n\r\n'), body, Buffer.from('\r\n\r\n')]);
}
export function http(data: Buffer | string, extra: string[] = [], mime = 'text/html; charset=utf-8') {
  return Buffer.concat([
    Buffer.from(['HTTP/1.1 200 OK', 'Content-Type: ' + mime, ...extra].join('\r\n') + '\r\n\r\n'),
    Buffer.from(data),
  ]);
}
export function archive(dir: string, name: string, content: Buffer[] | Buffer, gzip = true) {
  const file = join(dir, name);
  const arr = Array.isArray(content) ? content : [content];
  writeFileSync(file, Buffer.concat(arr.map((b) => (gzip ? gzipSync(b) : b))));
  return file;
}
export async function parse(file: string) {
  const sig = Buffer.alloc(2);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, sig, 0, 2, 0);
  } finally {
    closeSync(fd);
  }
  const gzip = sig.readUInt16BE(0) === 0x1f8b;
  const rows: RecordRow[] = [];
  const parser = new WarcParser(gzip, (r) => rows.push(r));
  await scanFile(file, statSync(file).size, gzip, parser.push, () => undefined);
  parser.finish();
  return rows;
}
export async function gather(stream: AsyncIterable<Buffer>) {
  const items: Buffer[] = [];
  for await (const v of stream) items.push(v);
  return Buffer.concat(items);
}
