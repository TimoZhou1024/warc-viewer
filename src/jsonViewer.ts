import { btn, el, icon, label, num, bytes, option, blank, t } from './ui';
import { columnPicker } from './jsonColumns';
import { createInspector, tr, type JsonPrefs } from './jsonDetail';
import { fieldDialog } from './mapping';
import {
  cleanJsonRequest,
  numericKeys,
  rangeError,
  type JsonEvent,
  type JsonFilters,
  type JsonPage,
  type JsonProgress,
  type Column,
} from './jsonTypes';
import { clamp, type FieldMap } from './types';

interface State extends JsonPrefs {
  filters: JsonFilters;
  page: number;
  size: number;
  selected?: number;
  columns: string[];
  advanced: boolean;
  height: number;
}
declare function acquireVsCodeApi(): {
  postMessage: (msg: unknown) => void;
  getState: () => State | undefined;
  setState: (s: State) => void;
};
const vs = acquireVsCodeApi();
const post = (type: string, extra: object = {}) => vs.postMessage({ type, ...extra });
const previous = vs.getState();
const state: State = {
  ...cleanJsonRequest(previous),
  tab: previous?.tab ?? 'pretty',
  textKey: previous?.textKey ?? '',
  wrap: previous?.wrap ?? true,
  advanced: previous?.advanced ?? false,
  expanded: previous?.expanded ?? false,
  height: previous?.height ?? 37,
  selected: previous?.selected,
};
const persist = () => vs.setState(state);
const root = document.getElementById('app')!;
root.classList.add('json-dataset');
let page: JsonPage | undefined,
  progress: JsonProgress | undefined,
  errorText = '',
  busy = false,
  waiting = false;
let seq = 0,
  detailSeq = 0,
  debounce = 0,
  lastQuery = 0,
  dirty = false,
  queued = false,
  current: number | undefined;
let selectLast = false,
  userEditing = false;
const top = el('header', 'top'),
  brand = el('div', 'brand');
brand.append(icon('table'), el('strong', '', 'JSONL Viewer'));
const file = el('span', 'filename mono');
const sample = el('span', 'badge', t('sample'));
sample.hidden = true;
const status = el('div', 'status'),
  stage = el('span', 'progress-text', t('scanning')),
  stats = el('span', 'stats');
status.append(el('span', 'marker'), stage, stats);
const bar = el('progress', 'scan-bar');
bar.max = 100;
label(bar, t('scanning'));
const mapping = fieldDialog(post, true);
const showColumns = columnPicker((columns) => {
  state.columns = columns;
  persist();
  request();
});
const columns = btn(
  tr('Columns', '选择列'),
  () => {
    if (page) showColumns(page);
  },
  'columns',
  true,
  'control',
);
const settings = btn(t('mapping'), mapping.open, 'settings');
const pause = btn(t('pause'), () => post(progress?.stage === 'paused' ? 'resume' : 'pause'), 'pause');
const rebuild = btn(t('reload'), () => post('rebuild'), 'reload');
const actions = el('div', 'header-actions');
const download = el('div', 'dropdown');
const menu = el('div', 'menu export-menu');
menu.hidden = true;
const exportBtn = btn(
  tr('Export', '导出'),
  () => {
    menu.hidden = !menu.hidden;
    exportBtn.setAttribute('aria-expanded', String(!menu.hidden));
    if (!menu.hidden) menu.querySelector('button')?.focus();
  },
  'download',
  true,
  'primary',
);
exportBtn.setAttribute('aria-expanded', 'false');
function hideMenu() {
  menu.hidden = true;
  exportBtn.setAttribute('aria-expanded', 'false');
}
function save(all: boolean, gzip = false, no = 0) {
  if (busy) return;
  hideMenu();
  busy = true;
  updateActions();
  if (all) post('export', { filters: { ...state.filters }, gzip });
  else post('save', { no });
}
for (const gz of [false, true]) {
  menu.append(
    btn(
      gz
        ? tr('Matching rows · .jsonl.gz', '匹配记录 · .jsonl.gz')
        : tr('Matching rows · .jsonl', '匹配记录 · .jsonl'),
      () => save(true, gz),
      'download',
      true,
    ),
  );
}
download.append(exportBtn, menu);
document.addEventListener('pointerdown', (e) => {
  if (!download.contains(e.target as Node)) hideMenu();
});
download.addEventListener('focusout', (e) => {
  if (!download.contains(e.relatedTarget as Node | null)) hideMenu();
});
const stop = btn(tr('Cancel export', '取消导出'), () => post('cancelExport'), 'close', true);
stop.hidden = true;
actions.append(columns, settings, pause, rebuild, download, stop);
top.append(brand, file, sample, status, actions);
const notice = el('div', 'alert'),
  msg = el('span');
