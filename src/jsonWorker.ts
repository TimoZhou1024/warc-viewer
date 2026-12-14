import { parentPort, workerData } from 'node:worker_threads';
import { createReadStream, createWriteStream, existsSync, realpathSync, statSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rename, unlink } from 'node:fs/promises';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { errorText } from './types';
import { lines } from './analysis';
import { transformStream } from './input';
import { JsonIndex } from './jsonIndex';
import {
  cleanJsonRequest,
  type JsonEvent,
  type JsonOptions,
  type JsonTask,
  type JsonProgress,
} from './jsonTypes';

const port = parentPort!;
const opts = workerData as JsonOptions;
const db = new JsonIndex(opts);
const scan = new AbortController();
let closed = false,
  paused = false,
  activeQuery = 0;
let wake: (() => void) | undefined, writing: AbortController | undefined;
const emit = (msg: JsonEvent) => {
  if (!closed) port.postMessage(msg);
};
const fail = (action: string, e: unknown, seq?: number) =>
  emit({ type: 'error', action, seq, message: errorText(e) });
const progress: JsonProgress = {
  stage: 'scanning',
  scanned: 0,
  bytes: 0,
  size: db.stamp.size,
  gzip: db.gzip,
  message: '',
  persistent: false,
  invalid: 0,
  oversize: 0,
  blanks: 0,
  badLines: [],
  lines: 0,
};
const report = () => {
  progress.scanned = db.count;
  emit({ type: 'progress', progress });
};
function bad(line: number, tooBig = false) {
  if (tooBig) progress.oversize++;
  else progress.invalid++;
  if (progress.badLines.length < 5) progress.badLines.push(line);
}
async function run() {
  report();
  const source = createReadStream(opts.file, { highWaterMark: 256 * 1024, signal: scan.signal });
  const stream = db.gzip ? transformStream(source, createGunzip({ chunkSize: 256 * 1024 })) : source;
  let tick = performance.now(),
    last = tick;
  try {
    for await (const row of lines(stream)) {
      if (closed) return;
      const { line } = row;
      progress.lines = line;
      let buf = row.data,
        start = row.start;
      if (!buf) bad(line, true);
      else {
        if (line === 1 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
          buf = buf.subarray(3);
          start += 3;
        }
        if (buf.at(-1) === 13) buf = buf.subarray(0, -1);
        if (!isUtf8(buf)) bad(line);
        else {
          const s = buf.toString('utf8');
          if (!s.trim()) progress.blanks++;
          else {
            let data: unknown;
            try {
              data = JSON.parse(s);
            } catch {
              bad(line);
            }
            if (data !== undefined) db.add(data, buf, line, start);
          }
        }
      }
      const now = performance.now();
      if (paused || now - tick >= 20 || (!progress.scanned && db.count === 50)) {
        progress.bytes = source.bytesRead;
        if (paused) {
          progress.stage = 'paused';
          report();
          await new Promise<void>((r) => {
            wake = r;
          });
          if (closed) return;
          progress.stage = 'scanning';
          report();
        }
        if (now - last >= 350 || (!progress.scanned && db.count)) {
          report();
          last = now;
        }
        await yieldNow();
        if (closed) return;
        tick = performance.now();
      }
    }
    if (closed) return;
    db.check();
    db.flush();
    progress.stage = 'ready';
    progress.bytes = progress.size;
  } catch (e) {
    if (closed) return;
    progress.stage = 'partial';
    progress.message = errorText(e);
  } finally {
    source.destroy();
  }
  report();
}
async function query(msg: Extract<JsonTask, { type: 'page' }>) {
  const id = ++activeQuery,
    request = cleanJsonRequest(msg.request);
  const live = () => !closed && activeQuery === id;
  const scanned = await db.search(request.filters.q, live, (count, total) =>
    emit({ type: 'searching', seq: request.seq, count, total }),
  );
  if (scanned && live()) emit({ type: 'page', result: db.page(request) });
}
function sameFile(a: string, b: string) {
  const canon = (file: string) => {
    const p = existsSync(file) ? realpathSync(file) : resolve(file);
    return process.platform === 'win32' ? p.toLowerCase() : p;
  };
  if (canon(a) === canon(b)) return true;
  if (!existsSync(b)) return false;
  const x = statSync(a),
    y = statSync(b);
  return x.ino !== 0 && x.ino === y.ino && x.dev === y.dev;
}
async function save(task: Extract<JsonTask, { type: 'export' | 'save' }>) {
  if (writing) throw Error('A file is already being saved.');
  if (task.type === 'export' && progress.stage !== 'ready')
    throw Error('Finish indexing before exporting all matches.');
  if (sameFile(opts.file, task.file))
    throw Error('The open dataset is read-only. Choose a different file.');
  db.check();
  const tmp = join(dirname(task.file), '.warc-viewer-' + randomUUID() + '.tmp');
  const controller = (writing = new AbortController());
  const { signal } = controller;
  let count = 0;
  async function* output() {
    if (task.type === 'save') {
      yield db.single(task.no);
      yield '\n';
      count = 1;
      return;
    }
    const { filters } = cleanJsonRequest({ filters: task.filters });
    // Export has its own fixed query, independent of subsequent interactive searches.
    const q = filters.q.toLowerCase();
    filters.q = '';
    let last = performance.now(),
      tick = last;
    let batch: Buffer[] = [],
      size = 0;
    const newline = Buffer.from('\n');
    for (const raw of db.matching(filters)) {
      if (signal.aborted) return;
      if (!q || raw.toString('utf8').toLowerCase().includes(q)) {
        batch.push(raw, newline);
        size += raw.length + 1;
        count++;
        if (size >= 256 * 1024 || batch.length >= 2048) {
          yield Buffer.concat(batch, size);
          batch = [];
          size = 0;
        }
      }
      if (performance.now() - tick > 20) {
        await yieldNow();
        if (closed || signal.aborted) return;
        tick = performance.now();
        if (tick - last > 250) {
          emit({ type: 'writing', count });
          last = tick;
        }
      }
    }
    if (size) yield Buffer.concat(batch, size);
  }
  try {
    const target = createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
    if (/\.gz$/i.test(task.file)) await pipeline(output(), createGzip({ level: 4 }), target, { signal });
    else await pipeline(output(), target, { signal });
    if (signal.aborted) throw Error('Cancelled.');
    db.check();
    if (sameFile(opts.file, task.file)) throw Error('Choose a different output path.');
    await rename(tmp, task.file);
    emit({ type: 'done', action: task.type, count });
  } catch (e) {
    await unlink(tmp).catch(() => {});
    if (signal.aborted) emit({ type: 'cancelled' });
    else throw e;
  } finally {
    writing = undefined;
  }
}
port.on('message', (m: JsonTask) => {
  if (closed) return;
  try {
    switch (m.type) {
      case 'page':
        void query(m).catch((e) => fail('page', e, m.request.seq));
        break;
      case 'detail':
        emit({ type: 'detail', seq: m.seq, preview: db.detail(m.no, m.textKey) });
        break;
      case 'pause':
        if (progress.stage === 'scanning') paused = true;
        break;
      case 'resume':
        paused = false;
        wake?.();
        wake = undefined;
        break;
      case 'save':
      case 'export':
        void save(m).catch((e) => fail(m.type, e));
        break;
      case 'cancelExport':
        writing?.abort();
        break;
      case 'close':
        closed = true;
        scan.abort();
        wake?.();
        writing?.abort();
        db.close();
        port.close();
        break;
    }
  } catch (e) {
    fail(m.type, e, 'seq' in m ? m.seq : undefined);
  }
});
void run().catch((e) => fail('scan', e));
