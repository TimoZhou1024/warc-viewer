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

// Standalone dataset. No archive, record IDs or sidecar file are needed.
const observations = [
  [
    'zh',
    '潮间带观察手记',
    '溪口站',
    '退潮两小时后，浅水洼里还能看到小鱼。岩石背面的水温比向阳处低了三度。\n\n我们标出三条样线，每隔十五分钟记录水温和盐度。黄昏再来时，第一条样线已经没入海水，第二条样线旁留下了细碎的贝壳。',
    0.94,
    0.08,
    87,
  ],
  [
    'en',
    'When the flowers open',
    'Orchard',
    'At sunset the white petals began to unfold. By midnight they were fully open.\n\nWe returned at dawn and found three fresh pollen trails along the edge of each flower.',
    0.91,
    0.03,
    44,
  ],
  ['zh', '站点导航与往期目录', '溪口站', '', 0.13, 0.88, 0],
  [
    'fr',
    'Le lac à l’aube',
    'Les Pins',
    'Le vent se lève sur la rive nord. Les roseaux dessinent une ligne claire sur l’eau.',
    0.81,
    0,
    24,
  ],
  [
    'zh',
    '雨后溪谷的苔藓',
    '云岭站',
    '昨夜一场雨，木栈道旁的苔藓变得柔软。轻轻拨开针叶，可以看见细小的孢蒴。',
    0.89,
    0.06,
    38,
  ],
  [
    'en',
    'Measuring the tree line',
    'High ridge',
    'We counted saplings on the north slope and marked the uppermost birch. Its position was unchanged from last year.',
    0.85,
    0.12,
    26,
  ],
  [
    'ja',
    '朝の干潟',
    '河口',
    '潮が引くと、小さな足跡が見えた。双眼鏡で水鳥の群れを観察した。',
    0.92,
    0.02,
    33,
  ],
  [
    'zh',
    '迁徙季的第一群雁',
    '北岸站',
    '清晨六点，第一群雁从北面飞过来。它们在芦苇荡上空盘旋，几分钟后才落到水面。',
    0.96,
    0.04,
    43,
  ],
  [
    'es',
    'El río al anochecer',
    'Ribera',
    'La corriente baja lentamente. Entre las piedras quedan pequeñas islas de arena.',
    0.83,
    0.07,
    22,
  ],
  [
    'en',
    'Reading the tide gauge',
    'Seaside',
    'A new mark appeared below the old bridge. The gauge read 1.3 m at noon, just before the wind turned west.',
    0.79,
    0.17,
    29,
  ],
  [
    'zh',
    '沿海沙丘上的新芽',
    '南湾站',
    '我们沿着上周埋下的标记线走了三百米。九丛草已经发芽，其中两丛的叶片上还留着水珠。',
    0.87,
    0.03,
    48,
  ],
  [
    'en',
    'A path through reeds',
    'South marsh',
    'Two narrow tracks run through the reeds. One ends at a small inlet. The other turns back towards the trees.',
    0.73,
    0.26,
    28,
  ],
];
const dataset = Array.from({ length: 72 }, (_, i) => {
  const [language, title, station, body, quality, duplicate, tokens] =
    observations[i % observations.length];
  const day = Math.floor(i / observations.length) + 1;
  const text =
    day === 1 || !body
      ? body
      : body + '\n\n' + (language === 'zh' ? '观察日记 · 第 ' + day + ' 天' : 'Field log · Day ' + day);
  return {
    title,
    language,
    quality_score: +Math.max(0, quality - 0.04 * (day - 1)).toFixed(2),
    duplicate_ratio: Math.min(1, +(duplicate + 0.03 * (day - 1)).toFixed(2)),
    token_count: tokens + (text && day > 1 ? 6 : 0),
    text,
    filter_reason: body ? [] : ['duplicate_navigation', 'too_short'],
    metadata: { station, date: '2026-06-0' + day, collection: 'Field notes' },
    url: 'https://notes.example.org/day/' + day + '/entry/' + ((i % observations.length) + 1),
  };
});
writeFileSync(
  join(dir, 'demo.jsonl.gz'),
  gzipSync(dataset.map((r) => JSON.stringify(r)).join('\n') + '\n'),
);
