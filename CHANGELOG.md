# WARC Viewer changelog

## 0.2.0

- Browse JSONL, NDJSON and their gzip-compressed forms without opening a WARC file. Use Explorer or Open With to preserve your existing default editor.
- Choose columns, inspect formatted JSON and long text, filter by language and numeric ranges, and save original rows across pages as JSONL or JSONL.GZ.
- Navigate large gzip datasets with an editor-scoped block index. Inspect skipped line counts and pause or resume while indexing.
- Run the bundled JSONL sample. WARC comparison and attached analysis remain available.
- Lower the minimum VS Code version from 1.106.0 to 1.101.0, including 1.103.1.

## 0.1.0

Initial release for VS Code desktop and workspace extension hosts.

- Browse WARC, WARC.GZ and WARC-based WET and WAT files while a background worker indexes them.
- Filter by capture metadata, find a record by number, ID or offset, and export a filtered JSONL index.
- Inspect WARC and HTTP headers, preview HTML or offline text, and save a full payload or one uncompressed WARC record.
- Attach JSONL analysis results, map nested fields, compare extracted and cleaned text, and inspect line changes and metrics.
- Switch between English and Simplified Chinese. Try the built-in example without a download.
