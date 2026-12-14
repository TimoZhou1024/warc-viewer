import { blank, btn, el, icon, label, option, press, t, num, bytes } from './ui';
import type { JsonDetail } from './jsonTypes';
import { prettyJson } from './jsonFormat';

export const tr = (en: string, zh: string) => (document.documentElement.lang.startsWith('zh') ? zh : en);
export type DetailTab = 'pretty' | 'text' | 'raw';
export interface JsonPrefs {
  tab: DetailTab;
  textKey: string;
  wrap: boolean;
  expanded: boolean;
}
function highlighted(source: string) {
  const pre = el('pre', 'source json-code');
  if (source.length > 192 * 1024) {
    pre.textContent = source;
    return pre;
  }
  const pattern = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?|true|false|null/g;
  const fragment = document.createDocumentFragment();
  let cursor = 0,
    count = 0;
  for (const match of source.matchAll(pattern)) {
    if (++count > 4500) break;
    const token = match[0],
      end = match.index + token.length;
    fragment.append(source.slice(cursor, match.index));
    const cls = token.startsWith('"')
      ? source[end] === ':'
        ? 'j-key'
        : 'j-string'
      : /^[-\d]/.test(token)
        ? 'j-number'
        : 'j-bool';
    fragment.append(el('span', cls, token));
    cursor = end;
  }
  fragment.append(source.slice(cursor));
  pre.append(fragment);
  return pre;
}
export function createInspector(
  prefs: JsonPrefs,
  actions: {
    save: (n: number) => void;
    copy: (s: string) => void;
    persist: () => void;
    toggle: () => void;
    reloadText: () => void;
  },
) {
  const root = el('section', 'inspector json-inspector');
  const top = el('div', 'detail-tools');
  const tabs = el('div', 'tabs');
  const buttons = new Map<DetailTab, HTMLButtonElement>();
  const select = el('select', 'text-fields mono');
  label(select, tr('Text field', '正文字段'));
  select.onchange = () => {
    prefs.textKey = select.value;
    actions.persist();
    actions.reloadText();
  };
  for (const [key, name] of [
    ['pretty', tr('Formatted JSON', '格式化 JSON')],
    ['text', tr('Text', '正文')],
    ['raw', tr('Raw line', '原始行')],
  ] as const) {
    const button = btn(
      name,
      () => {
        prefs.tab = key;
        actions.persist();
        render();
      },
      undefined,
      false,
      'tab',
    );
    buttons.set(key, button);
    tabs.append(button);
  }
  const info = el('span', 'row-summary mono json-row-info');
  const tools = el('div', 'actions');
  const scroll = el('div', 'scroll json-scroll');
  scroll.tabIndex = 0;
  const warning = el('div', 'notice');
  warning.append(
    icon('warning'),
    el(
      'span',
      '',
      tr(
        'Preview shortened. Save the full row to see all content.',
        '预览已截断，可另存整条记录查看全文。',
      ),
    ),
  );
  warning.hidden = true;
  const save = btn(
    tr('Save complete JSON record', '保存完整 JSON 记录'),
    () => {
      if (data) actions.save(data.no);
    },
    'download',
  );
  const copy = btn(t('copy'), () => actions.copy(now), 'copy');
  const wrap = btn(
    t('wrap'),
    () => {
      prefs.wrap = !prefs.wrap;
      actions.persist();
      update();
    },
    'wrap',
  );
  const expand = btn(t('maximize'), actions.toggle, 'expand');
  tools.append(wrap, copy, save, expand);
  top.append(tabs, select, info, tools);
  root.append(top, warning, scroll);
  let data: JsonDetail | undefined,
    now = '',
    busy = false;
  function update() {
    label(expand, t(prefs.expanded ? 'minimize' : 'maximize'));
    expand.replaceChildren(icon(prefs.expanded ? 'collapse' : 'expand'));
    press(wrap, prefs.wrap);
    root.classList.toggle('nowrap', !prefs.wrap);
    for (const [key, b] of buttons) press(b, prefs.tab === key);
    copy.disabled = !now || now.length > 5 * 1024 * 1024;
    label(
      copy,
      (prefs.tab === 'text' ? data?.textClipped : data?.clipped)
        ? tr('Copy visible preview', '复制可见预览')
        : t('copy'),
    );
    save.disabled = busy || !data;
    select.hidden = prefs.tab !== 'text' || !data?.textKeys.length;
  }
  function reset(message: string) {
    data = undefined;
    now = '';
    info.textContent = '';
    scroll.replaceChildren(blank(message, 'table'));
    warning.hidden = true;
    update();
  }
  function render() {
    if (!data) {
      update();
      return;
    }
    const text = prefs.tab === 'text';
    info.textContent = tr('Line ', '第 ') + num(data.line) + tr('', ' 行') + '  ·  ' + bytes(data.bytes);
    info.title = info.textContent;
    warning.hidden = !(text ? data.textClipped : data.clipped);
    scroll.replaceChildren();
    scroll.scrollTop = scroll.scrollLeft = 0;
    if (text) {
      now = data.text;
      if (!data.textKeys.length)
        scroll.append(blank(tr('No text fields in this record', '这条记录中没有文本字段'), 'doc'));
      else if (!now) scroll.append(blank(t('emptyText'), 'doc'));
      else {
        const article = el('article', 'prose dataset-text', now);
        article.dir = 'auto';
        scroll.append(article);
      }
    } else {
      const pretty = prefs.tab === 'pretty' && !data.clipped;
      now = pretty ? prettyJson(data.source) : data.source;
      scroll.append(pretty ? highlighted(now) : el('pre', 'source json-code', now));
    }
    update();
  }
  reset(t('choose'));
  return {
    root,
    reset,
    update,
    busy: (b: boolean) => {
      busy = b;
      update();
    },
    display: (d: JsonDetail) => {
      data = d;
      select.replaceChildren(...d.textKeys.map((c) => option(c.id, c.name)));
      select.value = d.textKey;
      render();
    },
  };
}
