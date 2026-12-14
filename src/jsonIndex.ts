import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { checkFile, fileStamp, pick, value, type FileStamp } from './analysis';
import { normalizeLang } from './warc';
import { languageGroups } from './storage';
import { JsonBlocks } from './jsonBlocks';
import {
  cellsFor,
  clip,
  defaultColumns,
  discoverColumns,
  isFlagged,
  longText,
  tableData,
} from './jsonFields';
import {
  numeric,
  numericKeys,
  rangeError,
  type Column,
  type JsonDetail,
  type JsonFilters,
  type JsonOptions,
  type JsonPage,
  type JsonRequest,
} from './jsonTypes';

interface Entry {
  no: number;
  line: number;
  start: number;
  bytes: number;
  flagged: number;
}
const viewFields = 'no,line,start,bytes,flagged';
function filterSql(f: JsonFilters) {
  if (rangeError(f)) throw new Error('Check the numeric range and line number.');
  const tests: string[] = [];
  const args: (string | number)[] = [];
  if (f.line) {
    tests.push('line=?');
    args.push(Number(f.line));
  }
  if (f.language) {
    const lang = normalizeLang(f.language);
    const choices = languageGroups.find((g) => g.split(' ').includes(lang))?.split(' ') ?? [lang];
    tests.push(
      '(' +
        choices
          .map(
            () => " (instr(','||language||',', ','||?||',')>0 OR instr(','||language, ','||?||'-')>0) ",
          )
          .join(' OR ') +
        ')',
    );
    for (const x of choices) args.push(x, x);
  }
  for (const k of numericKeys) {
    const min = f[(k + 'Min') as keyof JsonFilters];
    const max = f[(k + 'Max') as keyof JsonFilters];
    if (min) {
      tests.push(k + '>=?');
      args.push(Number(min));
    }
    if (max) {
      tests.push(k + '<=?');
      args.push(Number(max));
    }
  }
  if (f.reason === 'flagged') tests.push('flagged=1');
  if (f.reason === 'kept') tests.push('flagged=0');
  if (f.q) tests.push('no IN (SELECT no FROM hits)');
  return { suffix: tests.length ? ' WHERE ' + tests.join(' AND ') : '', args };
}
export class JsonIndex {
  readonly stamp: FileStamp;
  readonly gzip: boolean;
  readonly columns = new Map<string, Column>();
  count = 0;
  private readonly db: DatabaseSync;
  private readonly blocks: JsonBlocks;
  private readonly insert: StatementSync;
  private readonly byNo: StatementSync;
  private readonly addHit: StatementSync;
  private readonly matchBatch: StatementSync;
  private query = '';
  private searched = 0;
  private closed = false;
  private transaction = false;
  private cached?: { key: string; total: number; count: number };
  constructor(readonly opts: JsonOptions) {
    this.stamp = fileStamp(opts.file);
    this.gzip = /\.gz$/i.test(opts.file);
    this.db = new DatabaseSync('');
    try {
      this.db.exec(
        'PRAGMA trusted_schema=OFF;PRAGMA temp_store=FILE;PRAGMA cache_size=-12288;' +
          'PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;' +
          'CREATE TABLE rows(no INTEGER PRIMARY KEY,line INTEGER,start INTEGER,bytes INTEGER,language TEXT,quality REAL,duplicate REAL,tokens REAL,flagged INTEGER);' +
          'CREATE TABLE hits(no INTEGER PRIMARY KEY);',
      );
      this.insert = this.db.prepare('INSERT INTO rows VALUES(?,?,?,?,?,?,?,?,?)');
      this.byNo = this.db.prepare('SELECT ' + viewFields + ' FROM rows WHERE no=?');
      this.addHit = this.db.prepare('INSERT OR IGNORE INTO hits VALUES(?)');
      this.matchBatch = this.db.prepare(
        'SELECT no,start,bytes FROM rows WHERE no>? AND no<=? ORDER BY no LIMIT 256',
      );
      this.blocks = new JsonBlocks(this.db, opts.file, this.stamp.size, this.gzip);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  private begin() {
    if (!this.transaction) {
      this.db.exec('BEGIN');
      this.transaction = true;
    }
  }
  flush() {
    if (this.transaction) {
      this.db.exec('COMMIT');
      this.transaction = false;
    }
  }
  add(data: unknown, raw: Buffer, line: number, start: number) {
    const { fields } = this.opts;
    if (this.columns.size < 192) discoverColumns(data, fields, this.columns);
    const language = normalizeLang(value(pick(data, 'language', fields)).slice(0, 128));
    const quality = numeric(pick(data, 'quality', fields));
    const dup = pick(data, 'duplicate', fields);
    const duplicate = typeof dup === 'boolean' ? Number(dup) : numeric(dup);
    const tokens = numeric(pick(data, 'tokens', fields));
    const flagged = Number(isFlagged(data, fields));
    this.begin();
    const pos = this.blocks.append(raw, start);
    this.insert.run(
      this.count + 1,
      line,
      pos,
      raw.length,
      language,
      quality,
      duplicate,
      tokens,
      flagged,
    );
    this.count++;
    if (this.count % 4096 === 0) this.flush();
  }
  check() {
    try {
      checkFile(this.opts.file, this.stamp);
    } catch {
      throw Error('The dataset changed or is unavailable. Reopen it or rebuild the index.');
    }
  }
  private get(no: number) {
    const r = this.byNo.get(no) as unknown as Entry | undefined;
    if (!r) throw new Error('Record is not indexed.');
    return r;
  }
  raw(row: Entry) {
    return this.blocks.get(row.start, row.bytes);
  }
  single(no: number) {
    return this.raw(this.get(no));
  }

  // A text search runs incrementally. Only matching ordinals are kept, never an
  // extra copy of all strings. Reusing the query only searches newly scanned rows.
  async search(q: string, current: () => boolean, update: (n: number, total: number) => void) {
    const key = q.toLowerCase();
    if (key !== this.query) {
      this.db.exec('DELETE FROM hits');
      this.query = key;
      this.searched = 0;
    }
    if (!key) return true;
    let tick = performance.now(),
      last = tick;
    while (this.searched < this.count) {
      if (!current() || this.closed) return false;
      const batch = this.matchBatch.all(this.searched, this.count) as unknown as Entry[];
      if (!batch.length) throw Error('Search could not read the index.');
      for (const r of batch) {
        if (this.raw(r).toString('utf8').toLowerCase().includes(key)) {
          this.begin();
          this.addHit.run(r.no);
        }
        this.searched = r.no;
        if (performance.now() - tick > 20) {
          if (tick - last > 200) {
            update(this.searched, this.count);
            last = tick;
          }
          await yieldNow();
          if (!current() || this.closed) return false;
          tick = performance.now();
        }
      }
    }
    this.flush();
    return true;
  }
  page(req: JsonRequest): JsonPage {
    this.check();
    const { suffix, args } = filterSql(req.filters);
    const key = JSON.stringify(req.filters);
    const total = !suffix
      ? this.count
      : this.cached?.key === key && this.cached.count === this.count
        ? this.cached.total
        : Number(this.db.prepare('SELECT count(*) AS n FROM rows' + suffix).get(...args)!.n);
    this.cached = { key, total, count: this.count };
    const page = Math.max(1, Math.min(req.page, Math.ceil(total / req.size)));
    const start = (page - 1) * req.size;
    const sql =
      'SELECT ' +
      viewFields +
      ' FROM rows' +
      (suffix ? suffix + ' ORDER BY no LIMIT ? OFFSET ?' : ' WHERE no>? ORDER BY no LIMIT ?');
    const data = this.db
      .prepare(sql)
      .all(...args, ...(suffix ? [req.size, start] : [start, req.size])) as unknown as Entry[];
    const fields = Array.from(this.columns.values());
    const known = req.columns.filter((k) => this.columns.has(k));
    const columns = known.length ? known : defaultColumns(fields);
    const cells = cellsFor(columns);
    const rows = data.map((r) => ({
      no: r.no,
      line: r.line,
      bytes: r.bytes,
      flagged: !!r.flagged,
      cells: cells(tableData(this.raw(r).toString('utf8'))),
    }));
    return { ...req, columns, fields, scanned: this.count, page, total, rows };
  }
  detail(no: number, textKey: string): JsonDetail {
    this.check();
    const row = this.get(no);
    const raw = this.raw(row).toString('utf8');
    const preview = clip(raw, this.opts.previewBytes);
    return {
      no,
      line: row.line,
      bytes: row.bytes,
      source: preview.s,
      clipped: preview.clipped,
      ...longText(JSON.parse(raw), this.opts.fields, textKey, this.opts.previewBytes),
    };
  }
  *matching(filters: JsonFilters) {
    const { suffix, args } = filterSql(filters);
    const stmt = this.db.prepare(
      'SELECT ' +
        viewFields +
        ' FROM rows' +
        suffix +
        (suffix ? ' AND ' : ' WHERE ') +
        'no>? ORDER BY no LIMIT 512',
    );
    let cursor = 0;
    for (;;) {
      const rows = stmt.all(...args, cursor) as unknown as Entry[];
      if (!rows.length) break;
      for (const row of rows) {
        cursor = row.no;
        yield this.raw(row);
      }
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.blocks.close();
    } finally {
      this.db.close();
    }
  }
}
