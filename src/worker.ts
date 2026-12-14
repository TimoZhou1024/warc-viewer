import { parentPort, workerData } from 'node:worker_threads';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, realpathSync } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { scanFile } from './input';
import { ArchiveIndex } from './storage';
import { WarcParser } from './warc';
import { payloadStream, recordStream, preview } from './payload';
import { checkFile, fileStamp, indexAnalysis, readAnalysis, type FileStamp } from './analysis';
import {
  errorText,
  sanitizeRequest,
  type Options,
  type Task,
  type Event,
  type ScanProgress,
  type AnalysisInfo,
  type FieldMap,
} from './types';

const port = parentPort!;
const opts = workerData as Options;
const emit = (event: Event) => port.postMessage(event);
const db = new ArchiveIndex(opts);
let closed = false;
let paused = false;
let wake: (() => void) | undefined;
let reading: AbortController | undefined;
let linking: AbortController | undefined;
let writing: AbortController | undefined;
let analysis: { file: string; fields: FieldMap; stamp: FileStamp } | undefined;
let info: AnalysisInfo | null = null;
let exporting = false;
let analysisVersion = 0;
const progress: ScanProgress = {
  stage: db.cached ? 'cached' : 'scanning',
  bytes: db.cached ? db.stamp.size : 0,
  size: db.stamp.size,
  scanned: db.count,
  gzip: db.gzip,
  message: '',
  persistent: !!db.path,
};
function publish() {
  progress.scanned = db.count;
  emit({ type: 'progress', progress });
}
function failure(e: unknown, action: string, seq?: number) {
  if (!closed) emit({ type: 'error', message: errorText(e), action, seq });
}
async function run() {
  publish();
  if (db.cached) return;
  const parser = new WarcParser(db.gzip, db.add);
  let tick = performance.now(),
    report = tick,
    verified = 0;
  async function checkpoint() {
    if (closed) throw new Error('Closed');
    if (paused) {
      progress.stage = 'paused';
      publish();
      await new Promise<void>((r) => {
        wake = r;
      });
      if (closed) throw new Error('Closed');
      progress.stage = 'scanning';
      publish();
    }
    await yieldNow();
    tick = performance.now();
    if (tick - report > 400 || (!progress.scanned && db.count)) {
      publish();
      report = tick;
    }
  }
  try {
    await scanFile(
      opts.file,
      db.stamp.size,
      db.gzip,
      parser.push,
      (n) => {
        progress.bytes = n;
        if (closed || paused || performance.now() - tick >= 16) return checkpoint();
      },
      () => {
        verified = db.count;
      },
      () => {
        if (!closed) db.discardAfter(verified);
      },
    );
    if (closed) return;
    parser.finish();
    checkFile(opts.file, db.stamp);
    db.finish();
    progress.stage = 'ready';
    progress.bytes = db.stamp.size;
  } catch (e) {
    if (closed) return;
    progress.stage = 'partial';
    progress.message = errorText(e);
  }
  publish();
}
async function detail(no: number, seq: number) {
  reading?.abort();
  const controller = (reading = new AbortController());
  const signal = controller.signal;
  try {
    checkFile(opts.file, db.stamp);
    const row = db.get(no);
    const data = await preview(opts.file, db.gzip, row, opts.previewBytes, signal);
    if (signal.aborted) return;
    const match = db.lookup(no);
    if (analysis && match) {
      try {
        checkFile(analysis.file, analysis.stamp);
        data.analysis = await readAnalysis(
          analysis.file,
          analysis.fields,
          match,
          opts.previewBytes,
          signal,
        );
        if (match.language) data.row.language = match.language;
      } catch (e) {
        data.warning = [data.warning, errorText(e)].filter(Boolean).join(' ');
      }
    }
    if (!signal.aborted) emit({ type: 'detail', seq, preview: data });
  } catch (e) {
    if (!signal.aborted) failure(e, 'detail', seq);
  }
}
function detach() {
  linking?.abort();
  linking = undefined;
  analysis = undefined;
  info = null;
  analysisVersion++;
  db.detach();
  emit({ type: 'analysis', info });
}
async function attach(file: string, fields: FieldMap) {
  linking?.abort();
  const controller = (linking = new AbortController());
  try {
    const stamp = fileStamp(file);
    const pending: AnalysisInfo = {
      file: basename(file),
      count: 0,
      rejected: 0,
      duplicates: 0,
      loading: true,
      progress: 0,
    };
    emit({ type: 'analysis', info: pending });
    db.beginAttach();
    const bad = await indexAnalysis(
      file,
      fields,
      (r) => {
        if (!controller.signal.aborted) {
          db.stage(r);
          pending.count++;
        }
      },
      (n, bad) => {
        if (controller.signal.aborted) return;
        pending.progress = Math.min(100, Math.round((n * 100) / Math.max(stamp.size, 1)));
        pending.rejected = bad;
        emit({ type: 'analysis', info: pending });
      },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    checkFile(file, stamp);
    const result = db.finishAttach();
    analysis = { file, fields, stamp };
    analysisVersion++;
    info = { ...pending, ...result, rejected: bad, progress: 100, loading: false };
    emit({ type: 'analysis', info });
  } catch (e) {
    if (!controller.signal.aborted) {
      failure(e, 'attach');
      emit({ type: 'analysis', info });
    }
  }
}

function sameFile(a: string, b: string) {
  const canonical = (file: string) => {
    const path = existsSync(file) ? realpathSync(file) : resolve(file);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  };
  return canonical(a) === canonical(b);
}
async function save(task: Extract<Task, { type: 'save' | 'export' }>) {
  if (exporting) throw new Error('A file is already being saved.');
  if (
    sameFile(task.file, opts.file) ||
    (analysis && sameFile(task.file, analysis.file)) ||
    (db.path && sameFile(task.file, db.path))
  )
    throw new Error('Choose another file. The active archive, analysis and index are read-only.');
  checkFile(opts.file, db.stamp);
  exporting = true;
  const controller = (writing = new AbortController());
  const atVersion = analysisVersion;
  const temp = join(dirname(task.file), '.warc-viewer-' + randomUUID() + '.tmp');
  let n = 0;
  try {
    async function* contents() {
      if (task.type === 'export') {
        const request = sanitizeRequest({ filters: task.filters });
        for (const row of db.all(request.filters)) {
          const {
            offset,
            innerOffset,
            kind,
            url,
            length,
            mime,
            rid,
            date,
            status,
            language,
            domain,
            truncated,
            no,
            matched,
            filtered,
          } = row;
          yield (
            JSON.stringify({
              no,
              offset,
              innerOffset,
              warc_record_id: rid,
              warc_type: kind,
              url,
              domain,
              date,
              status,
              content_type: mime,
              content_length: length,
              language,
              truncated,
              matched: !!matched,
              filtered: !!filtered,
            }) + '\n'
          );
          if (++n % 500 === 0) {
            await yieldNow();
            if (atVersion !== analysisVersion)
              throw new Error('Analysis changed. Export the filtered index again.');
          }
        }
      } else {
        const row = db.get(task.no);
        const stream = task.mode === 'record' ? recordStream : payloadStream;
        yield* stream(opts.file, db.gzip, row, controller.signal);
        n = 1;
      }
    }
    await pipeline(contents(), createWriteStream(temp, { flags: 'wx', mode: 0o600 }), {
      signal: controller.signal,
    });
    checkFile(opts.file, db.stamp);
    if (task.type === 'export' && atVersion !== analysisVersion)
      throw new Error('Analysis changed. Export the filtered index again.');
    await rename(temp, task.file);
    emit({ type: 'done', action: task.type, count: n });
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw e;
  } finally {
    exporting = false;
    writing = undefined;
  }
}
port.on('message', (msg: Task) => {
  if (closed) return;
  try {
    switch (msg.type) {
      case 'page':
        emit({ type: 'page', result: db.page(sanitizeRequest(msg.request)) });
        break;
      case 'detail':
        void detail(msg.no, msg.seq);
        break;
      case 'attach':
        void attach(msg.file, msg.fields);
        break;
      case 'detach':
        detach();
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
        void save(msg).catch((e) => failure(e, msg.type));
        break;
      case 'close': {
        closed = true;
        wake?.();
        reading?.abort();
        linking?.abort();
        writing?.abort();
        db.close();
        port.close();
        break;
      }
    }
  } catch (e) {
    failure(e, msg.type);
  }
});
void run().catch((e) => failure(e, 'scan'));
