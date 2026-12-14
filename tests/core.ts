import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gzipSync, deflateSync, deflateRawSync, brotliCompressSync, crc32 } from 'node:zlib';
import { join } from 'node:path';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { WarcParser } from '../src/warc';
import { scanFile } from '../src/input';
import { preview, payloadStream, recordStream, unchunk } from '../src/payload';
import {
  analysisValues,
  indexAnalysis,
  lines,
  joinKey,
  readAnalysis,
  type SidecarRow,
} from '../src/analysis';
import { ArchiveIndex, pruneCache } from '../src/storage';
import { lineDiff } from '../src/diff';
import { emptyFilters, sanitizeRequest, type RecordRow } from '../src/types';
import { directory, parse, record, http, archive, gather, sample, jsonl } from './support';

const MiB = 1024 * 1024;
test('Bundled demo has response, request, metadata, binary and no-body records', async () => {
  const rows = await parse(sample);
  assert.equal(rows.length, 28);
  assert.equal(rows[0].language, 'zh-cn');
  assert.equal(rows[0].domain, 'atlas.example.org');
  assert.equal(rows[3].status, '301');
  assert.equal(rows[6].status, '');
  assert.equal(rows[7].kind, 'metadata');
  const bin = await preview(sample, true, rows[8], 65536);
  assert.equal(bin.binary, true);
  assert.match(bin.payload, /47 49 46/);
  assert.equal((await preview(sample, true, rows[11], 65536)).payload, '');
  const request = await preview(sample, true, rows[6], 65536);
  assert.match(request.http, /^GET /);
  assert.match((await preview(sample, true, rows[9], 65536)).payload, /lève/);
});
test('Every byte can be a chunk boundary. Content-Length excludes delimiters', () => {
  const input = Buffer.concat([
    record(http('one\r\n\r\nWARC/1.0\r\n')),
    record('', { version: 'WARC/1.0', kind: 'metadata', id: '2', mime: 'text/plain' }),
    record(http('three')),
  ]);
  for (const step of [1, 2, 3, 11, 32, 234, 1024]) {
    const rows: RecordRow[] = [];
    const parser = new WarcParser(false, (r) => rows.push(r));
    for (let pos = 0; pos < input.length; pos += step)
      parser.push(input.subarray(pos, pos + step), pos, 0);
    parser.finish();
    assert.equal(rows.length, 3);
    assert.equal(rows[1].length, 0);
    assert.equal(rows[2].status, '200');
    assert.equal(rows[2].offset, input.lastIndexOf('WARC/1.1'));
  }
});
test('WARC and gzip member layouts preserve exact physical and inner offsets', async (t) => {
  const dir = directory(t);
  const a = record(http('hello')),
    b = record(http('再见'), { id: '2' });
  const cases = [
    { file: archive(dir, 'raw.warc', [a, b], false), gzip: false, offset: a.length, inner: 0 },
    { file: archive(dir, 'one.warc.gz', Buffer.concat([a, b])), gzip: true, offset: 0, inner: a.length },
    { file: archive(dir, 'two.warc.gz', [a, b]), gzip: true, offset: gzipSync(a).length, inner: 0 },
    {
      file: archive(dir, 'span.warc.gz', [a.subarray(0, 31), Buffer.concat([a.subarray(31), b])]),
      gzip: true,
      offset: gzipSync(a.subarray(0, 31)).length,
      inner: a.length - 31,
    },
  ];
  for (const { file, gzip, offset, inner } of cases) {
    const rows = await parse(file);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].offset, offset);
    assert.equal(rows[1].innerOffset, inner);
    assert.equal((await preview(file, gzip, rows[1], 65536)).payload, '再见');
    assert.deepEqual(await gather(recordStream(file, gzip, rows[0])), a);
    assert.deepEqual(await gather(payloadStream(file, gzip, rows[1])), Buffer.from('再见'));
  }
});
test('Single large member with several records, incompressible data, and another member', async (t) => {
  const dir = directory(t);
  const huge = record(randomBytes(3 * MiB), { kind: 'resource', mime: 'application/octet-stream' });
  const tail = record(http('tail'));
  const file = archive(dir, 'large.warc.gz', [Buffer.concat([huge, tail]), record(http('end'))]);
  const rows = await parse(file);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].innerOffset, huge.length);
  assert.equal((await preview(file, true, rows[1], 100)).payload, 'tail');
  assert.equal((await preview(file, true, rows[2], 100)).payload, 'end');
  const binary = await preview(file, true, rows[0], 8192);
  assert.equal(binary.clipped, true);
  assert.equal(binary.binary, true);
});
test('Large, highly compressible member is streamed. Preview caps decompressed bytes', async (t) => {
  const dir = directory(t);
  const data = Buffer.alloc(6 * MiB, 65);
  const file = archive(dir, 'expand.warc.gz', [
    record(http(data)),
    record(http('small')),
    record(http(gzipSync(data), ['Content-Encoding: gzip'])),
  ]);
  const rows = await parse(file);
  assert.equal(rows.length, 3);
  for (const index of [0, 2]) {
    const v = await preview(file, true, rows[index], 16384);
    assert.equal(v.payload.length, 16384);
    assert.ok(v.clipped);
    assert.deepEqual(await gather(payloadStream(file, true, rows[index])), data);
  }
});
test('Optional FEXTRA, FNAME, FCOMMENT and FHCRC gzip fields', async (t) => {
  const dir = directory(t),
    old = gzipSync(record(http('capture')));
  const h = Buffer.concat([
    old.subarray(0, 10),
    Buffer.from([3, 0, 4, 5, 6]),
    Buffer.from('x.warc\0name\0'),
  ]);
  h[3] = 30;
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc32(h) & 65535);
  const file = archive(dir, 'optional.gz', Buffer.concat([h, checksum, old.subarray(10)]), false);
  assert.equal((await parse(file)).length, 1);
  h[15] ^= 8;
  writeFileSync(file, Buffer.concat([h, checksum, old.subarray(10)]));
  await assert.rejects(parse(file), /checksum/);
});
test('Damaged/truncated archives preserve previous valid records and report errors', async (t) => {
  const dir = directory(t);
  const good = gzipSync(record(http('ok')));
  const corrupt = Buffer.from(good);
  corrupt[corrupt.length - 8] ^= 0xff;
  const file = archive(dir, 'corrupt.warc.gz', Buffer.concat([good, corrupt]), false);
  const parser = new WarcParser(true, () => {});
  await assert.rejects(
    scanFile(file, statSync(file).size, true, parser.push, () => undefined),
    /CRC/,
  );
  assert.equal(parser.count, 1);
  const invalid = [
    Buffer.from('WARC/1.0\r\nContent-Length: -2\r\n\r\n'),
    Buffer.from('WARC/1.1\nContent-Length: 33\n\nx'),
    Buffer.from('no'),
    Buffer.alloc(0),
    Buffer.alloc(150000, 65),
    good.subarray(0, 45),
    good.subarray(0, good.length - 2),
    Buffer.from('WARC/1.1\nContent-Length: 1\nContent-Length: 5\n\ntext'),
  ];
  for (const data of invalid) {
    writeFileSync(file, data);
    await assert.rejects(parse(file));
  }
});
test('A damaged following member cannot block a complete capture before it', async (t) => {
  const dir = directory(t);
  const first = record(http('still readable'));
  const file = archive(dir, 'follow.warc.gz', first);
  const [row] = await parse(file);
  const second = gzipSync(first);
  second[second.length - 8] ^= 1;
  writeFileSync(file, Buffer.concat([gzipSync(first), second]));
  assert.equal((await preview(file, true, row, 16384)).payload, 'still readable');
});
test('LF records, normalized WARC language metadata, HTML and HTTP hints', async (t) => {
  const dir = directory(t);
  const a = Buffer.from(
    'WARC/1.0\nWARC-Type: conversion\nWARC-Record-ID: <one>\nWARC-Identified-Content-Language: eng, fra\nContent-Length: 3\nContent-Type: text/plain\n\none\n\n',
  );
  const b = record(http('<html lang="pt_BR">'));
  const c = record(http('<html lang="de">', ['Content-Language: fr-CA']));
  const file = archive(dir, 'sample.warc.wet.gz', [a, b, c]);
  const rows = await parse(file);
  assert.deepEqual(
    rows.map((r) => r.language),
    ['eng,fra', 'pt-br', 'fr-ca'],
  );
  assert.equal((await preview(file, true, rows[0], 32)).payload, 'one');
});
test('HTTP codecs, chunk extensions and trailers, charset and binary views', async (t) => {
  const dir = directory(t);
  const text = Buffer.from('Café 💧');
  const images: [Buffer, string][] = [
    [gzipSync(text), 'gzip'],
    [deflateSync(text), 'deflate'],
    [deflateRawSync(text), 'deflate'],
    [brotliCompressSync(text), 'br'],
    [brotliCompressSync(gzipSync(text)), 'gzip, br'],
  ];
  const unpacked = images.map(([data, codec]) => record(http(data, ['Content-Encoding: ' + codec])));
  const packed = gzipSync(text);
  const chunks = Buffer.concat([
    Buffer.from(packed.length.toString(16) + ';source=q\r\n'),
    packed,
    Buffer.from('\r\n0\r\nChecksum: a\r\n\r\n'),
  ]);
  unpacked.push(record(http(chunks, ['Transfer-Encoding: chunked', 'Content-Encoding: gzip'])));
  const file = archive(dir, 'http.warc.gz', unpacked);
  for (const row of await parse(file)) {
    assert.equal((await preview(file, true, row, 256)).payload, text.toString());
    assert.deepEqual(await gather(payloadStream(file, true, row)), text);
  }
  async function* split() {
    for (const byte of chunks) yield Buffer.from([byte]);
  }
  assert.deepEqual(await gather(unchunk(split())), packed);
  const latin = archive(
    dir,
    'latin.warc',
    record(http(Buffer.from([99, 97, 102, 233]), [], 'text/plain; charset=iso-8859-1')),
    false,
  );
  assert.equal((await preview(latin, false, (await parse(latin))[0], 64)).payload, 'café');
});
test('Broken HTTP coding yields a warning but does not corrupt saved payloads', async (t) => {
  const dir = directory(t);
  for (const header of [
    'Content-Encoding: made-up',
    'Content-Encoding: gzip',
    'Transfer-Encoding: chunked',
  ]) {
    const file = archive(dir, 'badhttp.gz', record(http('source', [header])));
    const [row] = await parse(file);
    const result = await preview(file, true, row, 8192);
    assert.ok(result.warning);
    assert.equal(result.payload, 'source');
    await assert.rejects(gather(payloadStream(file, true, row)));
  }
});
test('JSONL line boundaries, BOM, invalid rows, custom fields, empty strings and zero', async (t) => {
  const dir = directory(t);
  async function* chunks() {
    yield Buffer.from('12345\nabc');
    yield Buffer.from('\nx\n\nzz');
  }
  const found = [];
  for await (const l of lines(chunks(), 4)) found.push([l.start, l.data?.toString()]);
  assert.deepEqual(found, [
    [0, undefined],
    [6, 'abc'],
    [10, 'x'],
    [12, ''],
    [13, 'zz'],
  ]);
  const fields = {
    recordId: 'ids.warc',
    apo: 'docs.raw',
    clean: 'docs.final',
    tokens: 'stats.n',
    quality: 's',
  };
  const object = {
    ids: { warc: '<urn:uuid:1>' },
    docs: { raw: ['one', 'two'], final: '' },
    stats: { n: 0 },
    s: 0,
    filter_reason: ['short', 'low'],
  };
  const source = Buffer.from('\uFEFF\n' + JSON.stringify(object) + '\r\n\ninvalid\n{}\n{"offset":0}');
  for (const gz of [false, true]) {
    const file = archive(dir, gz ? 'pair.jsonl.gz' : 'pair.jsonl', source, gz);
    const rows: SidecarRow[] = [];
    const n = await indexAnalysis(
      file,
      fields,
      (r) => rows.push(r),
      () => {},
    );
    assert.equal(n, 2);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].key, 'o:0:0');
    const a = await readAnalysis(file, fields, rows[0], 500);
    assert.equal(a.apo, 'one\ntwo');
    assert.equal(a.clean, '');
    assert.equal(a.tokens, '0');
    assert.equal(a.quality, '0');
    assert.equal(a.reason, 'short\nlow');
  }
  assert.equal(joinKey({ url: 'abc', offset: 0, warc_record_id: '<a>' }, {}), 'i:a');
  assert.equal(joinKey({ url: 'abc', offset: 'invalid' }, {}), '');
  assert.equal(analysisValues({ text: '中文' }, {}, 4, 'ID', 1).apo, '中');
  assert.equal(analysisValues({ text: 'hello' }, {}, 4, 'ID', 1).clipped, true);
  assert.equal(analysisValues({ text: 'hello' }, {}, 50, 'ID', 1).clean, null);
});
test('SQLite index, filters, cached reopen and analysis matching order', async (t) => {
  const dir = directory(t);
  const opts = { file: sample, cacheDir: dir, rebuild: false, previewBytes: 65536 };
  const db = new ArchiveIndex(opts);
  const records = await parse(sample);
  records.forEach(db.add);
  db.finish();
  assert.equal(db.cached, false);
  const indexPath = db.path!;
  function count(q: Partial<typeof emptyFilters>) {
    return db.page(sanitizeRequest({ filters: { ...emptyFilters, ...q } })).total;
  }
  assert.equal(count({ status: '4xx' }), 1);
  assert.equal(count({ status: '301' }), 1);
  assert.equal(count({ position: '#3' }), 1);
  assert.equal(count({ position: '0+0' }), 1);
  assert.equal(count({ position: records[1].rid }), 1);
  assert.equal(count({ position: '@' + records[2].offset }), 1);
  assert.equal(count({ domain: 'EXAMPLE.ORG', language: 'zho', kind: 'response' }), 2);
  assert.equal(count({ domain: 'xample.org' }), 0);
  assert.equal(count({ mime: 'json' }), 1);
  assert.equal(count({ q: "%' OR 1=1" }), 0);
  assert.equal(db.page(sanitizeRequest({ page: 50, size: 10 })).page, 3);
  db.beginAttach();
  await indexAnalysis(jsonl, {}, db.stage, () => {});
  assert.deepEqual(db.finishAttach(), { count: 20, duplicates: 0 });
  assert.equal(count({ analysis: 'matched' }), 20);
  assert.equal(count({ analysis: 'filtered' }), 1);
  assert.equal(count({ analysis: 'missing' }), 8);
  assert.equal(db.lookup(1)?.line, 1);
  assert.equal([...db.all({ ...emptyFilters, kind: 'response', language: 'zh' })].length, 2);
  db.detach();
  assert.equal(db.lookup(1), undefined);
  db.close();
  assert.ok(statSync(indexPath).size);
  const warm = new ArchiveIndex(opts);
  assert.equal(warm.cached, true);
  assert.equal(warm.count, 28);
  warm.beginAttach();
  const keys = [
    'u:' + records[0].url,
    'o:0:0',
    'i:' + records[0].rid.slice(1, -1),
    'u:' + records[1].url,
    'u:' + records[1].url,
  ];
  for (const [i, key] of keys.entries())
    warm.stage({ key, line: i + 1, filtered: 0, start: i, bytes: 1, language: 'fr' });
  assert.deepEqual(warm.finishAttach(), { count: 3, duplicates: 1 });
  assert.equal(warm.lookup(1)?.line, 3);
  assert.equal(warm.lookup(7), undefined);
  assert.equal(warm.lookup(2), undefined);
  assert.equal(
    warm.page(sanitizeRequest({ filters: { ...emptyFilters, language: 'fr', analysis: 'matched' } }))
      .total,
    1,
  );
  warm.close();
  const unrelated = join(dir, 'user.sqlite');
  writeFileSync(unrelated, 'keep');
  assert.equal(pruneCache(dir, true).removed, 1);
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep');
});
test('A changed archive invalidates the cached index. Temporary scans leave no cache', async (t) => {
  const dir = directory(t);
  const file = archive(dir, 'edit.warc.gz', record(http('one')));
  const options = { file, cacheDir: dir, rebuild: false, previewBytes: 65536 };
  const a = new ArchiveIndex(options);
  (await parse(file)).forEach(a.add);
  a.finish();
  a.close();
  writeFileSync(file, gzipSync(record(http('replaced'))));
  const b = new ArchiveIndex(options);
  assert.equal(b.cached, false);
  b.close();
  const c = new ArchiveIndex({ ...options, cacheDir: undefined });
  assert.equal(c.path, undefined);
  c.close();
  assert.equal(pruneCache(dir, true).removed, 1);
});
test('Line-level changes align insertions, deletions and whitespace', () => {
  const changes = lineDiff('nav\nmain  title\nbody\nfooter', 'main title\nbody\nmore');
  assert.deepEqual([...changes!.removed], [0, 3]);
  assert.deepEqual([...changes!.added], [2]);
  assert.equal(lineDiff('a\n'.repeat(5000), 'b'), undefined);
});
test('Filters are bounded, input type checked and sanitized', () => {
  const r = sanitizeRequest({
    filters: { ...emptyFilters, q: 'a'.repeat(8000), status: ' 404 ' },
    page: -2,
    size: 1e4,
    seq: NaN,
  });
  assert.equal(r.filters.q.length, 1024);
  assert.equal(r.filters.status, '404');
  assert.equal(r.size, 250);
  assert.equal(r.page, 1);
  assert.equal(r.seq, 0);
});