notice.hidden = true;
notice.setAttribute('role', 'alert');
notice.append(
  icon('warning'),
  msg,
  btn(
    t('close'),
    () => {
      notice.hidden = true;
      errorText = '';
    },
    'close',
  ),
);
function alertUser(s: string) {
  errorText = s;
  msg.textContent = msg.title = s;
  notice.hidden = !s;
}
const filters = el('div', 'filters'),
  main = el('div', 'filter-main'),
  ranges = el('div', 'filter-advanced');
const controls = new Map<keyof JsonFilters, HTMLInputElement | HTMLSelectElement>();
function input(key: keyof JsonFilters, placeholder: string, title: string, cls = '', search = false) {
  const box = el('div', 'input ' + cls);
  const field = el('input');
  field.type = search ? 'search' : 'text';
  field.value = state.filters[key];
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.placeholder = placeholder;
  field.maxLength = key === 'q' ? 1024 : 128;
  field.dataset.filter = key;
  label(field, title);
  if (key === 'q') box.append(icon('search'));
  if (!search) field.inputMode = key === 'line' ? 'numeric' : 'decimal';
  field.addEventListener('compositionstart', () => {
    userEditing = true;
    window.clearTimeout(debounce);
  });
  field.addEventListener('compositionend', () => {
    userEditing = false;
    schedule();
  });
  field.oninput = () => {
    if (!userEditing) schedule();
  };
  field.onkeydown = (e) => {
    if (!e.isComposing && e.key === 'Enter') changed();
  };
  controls.set(key, field);
  box.append(field);
  return box;
}
const reason = el('select', 'dataset-reason');
reason.append(
  option('', tr('All records', '全部记录')),
  option('flagged', tr('With filter reason', '有过滤原因')),
  option('kept', tr('No filter reason', '无过滤原因')),
);
reason.value = state.filters.reason;
reason.onchange = changed;
label(reason, t('reason'));
controls.set('reason', reason);
const advanced = btn(
  tr('Ranges', '数值筛选'),
  () => {
    state.advanced = !state.advanced;
    updateFilters();
    persist();
  },
  'filter',
  true,
  'control',
);
const clear = btn(
  t('clear'),
  () => {
    for (const c of controls.values()) c.value = '';
    changed();
  },
  'reset',
);
main.append(
  input(
    'q',
    tr('Search original JSON lines', '搜索原始 JSON 行'),
    tr('Search the whole source line  /', '搜索完整原始行  /'),
    'q',
    true,
  ),
  input('language', t('language'), t('languageTip'), 'language', true),
  reason,
  input('line', tr('Line #', '行号'), tr('Original file line number', '原文件行号'), 'line-number'),
  advanced,
  clear,
);
for (const key of numericKeys) {
  const group = el('div', 'range-group');
  const name = t(key === 'duplicate' ? 'dup' : key);
  const min = tr('Min', '最小'),
    max = tr('Max', '最大');
  group.append(
    el('span', 'range-label', name),
    input((key + 'Min') as keyof JsonFilters, min, name + ' · ' + min),
    el('span', 'muted', '–'),
    input((key + 'Max') as keyof JsonFilters, max, name + ' · ' + max),
  );
  ranges.append(group);
}
const invalid = el('div', 'range-warning');
invalid.hidden = true;
invalid.setAttribute('role', 'alert');
filters.append(main, ranges, invalid);
function schedule() {
  dirty = true;
  window.clearTimeout(debounce);
  updateActions();
  clear.disabled = false;
  debounce = window.setTimeout(changed, 240);
}
function changed() {
  window.clearTimeout(debounce);
  for (const [k, c] of controls) state.filters[k] = c.value.trim();
  dirty = false;
  state.selected = undefined;
  state.page = 1;
  selectLast = false;
  persist();
  updateFilters();
  request();
}
function updateFilters() {
  ranges.hidden = !state.advanced;
  const n = numericKeys.filter(
    (k) =>
      state.filters[(k + 'Min') as keyof JsonFilters] || state.filters[(k + 'Max') as keyof JsonFilters],
  ).length;
  const name = tr('Ranges', '数值筛选') + (n ? ' · ' + n : '');
  label(advanced, name);
  advanced.querySelector('.btn-label')!.textContent = name;
  advanced.classList.toggle('active', state.advanced || !!n);
  advanced.setAttribute('aria-expanded', String(state.advanced));
  clear.disabled = !Object.values(state.filters).some(Boolean);
  const issue = rangeError(state.filters);
  for (const [k, c] of controls) {
    c.classList.toggle('filled', !!state.filters[k]);
    c.setAttribute('aria-invalid', String(!!issue && k.startsWith(issue)));
  }
  invalid.hidden = !issue;
  invalid.textContent =
    issue === 'line'
      ? tr('Enter a positive line number.', '请输入从 1 开始的行号。')
      : tr(
          'Check the numeric range. Min must not exceed max.',
          '请检查数值范围，最小值不能大于最大值。',
        );
}

