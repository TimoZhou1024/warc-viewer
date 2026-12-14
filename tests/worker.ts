import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { emptyFilters, sanitizeRequest, type Task, type Event } from '../src/types';
import { directory, parse, record, http, archive, sample, jsonl } from './support';

function run(t: TestContext, file: string, cacheDir?: string) {
  const worker = new Worker(resolve('dist/worker.js'), {
    workerData: { file, cacheDir, previewBytes: 16384, rebuild: false },
  });
  const events: Event[] = [];
  let notify = () => {};
  let err: Error | undefined;
  worker.on('message', (m: Event) => {
    events.push(m);
    notify();
  });
  worker.on('error', (e) => {
    err = e instanceof Error ? e : new Error(String(e));
    notify();
  });
  t.after(async () => {
    await worker.terminate();
  });
  function send(m: Task) {
    worker.postMessage(m);
  }
  async function wait<K extends Event['type']>(
    type: K,
    filter?: (m: Extract<Event, { type: K }>) => boolean,
  ) {
    const end = Date.now() + 12000;
    for (;;) {
      if (err) throw err;
      const pos = events.findIndex(
        (e) => e.type === type && (!filter || filter(e as Extract<Event, { type: K }>)),
      );
      if (pos >= 0) return events.splice(pos, 1)[0] as Extract<Event, { type: K }>;
      const problem = events.find((e) => e.type === 'error');
      if (problem?.type === 'error') throw new Error(problem.message);
      if (Date.now() > end)
        throw new Error('Timed out waiting for ' + type + '. ' + JSON.stringify(events).slice(-500));
      await new Promise<void>((ok) => {
        const timer = setTimeout(ok, 1000);
        notify = () => {
          clearTimeout(timer);
          ok();
        };
      });
    }
  }
  async function close() {
    const exit = once(worker, 'exit');
    send({ type: 'close' });
    assert.deepEqual(await exit, [0]);
  }
  return { send, wait, close };
}
test('Worker reads the demo, maps JSONL, filters, exports and saves payload and record', async (t) => {
  const dir = directory(t);
  const w = run(t, sample, dir);
  const ready = await w.wait('progress', (m) => m.progress.stage === 'ready');
  assert.equal(ready.progress.scanned, 28);
  w.send({ type: 'attach', file: jsonl, fields: {} });
  const info = await w.wait('analysis', (e) => !!e.info && !e.info.loading);
  assert.equal(info.info?.count, 20);
  w.send({
    type: 'page',
    request: sanitizeRequest({ filters: { ...emptyFilters, analysis: 'filtered' } }),
  });
  const page = (await w.wait('page')).result;
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].no, 3);
  w.send({ type: 'detail', no: 3, seq: 12 });
  const detail = await w.wait('detail');
  assert.equal(detail.seq, 12);
  assert.equal(detail.preview.analysis?.clean, '');
  assert.equal(detail.preview.analysis?.tokens, '0');
  const src = join(dir, 'index.jsonl');
  w.send({ type: 'export', file: src, filters: { ...emptyFilters, language: 'zh', status: '2xx' } });
  assert.equal((await w.wait('done')).count, 2);
  const exported = readFileSync(src, 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  assert.equal(exported.length, 2);
  assert.equal(exported[1].filtered, true);
  assert.equal(exported[0].offset, 0);
  const html = join(dir, 'full.html');
  w.send({ type: 'save', file: html, no: 2, mode: 'payload' });
  await w.wait('done');
  assert.match(readFileSync(html, 'utf8'), /When the flowers open/);
  const warc = join(dir, 'one.warc');
  w.send({ type: 'save', file: warc, no: 3, mode: 'record' });
  await w.wait('done');
  assert.equal((await parse(warc))[0].rid, page.rows[0].rid);
  w.send({ type: 'detach' });
  await w.wait('analysis', (e) => !e.info);
  w.send({ type: 'detail', no: 3, seq: 13 });
  assert.equal((await w.wait('detail')).preview.analysis, undefined);
  await w.close();
  const warm = run(t, sample, dir);
  assert.equal((await warm.wait('progress')).progress.stage, 'cached');
  await warm.close();
});
test('Rapid selection, large payload saves, custom mapping and change detection', async (t) => {
  const dir = directory(t);
  const source = archive(
    dir,
    'input.warc.gz',
    Buffer.concat([record(http('x'.repeat(3 * 1024 * 1024))), record(http('next'), { id: '2' })]),
  );
  const w = run(t, source);
  await w.wait('progress', (e) => e.progress.stage === 'ready');
  const side = join(dir, 'custom.jsonl');
  writeFileSync(side, '{"meta":{"id":"urn:uuid:2"},"values":{"raw":"begin","done":"end"}}\n');
  w.send({
    type: 'attach',
    file: side,
    fields: { recordId: 'meta.id', apo: 'values.raw', clean: 'values.done' },
  });
  await w.wait('analysis', (e) => !e.info?.loading);
  for (let i = 1; i <= 24; i++) w.send({ type: 'detail', no: (i % 2) + 1, seq: i });
  w.send({ type: 'detail', no: 2, seq: 25 });
  const event = await w.wait('detail', (e) => e.seq === 25);
  assert.equal(event.preview.payload, 'next');
  assert.equal(event.preview.analysis?.clean, 'end');
  w.send({ type: 'detail', no: 1, seq: 26 });
  assert.equal((await w.wait('detail', (e) => e.seq === 26)).preview.clipped, true);
  const file = join(dir, 'huge.txt');
  w.send({ type: 'save', file, no: 1, mode: 'payload' });
  await w.wait('done');
  assert.equal(readFileSync(file).length, 3 * 1024 * 1024);
  writeFileSync(side, '{}\n');
  w.send({ type: 'detail', no: 2, seq: 27 });
  assert.match((await w.wait('detail', (e) => e.seq === 27)).preview.warning, /File changed/);
  writeFileSync(source, 'invalid');
  w.send({ type: 'detail', no: 1, seq: 28 });
  assert.match((await w.wait('error')).message, /File changed/);
  await w.close();
});
test('Incomplete archive, export failure, and attempts to replace active inputs', async (t) => {
  const dir = directory(t);
  const a = gzipSync(record(http('wrong', ['Content-Encoding: gzip'])));
  const file = archive(dir, 'corrupt.warc.gz', Buffer.concat([a, a.subarray(0, 23)]), false);
  const w = run(t, file, dir);
  const p = await w.wait('progress', (e) => e.progress.stage === 'partial');
  assert.equal(p.progress.scanned, 1);
  const target = join(dir, 'previous.html');
  writeFileSync(target, 'keep');
  w.send({ type: 'save', file: target, no: 1, mode: 'payload' });
  await w.wait('error');
  assert.equal(readFileSync(target, 'utf8'), 'keep');
  w.send({ type: 'export', file, filters: emptyFilters });
  assert.match((await w.wait('error')).message, /read-only/);
  await w.close();
  assert.equal(readdirSync(dir).filter((f) => /\.(tmp|sqlite)$/.test(f)).length, 0);
});
test('Scan can pause, query the first rows, resume, and close cleanly', async (t) => {
  const dir = directory(t);
  const member = gzipSync(record(http('p'.repeat(12288))));
  const file = archive(dir, 'many.warc.gz', Array(16000).fill(member), false);
  const w = run(t, file, dir);
  w.send({ type: 'pause' });
  const paused = await w.wait('progress', (e) => e.progress.stage === 'paused');
  assert.ok(paused.progress.scanned < 16000);
  w.send({ type: 'page', request: sanitizeRequest({}) });
  const p = await w.wait('page');
  assert.equal(p.result.scanned, paused.progress.scanned);
  w.send({ type: 'resume' });
  const ready = await w.wait('progress', (e) => e.progress.stage === 'ready');
  assert.equal(ready.progress.scanned, 16000);
  await w.close();
});
test('Failed CRC on a streamed gzip member retracts provisional records', async (t) => {
  const dir = directory(t);
  const good = gzipSync(record(http('good')));
  const invalid = gzipSync(
    Buffer.concat([record(http('bad')), record(http('y'.repeat(3 * 1024 * 1024)))]),
  );
  invalid[invalid.length - 8] ^= 1;
  const file = archive(dir, 'partial.gz', Buffer.concat([good, invalid]), false);
  const w = run(t, file);
  const p = await w.wait('progress', (e) => e.progress.stage === 'partial');
  assert.equal(p.progress.scanned, 1);
  w.send({ type: 'detail', no: 1, seq: 1 });
  assert.equal((await w.wait('detail')).preview.payload, 'good');
  await w.close();
});
test('Corrupt gzip JSONL reports an error and leaves the previous analysis available', async (t) => {
  const dir = directory(t);
  const w = run(t, sample);
  await w.wait('progress', (m) => m.progress.stage === 'ready');
  w.send({ type: 'attach', file: jsonl, fields: {} });
  await w.wait('analysis', (e) => !e.info?.loading);
  const bad = join(dir, 'bad.jsonl.gz');
  writeFileSync(bad, 'bad');
  w.send({ type: 'attach', file: bad, fields: {} });
  assert.equal((await w.wait('error')).action, 'attach');
  w.send({ type: 'detail', no: 1, seq: 1 });
  assert.equal((await w.wait('detail')).preview.analysis?.quality, '0.94');
  await w.close();
});
