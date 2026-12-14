# WARC Viewer

Browse large web archives and JSON Lines datasets in VS Code. Open a Common Crawl file to compare HTML with extracted and cleaned text, or browse a standalone `.jsonl.gz` file to find and export records by language, quality, duplication and token count.

在 VS Code 里流式浏览 WARC 和 JSONL 数据集。右键点击 `.jsonl.gz`，选择 **WARC Viewer: 打开 JSONL 数据集…** 即可独立浏览。打开 `.warc.gz` 后点 **关联 JSONL**，可以并排查看 HTML、APO 抽取正文和清洗结果。中文说明见下方。

## Try it in a minute

1. Run **WARC Viewer: Open Sample Archive** from the Command Palette. The bundled example has 28 synthetic records and 20 illustrative analysis rows.
2. Select the first response. In **Compare**, switch between **HTML** and **Reader**. Red strike-through marks lines removed from the extraction. Green highlights mark additions.
3. Select record 3. Its cleaned text is intentionally empty. The filter reason and the zero token count come from the sample analysis file.
4. Open your own `.warc.gz` or `.warc` from Explorer. If another editor handles the file, choose **Reopen Editor With… → WARC Viewer** or run **WARC Viewer: Open Archive…**.

VS Code desktop 1.101.0 or newer is required, including 1.103.1. The extension uses VS Code's bundled Node.js runtime. It needs no local Python installation, external database, service or API key.

## Browse JSONL without an archive

Run **WARC Viewer: Open Sample JSONL Dataset** for 72 synthetic examples. To open your own file, right-click `.jsonl`, `.ndjson`, `.jsonl.gz` or `.ndjson.gz` in Explorer and choose **WARC Viewer: Open JSONL Dataset…**. You can also use **Open With… → WARC Viewer · JSONL**. Your default editor stays unchanged. To make it the default for compressed JSON Lines only, merge these two entries into your existing VS Code settings.

```json
{
  "workbench.editorAssociations": {
    "*.jsonl.gz": "warcViewer.jsonl",
    "*.ndjson.gz": "warcViewer.jsonl"
  }
}
```

- **Search** matches a case-insensitive substring of the original JSON line, including field names and escape sequences. Each new query reads the indexed rows. For an exact location, enter the original one-based line number. No URL or WARC record ID is required.
- **Ranges** applies inclusive minimums and maximums to quality, duplication and token count. Missing values do not pass numeric bounds. Use the filter-reason menu to isolate flagged records. In the sample, language `zh`, minimum quality `0.85`, maximum duplication `0.1` and at least `30` tokens yield seven rows.
- **Columns** lets you pick up to 12 fields in selection order. The table discovers up to 192 fields, including nested keys up to six levels deep. Use the sliders to override detected metric and text paths. Applying a new mapping rebuilds the temporary index.
- **Formatted JSON**, **Text** and **Raw line** show the selected row. Text mode supports strings, lists of strings and chat messages with a string `content` property. Pick a different text field using the dropdown. Formatting preserves source numbers, including large integer IDs. Very large or deeply nested previews fall back to source text.
- **Export** becomes available once indexing finishes. It saves all matching valid rows, across every page, as JSONL or JSONL.GZ. The detail toolbar saves a single JSON record. Full exports keep the original values and field order, remove a leading file BOM and use LF line endings. Preview limits do not truncate exports.

Supply UTF-8 with one JSON value per line. Empty lines are ignored. Invalid UTF-8, malformed JSON and lines over 16 MiB are skipped and counted with sample line numbers. An incomplete gzip stream disables bulk export. Plain files are read by offset. For gzip, a temporary SQLite file on the workspace host stores compressed blocks of valid rows so that later selections do not repeatedly inflate the whole file. Allow temporary disk space for these blocks and the index. They are released on close and rebuilt on reopen, independently of the WARC cache setting.

## Find a capture

| Control | What it matches |
| --- | --- |
| Search URL | Literal substring of the target URI. Press `/` to focus. |
| Domain | An exact host and its subdomains. `example.org` includes `news.example.org`. |
| Record type | Response, request, metadata, revisit and other types found in the archive. |
| Language | Capture metadata, HTTP headers, a basic HTML language hint, or the attached analysis. Examples include `zh`, `zho` and `en`. No language model runs. |
| HTTP status | An exact code such as `404` or a group such as `2xx`. |
| More filters | MIME substring, analysis status, or location. Use `#42` for a record number, `123456` for a file byte offset, `123456+128` for a position inside a gzip member, or paste the record ID. |