const area = el('div', 'records'),
  table = el('table', 'dataset-table'),
  colgroup = el('colgroup');
table.tabIndex = 0;
label(table, tr('JSONL records. Use up and down to navigate.', 'JSONL 记录，使用上下键浏览。'));
const head = el('thead'),
  body = el('tbody'),
  empty = el('div', 'table-empty', tr('Reading JSONL…', '正在读取 JSONL…'));
table.append(colgroup, head, body);
area.append(table, empty);
const pager = el('div', 'pager'),
  range = el('span', 'range'),
  summary = el('span', 'row-summary'),
  pages = el('div', 'pages');
range.setAttribute('aria-live', 'polite');
const pageNum = el('input', 'page-no mono');
pageNum.type = 'number';
pageNum.min = '1';
label(pageNum, t('page'));
const maxPage = el('span', 'mono'),
  size = el('select', 'page-size');
label(size, t('perPage'));
const prev = btn(t('previous'), () => go(state.page - 1), 'left'),
  next = btn(t('next'), () => go(state.page + 1), 'right');
pages.append(size, prev, pageNum, maxPage, next);
pager.append(range, summary, pages);
pageNum.onchange = () => go(Number(pageNum.value));
pageNum.onkeydown = (e) => {
  if (e.key === 'Enter') pageNum.blur();
};
size.onchange = () => {
  state.size = Number(size.value);
  go(1);
};
function go(page: number) {
  state.page = clamp(page, 1, Number(pageNum.max) || 1, 1);
  state.selected = undefined;
  persist();
  request();
}
function resizeHeight(v: number) {
  state.height = clamp(Math.round(v), 15, 72, 37);
  root.style.setProperty('--table-height', state.height + 'vh');
  split.setAttribute('aria-valuenow', String(state.height));
}
const split = el('div', 'split');
split.tabIndex = 0;
label(split, t('resize'));
split.setAttribute('role', 'separator');
split.setAttribute('aria-orientation', 'horizontal');
split.setAttribute('aria-valuemin', '15');
split.setAttribute('aria-valuemax', '72');
split.onpointerdown = (e) => {
  split.setPointerCapture(e.pointerId);
  root.classList.add('resizing');
};
split.onpointermove = (e) => {
  if (split.hasPointerCapture(e.pointerId))
    resizeHeight(
      (100 * (e.clientY - area.getBoundingClientRect().top - pager.offsetHeight)) / window.innerHeight,
    );
};
split.onlostpointercapture = () => {
  root.classList.remove('resizing');
  persist();
};
split.ondblclick = () => {
  resizeHeight(37);
  persist();
};
split.onkeydown = (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    resizeHeight(state.height + (e.key === 'ArrowUp' ? -3 : 3));
    persist();
    e.preventDefault();
  }
};
const toast = el('div', 'toast');
toast.hidden = true;
toast.setAttribute('role', 'status');
let toastTimer = 0;
function flash(s: string) {
  toast.textContent = s;
  toast.hidden = !s;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}
