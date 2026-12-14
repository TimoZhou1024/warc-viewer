"""Compare records against Python warcio on a local record-at-a-time WARC."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

from warcio.archiveiterator import ArchiveIterator


def check(path):
    root = Path(__file__).resolve().parent.parent
    (root / '.test').mkdir(exist_ok=True)
    script = root / '.test' / 'compare.cjs'
    subprocess.run([
        'node', '-e',
        "require('esbuild').buildSync({entryPoints:['tests/compare.ts'],"
        "platform:'node',bundle:true,outfile:'.test/compare.cjs'})",
    ], cwd=root, check=True)
    count = 0
    with subprocess.Popen(['node', str(script), str(path)], cwd=root,
                          stdout=subprocess.PIPE, text=True, encoding='utf8') as process:
        try:
            with path.open('rb') as src:
                archive = ArchiveIterator(src)
                for r in archive:
                    count += 1
                    h = r.rec_headers
                    status = ''
                    if r.rec_type == 'response' and r.http_headers:
                        status = r.http_headers.get_statuscode() or ''
                    digest = hashlib.sha256()
                    stream = r.content_stream()
                    for buf in iter(lambda: stream.read(65536), b''):
                        digest.update(buf)
                    expected = {
                        'offset': archive.get_record_offset(),
                        'kind': r.rec_type,
                        'url': (h.get_header('WARC-Target-URI') or '').strip('<>'),
                        'rid': h.get_header('WARC-Record-ID') or '',
                        'length': int(h.get_header('Content-Length')),
                        'status': status,
                        'sha256': digest.hexdigest(),
                    }
                    line = process.stdout.readline()
                    if not line:
                        raise RuntimeError(f'Extension output ended at record {count - 1}')
                    actual = json.loads(line)
                    mismatches = [k for k, v in expected.items() if actual.get(k) != v]
                    if mismatches:
                        raise ValueError(f'Record {count} differs on {mismatches}')
            if process.stdout.readline():
                raise ValueError('Extension output has more rows than warcio')
            if process.wait() or not count:
                raise RuntimeError('No complete comparison')
        finally:
            if process.poll() is None:
                process.terminate()
    print(f'Matched {count} records including offsets and payload SHA-256.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python scripts/verify-archive.py FILE.warc.gz')
    check(Path(sys.argv[1]).resolve())