Use **↑** and **↓** on the list to move between records. Double-click a row to expand details. Drag the divider to resize the table. Filtered export includes all matching rows indexed so far, across pages. The record size is the WARC Content-Length, including any embedded HTTP headers.

## Inspect and save

- **Compare** shows the captured HTML next to an offline reading view. Attach an analysis file to view APO and cleaned text instead. Hide the APO column for a direct source-to-clean comparison. Toggle proportional scrolling or line changes as needed.
- **Payload** shows decoded source text or a 4 KiB hex preview for binary data. **WARC headers** and **HTTP headers** are available separately.
- The download control in the detail toolbar saves a full decoded payload or a single uncompressed WARC record with a normalized trailing separator. The header download control exports a filtered JSONL index. The source archive remains read-only.

The reader recreates a limited set of text elements without page scripts, active links, embedded frames, styles or network resources. It is designed for textual inspection. It does not reproduce the original layout, fetch missing resources, or resolve revisit references. Treat exported HTML and binary files as untrusted content if you open them elsewhere.

## Attach extraction and cleaning results

Choose **Attach JSONL** and select a UTF-8 `.jsonl`, `.ndjson` or gzip-compressed equivalent on the workspace host. Supply one JSON object per line. Keep the analysis file specific to the open archive when matching by offset.

```json
{"warc_record_id":"<urn:uuid:02b07d52-341a-49e3-ae49-000000000001>","apo_text":"Navigation\nField notes","clean_text":"Field notes","language":"en","quality_score":0.94,"duplicate_ratio":0.08,"token_count":2,"filter_reason":""}
```

Each input row uses its strongest available key. The extension looks up **record ID**, then **offset and optional innerOffset**, then **exact URL**. Angle brackets around record IDs are optional. URL-only rows can apply to multiple captures of the same URL, and only match response, resource, conversion and revisit records. Use IDs to distinguish captures. Duplicate analysis keys are excluded. Blank lines are ignored. Invalid rows, missing keys and lines over 16 MiB are counted as skipped.

Use the sliders button to map fields in the current editor. Blank inputs use common aliases. For example, `extracted_text` and `text` can supply APO, and `cleaned_text` can supply cleaned text. A configured field overrides automatic aliases for that field. **Copy settings JSON** provides a reusable configuration for VS Code settings.

```json
{
  "warcViewer.analysisFields": {
    "recordId": "source.warc_id",
    "offset": "source.offset",
    "innerOffset": "source.inner_offset",
    "url": "source.url",
    "language": "meta.lang",
    "apo": "doc.extracted",
    "clean": "doc.final",
    "duplicate": "scores.dup",
    "quality": "scores.quality",
    "tokens": "stats.tokens",
    "reason": "filter.reasons"
  }
}
```

The extension displays supplied results. It does not run APO, tokenize, deduplicate or calculate quality scores. A missing field and an empty string are shown separately. An analysis row with a nonempty filter reason is marked as filtered. Changes are compared by line after normalizing whitespace. Large comparisons skip highlighting to keep the editor responsive.

## Large files and remote workspaces