const inspector = createInspector(state, {
  save: (no) => save(false, false, no),
  copy: (text) => post('copy', { text }),
  persist,
  toggle: () => expand(!state.expanded),
  reloadText: () => {
    if (state.selected) choose(state.selected, false, true);
  },
});
root.append(top, bar, notice, filters, area, pager, split, inspector.root, toast);
resizeHeight(state.height);
function expand(on: boolean) {
  state.expanded = on;
  root.classList.toggle('expanded', on);
  inspector.update();
  persist();
}
function updateActions() {
  columns.disabled = !page?.fields.length;
  rebuild.disabled = settings.disabled = busy;
  inspector.busy(busy);
  exportBtn.disabled =
    busy ||
    dirty ||
    waiting ||
    !page?.total ||
    progress?.stage !== 'ready' ||
    !!rangeError(state.filters);
  exportBtn.title =
    progress?.stage !== 'ready'
      ? tr('Finish indexing to export all matching rows', '索引完成后可导出所有匹配记录')
      : tr('Export all matching rows across pages', '跨页导出全部匹配记录');
  if (exportBtn.disabled) hideMenu();
}
function request(auto = false) {
  if (rangeError(state.filters)) {
    seq++;
    waiting = false;
    queued = false;
    updateActions();
    return;
  }
  if (auto && (waiting || dirty)) {
    queued = true;
    return;
  }
  waiting = true;
  lastQuery = performance.now();
  queued = false;
  table.setAttribute('aria-busy', 'true');
  updateActions();
  post('page', {
    request: {
      seq: ++seq,
      filters: state.filters,
      columns: state.columns,
      page: state.page,
      size: state.size,
    },
  });
}
function choose(no: number, reveal = true, force = false) {
  const row = page?.rows.find((r) => r.no === no);
  if (!row) return;
  state.selected = no;
  persist();
  for (const r of body.rows) r.setAttribute('aria-selected', String(r.dataset.no === String(no)));
  const active = body.querySelector('tr[aria-selected=true]');
  if (reveal && active) {
    const bounds = active.getBoundingClientRect(),
      box = area.getBoundingClientRect();
    const bottom = box.top + area.clientHeight;
    if (bounds.bottom > bottom) area.scrollTop += bounds.bottom - bottom;
    else if (bounds.top < box.top + head.offsetHeight)
      area.scrollTop += bounds.top - box.top - head.offsetHeight;
  }
  if (current === no && !force) return;
  current = no;
  const id = ++detailSeq;
  if (!force) inspector.reset(t('loading'));
  post('detail', { no, seq: id, textKey: state.textKey });
}
function showTable(result: JsonPage) {
  if (result.seq !== seq) return;
  const old = page;
  page = result;
  waiting = false;
  table.setAttribute('aria-busy', 'false');
  state.page = result.page;
  const max = Math.max(1, Math.ceil(result.total / result.size));
  if (document.activeElement !== pageNum) pageNum.value = String(result.page);
  pageNum.max = String(max);
  maxPage.textContent = '/ ' + num(max);
  prev.disabled = result.page <= 1;
  next.disabled = result.page >= max;
  const start = (result.page - 1) * result.size;
  range.replaceChildren(
    el('b', '', result.total ? num(start + 1) + '–' + num(start + result.rows.length) : '0'),
    ' / ' + num(result.total) + ' ' + t('recorded'),
  );
  const labels = [num(result.fields.length) + tr(' fields', ' 个字段')];
  if (progress?.invalid || progress?.oversize)
    labels.push(
      tr('Skipped ', '已跳过 ') + num(progress.invalid + progress.oversize) + tr(' invalid rows', ' 行'),
    );
  if (progress?.blanks) labels.push(num(progress.blanks) + tr(' blank lines', ' 个空行'));
  summary.textContent = labels.join('  ·  ');
  summary.title = summary.textContent;
  const fieldMap = new Map(result.fields.map((c) => [c.id, c]));
  const visible = result.columns.map((id) => fieldMap.get(id)!).filter(Boolean);
  const title = el('tr');
  const lineName = el('th', 'line-marker', tr('Line', '行号'));
  lineName.scope = 'col';
  title.append(lineName);
  colgroup.replaceChildren(el('col', 'line-marker'));
  let width = 79;
  function colWidth(c: Column) {
    const n = Math.min(230, Math.max(98, 8 * c.name.length + 24));
    if (c.kind === 'title' || c.kind === 'id') return 188;
    if (['text', 'clean', 'apo', 'url'].includes(c.kind)) return 250;
    if (c.kind === 'reason') return Math.max(n, 135);
    return n;
  }
  const grow = visible.find((c) => ['clean', 'text', 'apo', 'url'].includes(c.kind)) ?? visible[0];
  for (const c of visible) {
    const col = el('col');
    const n = colWidth(c);
    width += n;
    if (c !== grow) col.style.width = n + 'px';
    colgroup.append(col);
    const th = el('th', 'j-' + c.kind, c.name);
    th.title = c.name;
    th.scope = 'col';
    title.append(th);
  }
  table.style.minWidth = width + 'px';
  head.replaceChildren(title);
  const kept =
    old?.page === result.page && old.rows[0]?.no === result.rows[0]?.no && state.selected !== undefined;
  const top = kept ? area.scrollTop : 0;
  const rows = result.rows.map((row) => {
    const r = el('tr');
    r.dataset.no = String(row.no);
    r.tabIndex = -1;
    const marker = el('td', 'line-marker mono');
    if (row.flagged) {
      const flag = el('span', 'link-dot flagged');
      flag.title = tr('Has a filter reason', '有过滤原因');
      marker.append(flag);
    }
    marker.append(String(row.line));
    marker.title =
      tr('Original file line ', '原文件第 ') + num(row.line) + tr('', ' 行') + ' · ' + bytes(row.bytes);
    r.append(marker);
    row.cells.forEach((value, i) => {
      const c = visible[i];
      const td = el(
        'td',
        'j-' + c.kind + (value === null || (c.kind === 'reason' && !row.flagged) ? ' muted' : ''),
        value ?? '—',
      );
      td.title = value === null ? t('notProvided') : value;
      if (c.kind === 'quality' || c.kind === 'duplicate' || c.kind === 'tokens')
        td.classList.add('mono');
      r.append(td);
    });
    r.onclick = () => choose(row.no);
    r.ondblclick = () => expand(true);
    return r;
  });
  body.replaceChildren(...rows);
  area.scrollTop = top;
  empty.hidden = !!rows.length;
  if (!rows.length) {
    const scanning = progress?.stage === 'scanning' && !result.scanned;
    empty.replaceChildren(
      blank(
        scanning
          ? tr('Reading JSONL…', '正在读取 JSONL…')
          : result.scanned
            ? t('empty')
            : tr('No valid JSON rows', '没有有效 JSON 记录'),
        'search',
      ),
    );
    state.selected = current = undefined;
    detailSeq++;
    expand(false);
    inspector.reset(t('choose'));
  } else {
    const row =
      result.rows.find((r) => r.no === state.selected) ??
      (selectLast ? result.rows.at(-1)! : result.rows[0]);
    selectLast = false;
    choose(row.no, !kept);
  }
  if (queued) request(true);
  updateActions();
}

