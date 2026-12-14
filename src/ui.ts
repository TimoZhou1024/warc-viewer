import { labels, type Label } from './labels';

const zh = document.documentElement.lang.toLowerCase().startsWith('zh');
export const t = (k: Label) => labels[k][zh ? 1 : 0];
export const num = (n: number) => n.toLocaleString(zh ? 'zh-CN' : 'en');
export function bytes(n: number) {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KiB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MiB';
  return (n / 1024 ** 3).toFixed(2) + ' GiB';
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
const paths = {
  logo: 'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  open: 'M8 13.5 15.5 6a3.2 3.2 0 0 1 4.5 4.5l-9 9A5.3 5.3 0 0 1 3.5 12l9-9M7 14.5l8.5-8.4',
  link: 'M9.5 14.5l5-5M10 6l2-2a5.7 5.7 0 0 1 8 8l-2 2M14 18l-2 2a5.7 5.7 0 0 1-8-8l2-2',
  down: 'm6 9 6 6 6-6',
  up: 'm6 15 6-6 6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  domain: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c6 5 6 15 0 20-6-5-6-15 0-20Z',
  settings: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7zM13 10h4v4h-4zM7 16h4v4H7z',
  filter: 'M3 5h18M6 12h12M9 19h6',
  reset: 'M3 6v5h5M4 10a8 8 0 1 1 2 8',
  reload: 'M3 4v6h6M21 20v-6h-6M4 10a8 8 0 0 1 14-4M20 14a8 8 0 0 1-14 4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  pause: 'M8 5v14M16 5v14',
  resume: 'M6 4v16l13-8L6 4Z',
  left: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  first: 'M5 5v14M18 5l-7 7 7 7',
  last: 'M19 5v14M6 5l7 7-7 7',
  close: 'M6 6l12 12M6 18 18 6',
  copy: 'M9 9h11v12H9zM5 15H3V3h12v2',
  expand: 'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  collapse: 'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
  wrap: 'M3 6h18M3 12h14a3 3 0 0 1 0 6h-5m2.5-3L12 18l2.5 3M3 18h5',
  columns: 'M3 4h18v16H3zM9 4v16m6-16v16',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  doc: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6',
  diff: 'M3 12h6m6 0h6m-3-3v6M12 4v16',
  sync: 'M4 6h16m-4-4 4 4-4 4M20 18H4m4-4-4 4 4 4',
  check: 'm4 12 5 5L20 6',
  warning: 'M12 3 2 21h20L12 3ZM12 9v5m0 3v.1',
  reader: 'M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3ZM12 6v15',
  table: 'M3 4h18v16H3ZM3 9h18M3 14h18M9 9v11',
  dots: 'M5 12v.1m7-.1v.1m7-.1v.1',
};
export type Icon = keyof typeof paths;
export function icon(name: Icon) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
export function label(node: HTMLElement, title: string) {
  node.title = title;
  node.setAttribute('aria-label', title);
}
export function btn(name: string, action: () => void, ico?: Icon, showText = false, cls = '') {
  const b = el('button', 'btn ' + (ico && !showText ? 'icon-only ' : '') + cls);
  b.type = 'button';
  label(b, name);
  if (ico) b.append(icon(ico));
  if (!ico || showText) b.append(el('span', 'btn-label', name));
  b.addEventListener('click', action);
  return b;
}
export function press(b: HTMLButtonElement, on: boolean) {
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', String(on));
  return b;
}
export function option(value: string, name: string) {
  const o = el('option', '', name);
  o.value = value;
  return o;
}
export function blank(message: string, ico: Icon = 'doc', description?: string) {
  const box = el('div', 'empty');
  box.append(icon(ico), el('strong', '', message));
  if (description) box.append(el('span', '', description));
  return box;
}
export function sourceView(text: string, html: boolean) {
  const pre = el('pre', 'source');
  if (!html || text.length > 128 * 1024) {
    pre.textContent = text;
    return pre;
  }
  const parts = document.createDocumentFragment();
  const pattern = /<!--[\s\S]*?-->|<![^>]{1,512}>|<\/?[a-z][^<>]{0,1000}>/gi;
  let cursor = 0,
    operations = 0;
  for (const m of text.matchAll(pattern)) {
    if (++operations > 3500) break;
    parts.append(text.slice(cursor, m.index));
    const token = m[0];
    if (token.startsWith('<!')) parts.append(el('span', 'comment', token));
    else {
      const tag = token.match(/^<\/?[a-z0-9:_-]+/i)?.[0] || '';
      parts.append(el('span', 'tag', tag));
      let end = tag.length;
      for (const a of token.matchAll(/("[^"]*"|'[^']*')/g)) {
        if (a.index < end) continue;
        parts.append(el('span', 'attr', token.slice(end, a.index)), el('span', 'value', a[0]));
        end = a.index + a[0].length;
      }
      parts.append(el('span', 'tag', token.slice(end)));
    }
    cursor = m.index + token.length;
  }
  parts.append(text.slice(cursor));
  pre.append(parts);
  return pre;
}

export function reader(html: string) {
  const box = el('article', 'reader');
  const limit = 384 * 1024;
  // Template content is inert. Recreate text and an allowlist of formatting
  // elements only. Never adopt archive nodes, attributes, styles or URLs.
  const template = el('template');
  template.innerHTML = html.slice(0, limit);
  const ignore = new Set(
    'script style noscript iframe frame object embed base meta link svg math audio video template canvas form button input textarea select title head'.split(
      ' ',
    ),
  );
  const allowed = new Set(
    'h1 h2 h3 h4 h5 h6 p div section br ul ol li pre code em i strong b blockquote hr article header footer main nav aside span figure figcaption'.split(
      ' ',
    ),
  );
  let count = 0;
  function visit(source: Node, parent: HTMLElement, depth: number) {
    if (++count > 12000 || depth > 80) return;
    if (source.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(source.textContent || ''));
      return;
    }
    if (!(source instanceof Element)) return;
    const tag = source.localName.toLowerCase();
    if (
      ignore.has(tag) ||
      source.hasAttribute('hidden') ||
      source.getAttribute('aria-hidden') === 'true'
    )
      return;
    if (tag === 'img') {
      const alt = source.getAttribute('alt');
      if (alt) parent.append(el('span', 'alt', '[' + alt + ']'));
      return;
    }
    let next = parent;
    if (allowed.has(tag) || tag === 'a') {
      next = document.createElement(tag === 'a' ? 'span' : tag);
      if (tag === 'a') next.className = 'link-text';
      parent.append(next);
    }
    for (const child of source.childNodes) {
      if (count > 12000) break;
      visit(child, next, depth + 1);
    }
    if (tag === 'td' || tag === 'th') parent.append('  ');
    if (tag === 'tr') parent.append(el('br'));
  }
  for (const n of template.content.childNodes) {
    if (count > 12000) break;
    visit(n, box, 0);
  }
  if (!box.textContent?.trim()) box.append(blank(t('noContent'), 'reader'));
  if (html.length > limit || count > 12000) box.append(el('p', 'muted', t('readerLimit')));
  return box;
}
