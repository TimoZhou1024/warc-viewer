import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { resolve, join } from 'node:path';
import { appendFileSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { directory, archive } from './support';
import { prettyJson } from '../src/jsonFormat';
import { cellsFor, discover, defaultColumns, clip, tableData } from '../src/jsonFields';
import {
  jsonEmpty,
  cleanJsonRequest,
  rangeError,
  type JsonFilters,
  type JsonEvent,
  type JsonTask,
} from '../src/jsonTypes';
import type { FieldMap } from '../src/types';
const sample = resolve('samples/demo.jsonl.gz');
const demo = gunzipSync(readFileSync(sample)).toString().trimEnd().split('\n');
const demoRows = demo.map((line) => JSON.parse(line));

function openDataset(t: TestContext, file: string, fields: FieldMap = {}, previewBytes = 16384) {
  const w = new Worker(resolve('dist/jsonWorker.js'), { workerData: { file, fields, previewBytes } });
  const events: JsonEvent[] = [];
  let fail: Error | undefined,
    notify = () => {};
  w.on('message', (e: JsonEvent) => {
    events.push(e);
    notify();
  });
  w.on('error', (e) => {
    fail = e instanceof Error ? e : new Error(String(e));
    notify();
  });
  t.after(async () => {
    await w.terminate();
  });
  const send = (e: JsonTask) => w.postMessage(e);
  let id = 0;
  async function next<K extends JsonEvent['type']>(
    type: K,
    filter?: (m: Extract<JsonEvent, { type: K }>) => boolean,
  ) {
    const until = Date.now() + 16000;
    while (Date.now() < until) {
      if (fail) throw fail;
      const i = events.findIndex(
        (e) => e.type === type && (!filter || filter(e as Extract<JsonEvent, { type: K }>)),
      );
      if (i !== -1) return events.splice(i, 1)[0] as Extract<JsonEvent, { type: K }>;
      const problem = events.find((e) => e.type === 'error');
      if (problem?.type === 'error') throw Error(problem.action + ': ' + problem.message);
      await new Promise<void>((ok) => {
        const timer = setTimeout(ok, 400);
        notify = () => {
          clearTimeout(timer);
          ok();
        };
      });
    }
    throw Error('No ' + type + ' response. ' + JSON.stringify(events.slice(-2)).slice(0, 300));
  }
  const ready = async () => (await next('progress', (e) => e.progress.stage === 'ready')).progress;
  async function page(filters: Partial<JsonFilters> = {}, n = 1, size = 10, columns: string[] = []) {
    const seq = ++id;
    send({
      type: 'page',
      request: cleanJsonRequest({ filters: { ...jsonEmpty, ...filters }, page: n, size, columns, seq }),
    });
    return (await next('page', (e) => e.result.seq === seq)).result;
  }
  async function detail(no: number, textKey = '') {
    const seq = ++id;
    send({ type: 'detail', no, seq, textKey });
    return (await next('detail', (e) => e.seq === seq)).preview;
  }
  async function close() {
    const exit = once(w, 'exit');
    send({ type: 'close' });
    assert.deepEqual(await exit, [0]);
  }
  return { send, next, ready, page, detail, close };
}
test('Marketplace metadata keeps JSONL optional and WARC primary, with the tested API floor', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages[''];
  assert.equal(pkg.engines.vscode, '^1.101.0');
  assert.equal(pkg.devDependencies['@types/vscode'], '1.101.0');
  assert.deepEqual(pkg.engines, lock.engines);
  assert.equal(pkg.version, lock.version);
  const [warc, dataset] = pkg.contributes.customEditors;
  assert.equal(warc.priority, 'default');
  assert.equal(dataset.priority, 'option');
  assert.equal(dataset.viewType, 'warcViewer.jsonl');
  assert.deepEqual(dataset.selector.map((s: { filenamePattern: string }) => s.filenamePattern).sort(), [
    '*.jsonl',
    '*.jsonl.gz',
    '*.ndjson',
    '*.ndjson.gz',
  ]);
  assert.equal(pkg.contributes.configurationDefaults, undefined);
  assert.equal(pkg.contributes.languages, undefined);
});
test('JSONL formatting preserves large numbers, escapes, empty containers, and duplicate keys', () => {
  const line = String.raw`{"id":90071992547409000021,"v":[0.3e+08,false,true,null,{},[]],"s":"one \"quote\" and \\two","id":17}`;
  const result = prettyJson(line);
  assert.deepEqual(JSON.parse(result), JSON.parse(line));
  assert.ok(result.includes('90071992547409000021'));
  assert.ok(result.includes('0.3e+08'));
  assert.equal(result.match(/"id"/g)!.length, 2);
  assert.ok(result.includes('\n  "id"'));
  assert.equal(tableData('{"id":12345678901234567890}').id, '12345678901234567890');
  assert.deepEqual(clip('中文abc', 4), { s: '中', clipped: true });
});
test('Columns preserve literal dotted keys, prototype-like field names, null and absent values', () => {
  const data = JSON.parse(
    '{"a.b":0,"a":{"b":1},"__proto__":"ok","constructor":false,"n":null,"empty":""}',
  );
  const found = discover(data, {});
  assert.equal(new Set(found.map((c) => c.id)).size, 6);
  assert.equal(new Set(found.map((c) => c.name)).size, 6);
  assert.deepEqual(cellsFor([...found.map((x) => x.id), '["unknown"]'])(data), [
    '0',
    '1',
    'ok',
    'false',
    'null',
    '""',
    null,
  ]);
  const f = discover(
    {
      text: 't',
      clean_text: 'clean',
      lang: 'zh',
      score: 0.5,
      n_tokens: 10,
      duplicate_ratio: 0.1,
      filter_reason: [],
    },
    {},
  );
  const picked = defaultColumns(f);
  assert.equal(picked[0], '["clean_text"]');
  assert.ok(picked.includes('["score"]'));
});
test('Rows without WARC IDs work for all four suffixes with BOM, CRLF, invalid JSON and original line positions', async (t) => {
  const dir = directory(t);
  const source = Buffer.concat([
    Buffer.from('\uFEFF  {"title":"a","text":"内容"}\r\n\nbad\n'),
    Buffer.from([0x22, 0xff, 0x22, 0x0a]),
    Buffer.from('[1,2]\nnull\n"单行"\n0\nfalse\n{"x":true}'),
  ]);
  for (const suffix of ['.jsonl', '.ndjson', '.jsonl.gz', '.ndjson.gz']) {
    const file = archive(dir, 'rows' + suffix, source, suffix.endsWith('.gz'));
    const w = openDataset(t, file);
    const p = await w.ready();
    assert.equal(p.scanned, 7);
    assert.equal(p.lines, 10);
    assert.equal(p.blanks, 1);
    assert.equal(p.invalid, 2);
    assert.deepEqual(p.badLines, [3, 4]);
    assert.deepEqual(
      (await w.page()).rows.map((r) => r.line),
      [1, 5, 6, 7, 8, 9, 10],
    );
    assert.equal((await w.detail(1)).text, '内容');
    assert.equal((await w.detail(4)).text, '单行');
    assert.equal((await w.page({ line: '10' })).rows[0].no, 7);
    assert.equal((await w.page({ line: '3' })).total, 0);
    assert.equal((await w.detail(7)).source, '{"x":true}');
    await w.close();
  }
});
test('Pagination, field detection, numeric ranges and text/flag filters return predictable records', async (t) => {
  const w = openDataset(t, sample);
  const ready = await w.ready();
  assert.equal(ready.scanned, 72);
  const last = await w.page({}, 999);
  assert.equal(last.rows.length, 2);
  assert.equal(last.rows[1].line, 72);
  assert.ok(last.fields.some((f) => f.name === 'metadata.station'));
  assert.equal((await w.page({ language: 'zho' })).total, 30);
  assert.equal(
    (await w.page({ language: 'zh', qualityMin: '0.85', duplicateMax: '.10', tokensMin: '30' })).total,
    7,
  );
  assert.equal((await w.page({ tokensMax: '0', reason: 'flagged' })).total, 6);
  assert.equal((await w.page({ reason: 'kept' })).total, 66);
  assert.equal((await w.page({ q: 'new MARK', language: 'eng' })).total, 6);
  assert.equal((await w.page({ q: '潮间带' })).total, 6);
  assert.equal((await w.page({ q: 'unknown' })).total, 0);
  assert.equal((await w.detail(3)).text, '');
  assert.equal((await w.detail(2, '["metadata","station"]')).text, 'Orchard');
  await w.close();
});
test('Custom mappings distinguish absent metrics from zero and accept numeric strings', async (t) => {
  const dir = directory(t);
  const row = {
    values: { q: '0.0', d: 0, n: '0', words: '', l: 'zh_CN', note: 'skip' },
    other: 'heading',
  };
  const data = [
    row,
    { values: { q: null, n: '?', d: '', l: 'en' } },
    { values: { q: 0.7, n: 10, l: 'en' } },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n');
  const file = archive(dir, 'custom.ndjson.gz', Buffer.from(data));
  const w = openDataset(t, file, {
    quality: 'values.q',
    duplicate: 'values.d',
    tokens: 'values.n',
    language: 'values.l',
    reason: 'values.note',
    clean: 'values.words',
  });
  await w.ready();
  const result = await w.page({
    language: 'zh',
    qualityMax: '0',
    tokensMax: '0',
    duplicateMin: '0',
    reason: 'flagged',
  });
  assert.deepEqual(
    result.rows.map((x) => x.line),
    [1],
  );
  assert.equal((await w.detail(1)).text, '');
  assert.equal((await w.page({ qualityMin: '0' })).total, 2);
  assert.equal((await w.page({ tokensMin: '1' })).total, 1);
  assert.equal((await w.page({ language: 'eng' })).total, 2);
  assert.equal((await w.page({ duplicateMax: '0.1' })).total, 1);
  await w.close();
});
test('Validation rejects malformed ranges and sanitizes user-selected columns', () => {
  for (const v of ['NaN', 'Infinity', '0x123', '-', '+', '2,3'])
    assert.equal(rangeError({ ...jsonEmpty, qualityMin: v }), 'quality');
  for (const line of ['0', '-1', '.2', '1e9']) assert.equal(rangeError({ ...jsonEmpty, line }), 'line');
  assert.equal(rangeError({ ...jsonEmpty, duplicateMin: '0.9', duplicateMax: '0.1' }), 'duplicate');
  assert.equal(rangeError({ ...jsonEmpty, tokensMin: '0', tokensMax: '0' }), '');
  const r = cleanJsonRequest({ page: -5, size: 400, columns: ['a', 'a', 'b', 'c'.repeat(2048)] });
  assert.equal(r.page, 1);
  assert.equal(r.size, 250);
  assert.deepEqual(r.columns, ['a', 'b']);
});

test('Export spans all matching pages and retains exact source values in both output formats', async (t) => {
  const dir = directory(t);
  const w = openDataset(t, sample);
  await w.ready();
  const filters = { ...jsonEmpty, language: 'zh', q: 'Field NOTES', tokensMin: '1' };
  const page = await w.page(filters, 2, 10);
  assert.ok(page.total > page.rows.length);
  const expected =
    demo.filter((_, i) => demoRows[i].language === 'zh' && demoRows[i].token_count > 0).join('\n') +
    '\n';
  for (const extension of ['.jsonl', '.jsonl.gz']) {
    const file = join(dir, 'subset' + extension);
    w.send({ type: 'export', file, filters });
    const done = await w.next('done');
    assert.equal(done.count, page.total);
    const raw = readFileSync(file);
    assert.equal((extension.endsWith('.gz') ? gunzipSync(raw) : raw).toString(), expected);
  }
  const one = join(dir, 'single.json');
  w.send({ type: 'save', no: 3, file: one });
  assert.equal((await w.next('done')).count, 1);
  assert.equal(readFileSync(one, 'utf8'), demo[2] + '\n');
  await w.close();
});
test('Gzip members split within UTF-8 and long lines span multiple temporary blocks with exact raw export', async (t) => {
  const dir = directory(t);
  const id = '9223372036854775807';
  const body = '繁体字 / 中文 / 😀'.repeat(125000);
  const source = '  {"id":' + id + ',"text":' + JSON.stringify(body) + '}  ';
  const rest = Array.from({ length: 150 }, (_, i) => JSON.stringify({ id: i, text: 'z'.repeat(76000) }));
  const full = Buffer.from([source, ...rest].join('\n'));
  const n = full.indexOf('繁') + 1;
  const file = archive(dir, 'multi.jsonl.gz', [
    full.subarray(0, n),
    full.subarray(n, 1000000),
    full.subarray(1000000),
  ]);
  const w = openDataset(t, file, {}, 211);
  assert.equal((await w.ready()).scanned, 151);
  const page = await w.page({}, 1, 10, ['["missing"]', '["id"]', '["text"]']);
  assert.equal(page.rows[0].cells[0], id);
  assert.ok((await w.detail(151)).source.startsWith('{"id":149,'));
  const d = await w.detail(1);
  assert.ok(d.clipped && d.textClipped);
  assert.ok(!d.text.includes('\ufffd'));
  assert.ok(d.source.includes(id));
  assert.equal((await w.page({ q: '繁体字' })).total, 1);
  const dest = join(dir, 'exact.jsonl.gz');
  w.send({ type: 'export', filters: { ...jsonEmpty, line: '1' }, file: dest });
  await w.next('done');
  assert.equal(gunzipSync(readFileSync(dest)).toString(), source + '\n');
  await w.close();
});
test('Invalid gzip, empty datasets, oversized lines and malformed final rows have visible outcomes', async (t) => {
  const dir = directory(t);
  const good = gzipSync(Buffer.from('{"id":1}\n'));
  const invalid = archive(dir, 'bad.jsonl.gz', good.subarray(0, good.length - 6), false);
  const corrupt = openDataset(t, invalid);
  const problem = await corrupt.next('progress', (m) => m.progress.stage === 'partial');
  assert.ok(problem.progress.message);
  corrupt.send({ type: 'export', filters: jsonEmpty, file: join(dir, 'invalid.jsonl') });
  assert.equal((await corrupt.next('error')).action, 'export');
  await corrupt.close();
  const empty = openDataset(t, archive(dir, 'empty.jsonl', Buffer.alloc(0), false));
  assert.equal((await empty.ready()).scanned, 0);
  assert.equal((await empty.page()).total, 0);
  await empty.close();
  const huge = Buffer.concat([
    Buffer.alloc(16 * 1024 * 1024 + 32, 120),
    Buffer.from('\n{"text":"after"}\n{'),
  ]);
  const w = openDataset(t, archive(dir, 'huge.ndjson.gz', huge));
  const p = await w.ready();
  assert.equal(p.oversize, 1);
  assert.equal(p.invalid, 1);
  assert.equal(p.scanned, 1);
  assert.deepEqual(p.badLines, [1, 3]);
  assert.equal((await w.detail(1)).line, 2);
  await w.close();
});
test('Read-only source and stale-file guards work and never replace the original input', async (t) => {
  const dir = directory(t);
  const source = readFileSync(sample);
  const file = archive(dir, 'src.jsonl.gz', source, false);
  const w = openDataset(t, file);
  await w.ready();
  for (const task of [
    { type: 'save', file, no: 1 },
    { type: 'export', file, filters: jsonEmpty },
  ] as const) {
    w.send(task);
    assert.match((await w.next('error')).message, /read.only/i);
  }
  assert.deepEqual(readFileSync(file), source);
  appendFileSync(file, 'changed');
  w.send({ type: 'detail', no: 1, seq: 9, textKey: '' });
  assert.equal((await w.next('error')).seq, 9);
  w.send({ type: 'page', request: cleanJsonRequest() });
  assert.match((await w.next('error')).message, /changed/i);
  await w.close();
});
test('Pause, preview while indexing, resume, and abort a gzip export without replacing an existing target', async (t) => {
  const dir = directory(t);
  const content = Buffer.from(
    Array.from({ length: 24000 }, (_, i) => JSON.stringify({ id: i, text: 'word '.repeat(90) })).join(
      '\n',
    ),
  );
  const file = archive(dir, 'pause.jsonl.gz', content);
  const w = openDataset(t, file);
  await w.next('progress', (e) => e.progress.stage === 'scanning' && e.progress.scanned > 0);
  w.send({ type: 'pause' });
  const paused = await w.next('progress', (e) => e.progress.stage === 'paused');
  assert.ok(paused.progress.scanned > 0 && paused.progress.scanned < 24000);
  assert.equal((await w.page()).rows.length, 10);
  assert.equal(JSON.parse((await w.detail(1)).source).id, 0);
  w.send({ type: 'resume' });
  assert.equal((await w.ready()).scanned, 24000);
  const output = join(dir, 'saved.jsonl.gz');
  writeFileSync(output, 'keep me');
  w.send({ type: 'export', file: output, filters: jsonEmpty });
  w.send({ type: 'cancelExport' });
  await w.next('cancelled');
  assert.equal(readFileSync(output, 'utf8'), 'keep me');
  assert.ok(!readdirSync(dir).some((n) => n.endsWith('.tmp')));
  await w.close();
});
test('New search supersedes older in-flight text queries and finds matches at the end', async (t) => {
  const dir = directory(t);
  const source = Buffer.from(
    ('{"body":"' + 'abcd'.repeat(1500) + '"}\n').repeat(4000) + '{"body":"final row"}',
  );
  const w = openDataset(t, archive(dir, 'text.jsonl.gz', source));
  await w.ready();
  for (const [seq, q] of [
    [801, 'abc'],
    [802, 'final rOw'],
  ] as const)
    w.send({ type: 'page', request: cleanJsonRequest({ seq, filters: { ...jsonEmpty, q } }) });
  const latest = await w.next('page', (m) => m.result.seq === 802);
  assert.equal(latest.result.total, 1);
  assert.equal(latest.result.rows[0].line, 4001);
  await w.close();
});
