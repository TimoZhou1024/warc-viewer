import { gzipSync, brotliCompressSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dir = fileURLToPath(new URL('../samples/', import.meta.url));
mkdirSync(dir, { recursive: true });
const records = [],
  results = [];
function record({
  kind = 'response',
  url = '',
  mime = 'text/html; charset=UTF-8',
  data = '',
  status = '200 OK',
  lang = '',
  headers = [],
  coding = '',
  analysis = null,
}) {
  const index = records.length + 1;
  const rid = '<urn:uuid:02b07d52-341a-49e3-ae49-' + String(index).padStart(12, '0') + '>';
  let body = Buffer.from(data),
    type = mime;
  if (kind === 'response' || kind === 'request') {
    const request = kind === 'request';
    type = 'application/http; msgtype=' + kind;
    if (coding === 'gzip') body = gzipSync(body);
    if (coding === 'br') body = brotliCompressSync(body);
    const h = [
      request ? 'GET ' + new URL(url).pathname + ' HTTP/1.1' : 'HTTP/1.1 ' + status,
      ...(request
        ? ['Host: ' + new URL(url).host, 'User-Agent: ArchiveExample/1.0']
        : ['Content-Type: ' + mime, 'Content-Length: ' + body.length]),
      ...(lang ? ['Content-Language: ' + lang] : []),
      ...(coding ? ['Content-Encoding: ' + coding] : []),
      ...headers,
    ];
    body = Buffer.concat([Buffer.from(h.join('\r\n') + '\r\n\r\n'), body]);
  }
  const h = [
    'WARC/1.1',
    'WARC-Type: ' + kind,
    'WARC-Record-ID: ' + rid,
    'WARC-Date: 2026-07-18T09:12:' + String(index).padStart(2, '0') + 'Z',
    ...(url ? ['WARC-Target-URI: ' + url] : []),
    'Content-Type: ' + type,
    'Content-Length: ' + body.length,
  ];
  const raw = Buffer.concat([Buffer.from(h.join('\r\n') + '\r\n\r\n'), body, Buffer.from('\r\n\r\n')]);
  records.push(gzipSync(raw));
  if (analysis) results.push({ warc_record_id: rid, url, ...analysis });
}
const a = 'https://atlas.example.org/field-notes/tidal-pools';
const b = 'https://notes.example.org/garden/night-bloom';
const c = 'https://atlas.example.org/field-notes/ice';
const source =
  '潮间带观察手记\n退潮两小时后，浅水洼里仍能看到小鱼。岩石背面的水温，比向阳处低了三度。\n研究员在同一片礁石上标出三条样线，每隔十五分钟记录一次水温和盐度。';
record({
  url: a,
  lang: 'zh-CN',
  data: '<!doctype html>\n<html lang="zh-CN">\n<head><title>潮间带观察手记</title></head>\n<body>\n  <nav>自然笔记 · 首页 · 订阅</nav>\n  <article>\n    <h1>潮间带观察手记</h1>\n    <p>退潮两小时后，浅水洼里仍能看到小鱼。岩石背面的水温，比向阳处低了三度。</p>\n    <p>研究员在同一片礁石上标出三条样线，每隔十五分钟记录一次水温和盐度。</p>\n  </article>\n  <footer>相关推荐 · 收藏本站</footer>\n</body>\n</html>',
  analysis: {
    apo_text: '自然笔记 · 首页 · 订阅\n' + source + '\n相关推荐 · 收藏本站',
    clean_text: source,
    duplicate_ratio: 0.08,
    quality_score: 0.94,
    token_count: 87,
    filter_reason: '',
  },
});
record({
  url: b,
  lang: 'en',
  coding: 'gzip',
  data: '<!doctype html>\n<html lang="en">\n<body>\n  <nav>Garden notes / July</nav>\n  <h1>When the flowers open</h1>\n  <p>At sunset the white petals begin to unfold. By midnight they are fully open.</p>\n  <p>We returned at dawn and found three fresh pollen trails along the edge of each flower.</p>\n  <aside>Subscribe to the newsletter</aside>\n</body>\n</html>',
  analysis: {
    apo_text:
      'Garden notes / July\nWhen the flowers open\nAt sunset the white petals begin to unfold. By midnight they are fully open.\nWe returned at dawn and found three fresh pollen trails along the edge of each flower.\nSubscribe to the newsletter',
    clean_text:
      'When the flowers open\nAt sunset the white petals begin to unfold. By midnight they are fully open.\nWe returned at dawn and found three fresh pollen trails along the edge of each flower.',
    quality_score: 0.91,
    duplicate_ratio: 0.03,
    token_count: 44,
  },
});
record({
  url: 'https://atlas.example.org/archive',
  lang: 'zh',
  data: '<html><h1>归档索引</h1>\n<p>下一页</p>\n<p>下一页</p>\n<p>下一页</p></html>',
  analysis: {
    apo_text: '归档索引\n下一页\n下一页\n下一页',
    clean_text: '',
    quality_score: 0.13,
    duplicate_ratio: 0.88,
    token_count: 0,
    filter_reason: ['duplicate_navigation', 'too_short'],
  },
});
record({
  url: c,
  status: '301 Moved Permanently',
  headers: ['Location: https://atlas.example.org/ice'],
  data: '',
});
record({
  url: 'https://notes.example.org/weather/june.json',
  lang: 'en',
  mime: 'application/json',
  data: JSON.stringify({ station: 'Seaside', temperature: 18, unit: 'C' }, null, 2),
});
record({
  url: 'https://notes.example.org/missing',
  lang: 'en',
  status: '404 Not Found',
  data: '<html><body><h1>Not found</h1></body></html>',
});
record({ url: a, kind: 'request' });
record({
  url: a,
  kind: 'metadata',
  mime: 'application/warc-fields',
  data: 'source: demonstration\r\ncollection: field-notes\r\n',
});
record({
  url: 'https://atlas.example.org/pixel.gif',
  mime: 'image/gif',
  data: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
});
record({
  url: 'https://notes.example.org/observations/le-lac',
  lang: 'fr',
  coding: 'br',
  data: '<html lang="fr"><body><h1>Le lac</h1><p>Le vent se lève sur la rive nord.</p></body></html>',
  analysis: {
    apo_text: 'Le lac\nLe vent se lève sur la rive nord.',
    clean_text: 'Le lac\nLe vent se lève sur la rive nord.',
    token_count: 13,
    quality_score: 0.81,
    duplicate_ratio: 0,
  },
});
record({
  url: 'https://notes.example.org/observations/river',
  kind: 'resource',
  mime: 'text/plain; charset=UTF-8',
  data: 'The river is shallow at the bend.',
});
record({
  url: 'https://atlas.example.org/replay',
  kind: 'revisit',
  mime: 'application/http; msgtype=response',
  data: 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n',
});
for (let i = 1; i <= 16; i++) {
  const line = 'Observation ' + i + ' · Tide height ' + (i * 0.13).toFixed(2) + ' m';
  record({
    url: 'https://station.example.org/measurements/' + i,
    lang: 'en',
    data: '<html><body>\n<h1>Station report</h1>\n<p>' + line + '</p>\n</body></html>',
    analysis: {
      apo_text: 'Station report\n' + line,
      clean_text: line,
      quality_score: 0.72,
      duplicate_ratio: 0.1,
      token_count: 11,
    },
  });
}
writeFileSync(join(dir, 'demo.warc.gz'), Buffer.concat(records));
writeFileSync(join(dir, 'demo.analysis.jsonl'), results.map((r) => JSON.stringify(r)).join('\n') + '\n');