function showProgress(p: JsonProgress) {
  progress = p;
  status.dataset.stage = p.stage;
  const scanning = p.stage === 'scanning' || p.stage === 'paused';
  const pct = Math.min(99, Math.floor((p.bytes * 100) / Math.max(1, p.size)));
  bar.hidden = !scanning;
  bar.value = pct;
  stage.textContent = t(p.stage) + (scanning ? ' ' + pct + '%' : '');
  stats.textContent = num(p.scanned) + ' ' + t('recorded') + ' · ' + bytes(p.size);
  status.title = (p.gzip ? 'GZIP' : 'JSONL') + ' · ' + stats.textContent + ' · ' + t('temp');
  pause.hidden = !scanning;
  label(pause, t(p.stage === 'paused' ? 'resume' : 'pause'));
  pause.replaceChildren(icon(p.stage === 'paused' ? 'resume' : 'pause'));
  if (p.stage === 'partial') {
    alertUser(tr('Index incomplete. Export disabled. ', '索引不完整，已停用批量导出。') + p.message);
  } else if (!scanning && (p.invalid || p.oversize)) {
    const lines = p.badLines.map((n) => String(n)).join(', ');
    alertUser(
      [
        p.invalid
          ? tr('Invalid JSON or UTF-8: ', 'JSON 或 UTF-8 无效 ') + num(p.invalid) + tr('', ' 行')
          : '',
        p.oversize ? tr('Over 16 MiB: ', '超过 16 MiB ') + num(p.oversize) + tr('', ' 行') : '',
        tr('Skipped lines include ', '已跳过的行号包括 ') + lines,
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  if (
    !scanning ||
    p.stage === 'paused' ||
    (!page?.rows.length && p.scanned > 0) ||
    performance.now() - lastQuery > 1000
  )
    request(true);
  updateActions();
}
function reset() {
  progress = page = undefined;
  state.selected = current = undefined;
  seq++;
  detailSeq++;
  state.page = 1;
  waiting = queued = false;
  head.replaceChildren();
  body.replaceChildren();
  summary.textContent = range.textContent = '';
  empty.hidden = false;
  empty.textContent = tr('Reading JSONL…', '正在读取 JSONL…');
  alertUser('');
  expand(false);
  inspector.reset(t('choose'));
  updateActions();
}
function finishSave() {
  busy = false;
  stop.hidden = true;
  download.hidden = false;
  updateActions();
}
window.addEventListener(
  'message',
  (
    e: MessageEvent<
      | JsonEvent
      | { type: 'init'; sample: boolean; pageSize: number; fields: FieldMap; file: string }
      | { type: 'copied' | 'saving' | 'reset' }
    >,
  ) => {
    const m = e.data;
    switch (m.type) {
      case 'init':
        file.textContent = file.title = m.file;
        sample.hidden = !m.sample;
        mapping.init(m.fields);
        if (!previous) state.size = m.pageSize;
        size.replaceChildren(
          ...[...new Set([10, 25, 50, 100, 200, state.size])]
            .sort((a, b) => a - b)
            .map((n) => option(String(n), num(n) + t('sizeSuffix'))),
        );
        size.value = String(state.size);
        updateFilters();
        expand(state.expanded);
        updateActions();
        break;
      case 'reset':
        reset();
        break;
      case 'progress':
        showProgress(m.progress);
        break;
      case 'searching':
        if (m.seq === seq)
          summary.textContent = tr('Searching ', '搜索中 ') + num(m.count) + ' / ' + num(m.total);
        break;
      case 'page':
        showTable(m.result);
        break;
      case 'detail':
        if (m.seq !== detailSeq || m.preview.no !== state.selected) return;
        inspector.display(m.preview);
        if (document.body.dataset.hostTest)
          post('host-test', {
            dataset: true,
            rows: body.rows.length,
            fields: page?.fields.length,
            hasSource: !!root.querySelector('.source')?.textContent,
            styled: getComputedStyle(root).display === 'flex',
            valid: m.preview.source.includes('quality_score'),
            line: m.preview.line,
          });
        break;
      case 'copied':
        flash(t('copied'));
        break;
      case 'saving':
        busy = true;
        stop.hidden = false;
        download.hidden = true;
        stop.title = tr('Cancel export', '取消导出');
        stop.querySelector('.btn-label')!.textContent = t('saving');
        updateActions();
        break;
      case 'writing':
        stop.querySelector('.btn-label')!.textContent = num(m.count) + ' ' + t('rows');
        break;
      case 'done':
        finishSave();
        flash(
          m.action === 'save'
            ? tr('Record saved', '已保存记录')
            : tr('Exported ', '已导出 ') + num(m.count) + ' ' + t('recorded'),
        );
        break;
      case 'cancelled':
        finishSave();
        break;
      case 'error':
        if (m.action === 'page' && m.seq !== undefined && m.seq !== seq) return;
        if (m.action === 'detail' && m.seq !== undefined && m.seq !== detailSeq) return;
        if (m.action === 'detail') {
          current = undefined;
          inspector.reset(m.message);
        }
        if (m.action === 'page') {
          waiting = false;
          table.setAttribute('aria-busy', 'false');
        }
        if (m.action === 'worker' || m.action === 'scan') {
          stage.textContent = t('partial');
          bar.hidden = pause.hidden = true;
          progress = undefined;
          waiting = false;
          inspector.reset(m.message);
          empty.textContent = m.message;
        }
        if (['save', 'export', 'worker'].includes(m.action)) finishSave();
        if (m.message !== errorText) alertUser(m.message);
        updateActions();
        break;
    }
  },
);
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || e.isComposing)
    return;
  if (!menu.hidden && e.key === 'Escape') {
    hideMenu();
    exportBtn.focus();
    return;
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === '/') {
    e.preventDefault();
    expand(false);
    controls.get('q')?.focus();
    return;
  }
  if (e.key === 'Escape' && state.expanded) {
    expand(false);
    table.focus();
    return;
  }
  if (
    !page?.rows.length ||
    e.target === split ||
    (e.target as HTMLElement)?.closest('.scroll, .dropdown')
  )
    return;
  if (e.key === 'Enter' && e.target === table) {
    expand(!state.expanded);
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const i = page.rows.findIndex((r) => r.no === state.selected);
    const down = e.key === 'ArrowDown';
    const r = page.rows[i + (down ? 1 : -1)];
    e.preventDefault();
    if (r) choose(r.no);
    else if (down && !next.disabled) go(state.page + 1);
    else if (!down && !prev.disabled) {
      selectLast = true;
      go(state.page - 1);
    }
  }
});
post('ready');
