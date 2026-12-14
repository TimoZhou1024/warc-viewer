import { btn, el, label } from './ui';
import { tr } from './jsonDetail';
import type { JsonPage } from './jsonTypes';

export function columnPicker(apply: (columns: string[]) => void) {
  const modal = el('dialog', 'mapping json-columns');
  const heading = el('div', 'mapping-heading');
  const title = tr('Table columns', '表格列');
  label(modal, title);
  heading.append(
    el('h2', '', title),
    btn(tr('Close', '关闭'), () => modal.close(), 'close'),
  );
  const body = el('div', 'mapping-body');
  const search = el('input', 'column-search');
  search.placeholder = tr('Find a field', '搜索字段');
  label(search, search.placeholder);
  search.type = 'search';
  const hint = el(
    'p',
    'muted',
    tr(
      'Select up to 12 fields. Columns follow the order in which you select them.',
      '最多勾选 12 个字段，按勾选顺序显示。',
    ),
  );
  const list = el('div', 'field-options');
  const footer = el('div', 'mapping-footer');
  const count = el('span', 'muted');
  let selected: string[] = [];
  const done = btn(
    tr('Apply columns', '应用列设置'),
    () => {
      modal.close();
      apply(selected);
    },
    undefined,
    false,
    'primary',
  );
  const reset = btn(
    tr('Auto-select', '自动选择'),
    () => {
      modal.close();
      apply([]);
    },
    'reset',
    true,
  );
  const clear = btn(tr('Clear', '清空'), () => {
    selected = [];
    sync();
  });
  footer.append(reset, count, clear, done);
  body.append(search, hint, list);
  modal.append(heading, body, footer);
  document.body.append(modal);
  function sync() {
    const q = search.value.toLowerCase();
    done.disabled = !selected.length;
    count.textContent = selected.length + ' / 12';
    for (const item of list.querySelectorAll('label')) {
      const input = item.querySelector('input')!;
      const i = selected.indexOf(input.value);
      input.checked = i >= 0;
      input.disabled = i < 0 && selected.length >= 12;
      item.hidden = !item.querySelector('span')!.textContent!.toLowerCase().includes(q);
      item.querySelector('b')!.textContent = i < 0 ? '' : String(i + 1);
    }
  }
  search.oninput = sync;
  return (page: JsonPage) => {
    selected = [...page.columns];
    search.value = '';
    list.replaceChildren();
    for (const c of page.fields) {
      const item = el('label', 'column-option mono');
      const tick = el('input');
      tick.type = 'checkbox';
      tick.value = c.id;
      const text = el('span', '', c.name);
      label(tick, c.name);
      item.title = c.name;
      tick.onchange = () => {
        selected = selected.filter((x) => x !== c.id);
        if (tick.checked) selected.push(c.id);
        sync();
      };
      item.append(tick, text, el('b'));
      list.append(item);
    }
    sync();
    modal.showModal();
    search.focus();
  };
}
