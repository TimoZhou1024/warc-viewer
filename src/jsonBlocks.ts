import { closeSync, openSync, readSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

const BLOCK = 1024 * 1024;

// Regular JSONL uses direct reads with a small read-ahead cache. For gzip,
// re-block valid lines while streaming so a late row takes a bounded seek.
// The compressed blocks live only in the editor's anonymous SQLite file.
export class JsonBlocks {
  private readonly fd?: number;
  private readonly insert?: StatementSync;
  private readonly find?: StatementSync;
  private pending: Buffer = Buffer.alloc(0);
  private written = 0;
  private readonly cache = new Map<number, Buffer>();
  constructor(
    db: DatabaseSync,
    file: string,
    private readonly size: number,
    gzip: boolean,
  ) {
    if (!gzip) {
      this.fd = openSync(file, 'r');
      return;
    }
    this.pending = Buffer.allocUnsafe(BLOCK);
    db.exec('CREATE TABLE chunks(block INTEGER PRIMARY KEY, bytes BLOB NOT NULL)');
    this.insert = db.prepare('INSERT INTO chunks VALUES(?,?)');
    this.find = db.prepare('SELECT bytes FROM chunks WHERE block=?');
  }
  append(raw: Buffer, original: number) {
    if (this.fd !== undefined) return original;
    const start = this.written;
    let at = 0;
    while (at < raw.length) {
      const inside = this.written % BLOCK;
      const n = Math.min(BLOCK - inside, raw.length - at);
      raw.copy(this.pending, inside, at, at + n);
      this.written += n;
      at += n;
      if (inside + n === BLOCK) {
        this.insert!.run(this.written / BLOCK - 1, deflateRawSync(this.pending, { level: 1 }));
        // Readers may still be writing a view on the old block to an export stream.
        this.pending = Buffer.allocUnsafe(BLOCK);
      }
    }
    return start;
  }
  private load(block: number) {
    if (this.fd === undefined && block === Math.floor(this.written / BLOCK))
      return this.pending.subarray(0, this.written % BLOCK);
    let buf = this.cache.get(block);
    if (buf) {
      this.cache.delete(block);
      this.cache.set(block, buf);
      return buf;
    }
    if (this.fd !== undefined) {
      const start = block * BLOCK;
      const size = Math.min(BLOCK, this.size - start);
      if (size <= 0) throw Error('JSONL data is no longer available. Rebuild the index.');
      buf = Buffer.allocUnsafe(size);
      let n = 0;
      while (n < size) {
        const read = readSync(this.fd, buf, n, size - n, start + n);
        if (!read) throw Error('JSONL file truncated. Rebuild the index.');
        n += read;
      }
    } else {
      const found = this.find!.get(block);
      if (!found) throw Error('Incomplete temporary block. Rebuild the index.');
      buf = inflateRawSync(found.bytes as Uint8Array, { maxOutputLength: BLOCK });
    }
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(block, buf);
    return buf;
  }
  get(start: number, length: number): Buffer {
    let pos = start,
      remain = length;
    const chunks: Buffer[] = [];
    while (remain > 0) {
      const buf = this.load(Math.floor(pos / BLOCK)),
        i = pos % BLOCK;
      const n = Math.min(buf.length - i, remain);
      if (n <= 0) throw Error('Incomplete record. Rebuild the index.');
      if (n === length) return buf.subarray(i, i + n);
      chunks.push(buf.subarray(i, i + n));
      remain -= n;
      pos += n;
    }
    return Buffer.concat(chunks, length);
  }
  close() {
    if (this.fd !== undefined) closeSync(this.fd);
    this.cache.clear();
    this.pending = Buffer.alloc(0);
  }
}