- Background indexing streams WARC content into a metadata-only SQLite index. Pause and resume while browsing the records already indexed. A damaged archive stops the scan and reports the failure. Rebuild after replacing or repairing a file.
- Supported names include `.warc`, `.warc.gz`, `.warc.wet[.gz]` and `.warc.wat[.gz]`. The scanner recognizes WARC 1.0 and 1.1. It uses physical offsets for uncompressed records and gzip member offsets plus inner positions for compressed records. A single gzip member spanning many records can require replay from the member start. When attaching analysis to a WARC, plain JSONL is faster for random lookups. Attached JSONL.GZ is reread from its start.
- HTTP decoding supports chunked transfer, gzip, deflate and Brotli. Unsupported or corrupt encodings show a warning with stored bytes when possible. Header parsing is bounded to 128 KiB per WARC or HTTP header. WARC segments are listed individually.
- With [Remote SSH](https://code.visualstudio.com/docs/remote/ssh), install the extension on the SSH host and open files there. The extension runs in the workspace extension host. The archive and metadata index stay there. Rows, selected previews and messages are sent to the VS Code client for display. There is no extension telemetry or external service. Virtual file providers and browser-only editors are unsupported.
- Saved indexes contain URLs and capture metadata. They reside under the extension's storage directory on the workspace host. On reuse, the extension checks the path, file metadata and samples from both ends. It prunes older caches after seven days or when the total exceeds about 512 MiB. **WARC Viewer: Clear Saved Indexes** removes saved indexes. Close active editors first. Analysis data is linked for the current editor, without copying full result text into the persistent index.

| Setting | Default | Effect |
| --- | --- | --- |
| `warcViewer.pageSize` | `50` | 10 to 250 records per page |
| `warcViewer.previewKiB` | `512` | 16 to 4096 KiB per text preview. Full exports ignore this cap. |
| `warcViewer.cacheIndex` | `true` | Reuse completed WARC metadata indexes. Standalone JSONL indexes are always temporary. |
| `warcViewer.interfaceLanguage` | `auto` | Follow VS Code, or choose `en` or `zh-CN` |
| `warcViewer.analysisFields` | `{}` | Persistent JSON field mappings |

Reopen the archive after changing settings, or reattach the analysis file after changing its field mappings.

## 中文使用说明

### 独立浏览 JSONL

1. 支持 VS Code 1.101.0 及以上版本，包含 1.103.1。运行 **WARC Viewer: 打开 JSONL 示例数据集**，或者在资源管理器中右键文件，选择 **WARC Viewer: 打开 JSONL 数据集…**。四种格式均可选用此编辑器。若希望双击压缩 JSONL 时默认打开，参考上面的 `workbench.editorAssociations` 设置。
2. 按 `/` 搜索原始行，输入行号定位，用方向键翻阅。可搜索全部已索引的原始 JSON 内容，每次更换关键词需要扫描数据。点击 **选择列** 可显示嵌套字段。点击滑杆图标可指定自定义路径并重建临时索引。
3. 示例中语言填 `zh`，展开 **数值筛选**，分别将质量分下限、重复度上限和 Tokens 下限设为 `0.85`、`0.1` 和 `30`，可筛出 7 行。选中一条记录后，点击 **正文** 阅读长文本，或切换 **格式化 JSON** 与 **原始行** 核对内容。
4. 扫描完成后，点击 **导出** 保存跨页的全部匹配记录，支持 JSONL 和 JSONL.GZ。详情栏的下载按钮保存单条完整 JSON。空行、无效行和超过 16 MiB 的行会跳过。独立浏览压缩数据时会在工作区主机上临时保存分块压缩的有效记录及索引，关闭编辑器后释放。

### 浏览 WARC 并关联分析结果

1. 在命令面板运行 **WARC Viewer: 打开示例归档**。第一条可查看导航和页脚被删除的情况，第三条展示整页被过滤、正文为空和 token 数为零的情况。示例指标均为演示值。
2. 双击 `.warc.gz` 或 `.warc`。扫描期间即可翻页或暂停。按 `/` 搜索 URL，用上下方向键切换记录。域名包含子域，状态码可用 `200` 或 `4xx`，语言可用 `zh` 或 `eng`。展开筛选后可以输入 `#42`、文件偏移量、`偏移量+成员内位置` 或记录 ID。
3. 点击 **关联 JSONL**，选择当前归档对应的分析文件。建议按 `warc_record_id` 匹配，也支持 `offset`、`innerOffset` 和 `url`。同一个 URL 多次抓取时优先用 ID。重复的分析键会被排除。每行一个 UTF-8 JSON 对象，单行上限 16 MiB。
4. 用顶部的滑杆按钮填写 `doc.extracted`、`doc.final` 等路径，点击 **应用映射**。设置只作用于当前编辑器，长期使用可复制到 VS Code 设置。质量分、重复度、token 数和过滤原因均读取自关联文件，插件不运行抽取或评分模型。
5. 在 **正文对照** 中切换 HTML 和离线阅读视图。点击分栏按钮隐藏 APO 列，即可直接对照原始 HTML 和清洗结果。红色删除线表示删去的行，绿色表示新增的行。详情区的下载按钮可保存完整正文或单条 WARC，顶部下载按钮可导出当前筛选结果。
6. Remote SSH 下请安装到远程主机，再打开远程归档。文件、索引和解析任务留在工作区主机，当前页和所选预览会传到本地界面。若不希望持久保存 URL 等索引信息，请关闭 `warcViewer.cacheIndex` 并运行 **WARC Viewer: 清除已保存的索引**。

阅读视图只还原文本结构。归档脚本不会运行，外部资源不会加载。大文件优先使用逐条压缩的 WARC 和未压缩的 JSONL。整个文件共用一个 gzip 压缩段时，跳转到靠后的记录可能较慢。
