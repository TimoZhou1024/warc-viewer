import { DatabaseSync, type StatementSync } from 'node:sqlite';
import {
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
  unlinkSync,
  utimesSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileStamp, type FileStamp, type SidecarRow } from './analysis';
import type { RecordRow, ListRow, PageRequest, Page, Filters, Options } from './types';

const CACHE_VERSION = 'warc-v3';
const cacheName = /^[0-9a-f]{64}\.[0-9a-f-]{36}\.sqlite$/;
const schema =
  'no INTEGER PRIMARY KEY,offset INTEGER,innerOffset INTEGER,headerBytes INTEGER,length INTEGER,kind TEXT,rid TEXT,url TEXT,domain TEXT,date TEXT,status TEXT,mime TEXT,language TEXT,truncated TEXT';
const columns = schema.split(',').map((s) => s.split(' ')[0]);
function keyFor(file: string, stamp: FileStamp) {
  const h = createHash('sha256').update(CACHE_VERSION).update(file).update(JSON.stringify(stamp));
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8192);
    for (const pos of new Set([0, Math.max(0, stamp.size - buf.length)])) {
      const read = readSync(fd, buf, 0, buf.length, pos);
      h.update(buf.subarray(0, read));
    }
    return h.digest('hex');
  } finally {
    closeSync(fd);
  }
}
function existing(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile() && cacheName.test(f.name))
      .flatMap((f) => {
        const path = join(dir, f.name);
        try {
          const { size, mtimeMs } = statSync(path);
          return [{ path, name: f.name, mtimeMs, size }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}
// Keep only viewer-created indexes. Files open in another host may be busy.
export function pruneCache(dir: string, clearAll = false, exclude?: string) {
  let size = 0,
    removed = 0,
    busy = 0;
  for (const entry of existing(dir)) {
    size += entry.size;
    if (entry.path === exclude) continue;
    if (clearAll || size > 512 * 1024 * 1024 || Date.now() - entry.mtimeMs > 7 * 86400000) {
      try {
        unlinkSync(entry.path);
        removed++;
      } catch {
        busy++;
      }
    }
  }
  return { removed, busy };
}

export const languageGroups = [
  'en eng',
  'zh zho chi cmn',
  'ja jpn',
  'ko kor',
  'de deu ger',
  'fr fra fre',
  'es spa',
  'ru rus',
  'it ita',
  'pt por',
  'ar ara',
  'hi hin',
  'tr tur',
  'nl nld dut',
  'pl pol',
  'sv swe',
  'vi vie',
  'id ind',
  'th tha',
  'uk ukr',
  'fa fas per',
  'he heb',
];
function where(f: Filters, matched: boolean) {
  const tests: string[] = [];
  const args: string[] = [];
  const add = (sql: string, ...v: string[]) => {
    tests.push(sql);
    args.push(...v);
  };
  if (f.q) add('instr(lower(r.url),lower(?))>0', f.q);
  if (f.position) {
    const q = f.position;
    if (/^#\d+$/.test(q)) add('r.no=?', q.slice(1));
    else if (/^@?\d+(?:\+\d+)?$/.test(q)) {
      const [offset, inner] = q.replace(/^@/, '').split('+');
      add('r.offset=?', offset);
      if (inner !== undefined) add('r.innerOffset=?', inner);
    } else add("trim(r.rid,'<>')=?", q.replace(/^<|>$/g, ''));
  }
  if (f.domain) {
    let domain = f.domain.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    try {
      domain = new URL('https://' + domain).hostname;
    } catch {
      /* literal match */
    }
    add("(r.domain=? OR substr(r.domain,-length(?)-1)='.'||?)", domain, domain, domain);
  }
  if (f.kind) add('r.kind=?', f.kind.toLowerCase());
  if (f.mime) add('instr(r.mime,?)>0', f.mime.toLowerCase());
  if (f.status) {
    if (/^[1-5]xx$/i.test(f.status)) add('substr(r.status,1,1)=?', f.status[0]);
    else add('r.status=?', f.status);
  }
  if (f.language) {
    const language = f.language.toLowerCase().replace(/_/g, '-');
    const lang = matched ? "coalesce(nullif(l.language,''), r.language)" : 'r.language';
    const choices = languageGroups.find((g) => g.split(' ').includes(language))?.split(' ') ?? [
      language,
    ];
    const tests = choices.map(
      () => "(instr(','||" + lang + "||',', ','||?||',')>0 OR instr(','||" + lang + ", ','||?||'-')>0)",
    );
    add('(' + tests.join(' OR ') + ')', ...choices.flatMap((x) => [x, x]));
  }
  if (f.analysis === 'matched') add(matched ? 'l.no IS NOT NULL' : '0');
  if (f.analysis === 'filtered') add(matched ? 'l.filtered=1' : '0');
  if (f.analysis === 'missing' && matched) add('l.no IS NULL');
  return { clause: tests.length ? ' WHERE ' + tests.join(' AND ') : '', args };
}
const sideColumns =
  'key TEXT PRIMARY KEY,line INTEGER,start INTEGER,bytes INTEGER,filtered INTEGER,language TEXT';
export class ArchiveIndex {
  readonly db: DatabaseSync;
  readonly stamp: FileStamp;
  readonly gzip: boolean;
  readonly cached: boolean;
  readonly path?: string;
  readonly kinds = new Set<string>();
  count = 0;
  private put?: StatementSync;
  private staging?: StatementSync;
  private linked = 0;
  private hasAnalysis = false;
  private transaction = false;
  private complete = false;
  private closed = false;
  constructor(readonly opts: Options) {
    this.stamp = fileStamp(opts.file);
    const fd = openSync(opts.file, 'r');
    const sig = Buffer.alloc(2);
    try {
      readSync(fd, sig, 0, 2, 0);
    } finally {
      closeSync(fd);
    }
    this.gzip = sig[0] === 31 && sig[1] === 139;
    let database: DatabaseSync | undefined;
    const dir = opts.cacheDir;
    if (dir) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        pruneCache(dir);
        const key = keyFor(opts.file, this.stamp);
        if (!opts.rebuild) {
          for (const f of existing(dir).filter((f) => f.name.startsWith(key + '.'))) {
            let candidate: DatabaseSync | undefined;
            try {
              candidate = new DatabaseSync(f.path, { readOnly: true });
              if (candidate.prepare('PRAGMA user_version').get()?.user_version === 1) {
                const count = Number(candidate.prepare('SELECT count(*) AS n FROM rec').get()!.n);
                const kinds = candidate.prepare('SELECT kind FROM kinds').all();
                candidate.prepare('SELECT ' + columns.join(',') + ' FROM rec LIMIT 1').get();
                if (!count || !kinds.length) throw new Error('Incomplete index.');
                this.count = count;
                for (const k of kinds) this.kinds.add(String(k.kind));
                this.path = f.path;
                database = candidate;
                try {
                  const now = new Date();
                  utimesSync(f.path, now, now);
                } catch {
                  /* read-only cache */
                }
                break;
              }
            } catch {
              /* An incomplete cache is never authoritative. */
            }
            candidate?.close();
          }
        }
        if (!database) {
          this.path = join(dir, key + '.' + randomUUID() + '.sqlite');
          closeSync(openSync(this.path, 'wx', 0o600));
          database = new DatabaseSync(this.path);
        }
      } catch {
        this.path = undefined;
      }
    }
    this.cached = this.complete = !!database && this.count > 0;
    this.db = database ?? new DatabaseSync('');
    this.db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA cache_size=-8192; PRAGMA temp.cache_size=-4096',
    );
    if (!this.cached) {
      this.db.exec(
        'PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE rec(' +
          schema +
          ');CREATE TABLE kinds(kind TEXT PRIMARY KEY);',
      );
      this.put = this.db.prepare('INSERT INTO rec VALUES(' + columns.map(() => '?').join(',') + ')');
    }
    this.db.exec(
      'CREATE TEMP TABLE linked(no INTEGER PRIMARY KEY,' + sideColumns.replace(' PRIMARY KEY', '') + ')',
    );
  }
  add = (r: RecordRow) => {
    if (!this.transaction) {
      this.db.exec('BEGIN');
      this.transaction = true;
    }
    this.put!.run(...columns.map((c) => r[c as keyof RecordRow]));
    this.count = r.no;
    if (this.kinds.size < 200) this.kinds.add(r.kind);
    if (this.count % 1000 === 0) this.commit();
  };
  private commit() {
    if (this.transaction) {
      this.db.exec('COMMIT');
      this.transaction = false;
    }
  }
  discardAfter(verified: number) {
    if (verified >= this.count || this.closed) return;
    this.db.prepare('DELETE FROM rec WHERE no>?').run(verified);
    this.db.prepare('DELETE FROM linked WHERE no>?').run(verified);
    this.count = verified;
    this.linked = Math.min(this.linked, verified);
    this.kinds.clear();
    for (const { kind } of this.db.prepare('SELECT DISTINCT kind FROM rec LIMIT 200').all())
      this.kinds.add(String(kind));
  }
  finish() {
    this.commit();
    const put = this.db.prepare('INSERT OR IGNORE INTO kinds VALUES(?)');
    for (const k of this.kinds) put.run(k);
    this.db.exec('PRAGMA user_version=1');
    this.complete = true;
    if (this.opts.cacheDir) pruneCache(this.opts.cacheDir, false, this.path);
  }
  beginAttach() {
    this.db.exec(
      'DROP TABLE IF EXISTS temp.staging; CREATE TEMP TABLE staging(' + sideColumns + ') WITHOUT ROWID',
    );
    this.staging = this.db.prepare(
      'INSERT INTO staging VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET line=0',
    );
  }
  stage = (row: SidecarRow) => {
    this.staging!.run(row.key, row.line, row.start, row.bytes, row.filtered, row.language);
  };
  finishAttach() {
    this.staging = undefined;
    const dup = Number(this.db.prepare('SELECT count(*) AS n FROM staging WHERE line=0').get()!.n);
    this.db.exec(
      'DELETE FROM staging WHERE line=0;DROP TABLE IF EXISTS temp.side;ALTER TABLE temp.staging RENAME TO side;DELETE FROM linked;',
    );
    this.linked = 0;
    this.hasAnalysis = true;
    this.linkNew();
    return {
      duplicates: dup,
      count: Number(this.db.prepare('SELECT count(*) AS n FROM side').get()!.n),
    };
  }
  detach() {
    this.hasAnalysis = false;
    this.linked = 0;
    this.staging = undefined;
    this.db.exec(
      'DROP TABLE IF EXISTS temp.side; DROP TABLE IF EXISTS temp.staging; DELETE FROM linked;',
    );
  }
  private linkNew() {
    if (!this.hasAnalysis || this.linked === this.count) return;
    // Look up only records added since the previous page, strongest identifier first.
    const keys = [
      ["'i:'||trim(r.rid,'<>')", "r.rid<>''"],
      ["'o:'||r.offset||':'||r.innerOffset", '1'],
      ["'u:'||r.url", "r.url<>'' AND r.kind IN ('response','resource','conversion','revisit')"],
    ];
    for (const [key, guard] of keys) {
      this.db
        .prepare(
          'INSERT OR IGNORE INTO linked SELECT r.no,s.* FROM rec r CROSS JOIN side s WHERE r.no>? AND ' +
            guard +
            ' AND s.key=' +
            key,
        )
        .run(this.linked);
    }
    this.linked = this.count;
  }
  private query(f: Filters) {
    this.linkNew();
    const matched = this.hasAnalysis;
    const { clause, args } = where(f, matched);
    const from = ' FROM rec r' + (matched ? ' LEFT JOIN linked l ON r.no=l.no' : '') + clause;
    const fields = columns
      .map((c) =>
        matched && c === 'language'
          ? "coalesce(nullif(l.language,''),r.language) AS language"
          : 'r.' + c,
      )
      .join(',');
    const list =
      'SELECT ' +
      fields +
      (matched
        ? ',(l.no IS NOT NULL) matched,coalesce(l.filtered,0) filtered'
        : ',0 matched,0 filtered') +
      from +
      ' ORDER BY r.no';
    return { list, from, args, clause };
  }
  page(request: PageRequest): Page {
    const { list, from, args, clause } = this.query(request.filters);
    const total = clause
      ? Number(this.db.prepare('SELECT count(*) AS n' + from).get(...args)!.n)
      : this.count;
    const page = Math.max(1, Math.min(request.page, Math.ceil(total / request.size)));
    const rows = this.db
      .prepare(list + ' LIMIT ? OFFSET ?')
      .all(...args, request.size, (page - 1) * request.size) as unknown as ListRow[];
    return { ...request, page, rows, total, scanned: this.count, kinds: [...this.kinds] };
  }
  get(no: number) {
    const r = this.db.prepare('SELECT * FROM rec WHERE no=?').get(no) as unknown as
      RecordRow | undefined;
    if (!r) throw new Error('Record is not indexed.');
    return r;
  }
  lookup(no: number) {
    this.linkNew();
    return this.hasAnalysis
      ? (this.db.prepare('SELECT * FROM linked WHERE no=?').get(no) as unknown as SidecarRow | undefined)
      : undefined;
  }
  *all(filters: Filters) {
    const { list, args } = this.query(filters);
    const through = this.count;
    let cursor = 0;
    const stmt = this.db.prepare('SELECT * FROM (' + list + ') WHERE no>? AND no<=? LIMIT 500');
    for (;;) {
      const batch = stmt.all(...args, cursor, through) as unknown as ListRow[];
      if (!batch.length) return;
      for (const row of batch) {
        cursor = row.no;
        yield row;
      }
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.commit();
    this.db.close();
    if (!this.complete && this.path) {
      try {
        unlinkSync(this.path);
      } catch {
        /* closed by another window */
      }
    }
  }
}
