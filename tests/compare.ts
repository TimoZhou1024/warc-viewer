import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { ArchiveIndex } from '../src/storage';
import { scanFile } from '../src/input';
import { WarcParser } from '../src/warc';
import { payloadStream } from '../src/payload';
import { emptyFilters } from '../src/types';

async function main() {
  const file = process.argv[2];
  const db = new ArchiveIndex({ file, rebuild: true, previewBytes: 65536 });
  let count = 0;
  try {
    const parser = new WarcParser(db.gzip, db.add);
    await scanFile(file, db.stamp.size, db.gzip, parser.push, () => undefined);
    parser.finish();
    db.finish();
    for (const row of db.all(emptyFilters)) {
      const hash = createHash('sha256');
      for await (const chunk of payloadStream(file, db.gzip, row)) hash.update(chunk);
      const { kind, url, rid, status, length, offset } = row;
      const data = { kind, url, rid, status, length, offset, sha256: hash.digest('hex') };
      if (!process.stdout.write(JSON.stringify(data) + '\n')) await once(process.stdout, 'drain');
      count++;
    }
    if (count !== db.count) throw new Error('Incomplete output');
  } finally {
    db.close();
  }
}
process.exitCode = 1;
main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch((e) => console.error(e));
