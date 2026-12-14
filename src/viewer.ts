import {
  clamp,
  emptyFilters,
  type Event as HostEvent,
  type AnalysisInfo,
  type PageRequest,
  type Filters,
  type ListRow,
  type ScanProgress,
  type Page,
} from './types';
import { t, btn, el, icon, label, option, bytes, num, blank } from './ui';
import { defaults, Inspector, type Preferences } from './inspector';
import { fieldDialog } from './mapping';
import type { FieldMap } from './types';

interface Saved {
  filters: Filters;
  page: number;
  size: number;
  selected?: number;
  advanced: boolean;
  prefs: Preferences;
  height: number;
  expanded: boolean;
}
declare function acquireVsCodeApi(): {
  postMessage: (m: unknown) => void;
  setState: (s: Saved) => void;
  getState: () => Saved | undefined;
};
const vscode = acquireVsCodeApi();
const post = (type: string, body: object = {}) => vscode.postMessage({ type, ...body });
const previous = vscode.getState();
const state: Saved = {
  filters: { ...emptyFilters, ...previous?.filters },
  page: previous?.page || 1,
  size: previous?.size || 50,
  selected: previous?.selected,
  advanced: previous?.advanced || false,
  prefs: { ...defaults, ...previous?.prefs },
  height: previous?.height ?? 36,
  expanded: previous?.expanded || false,
};
const persist = () => vscode.setState(state);
const root = document.querySelector<HTMLElement>('#app')!;
const head = el('header', 'top');
const brand = el('div', 'brand');
brand.append(icon('logo'), el('strong', '', 'WARC Viewer'));
const filename = el('span', 'filename mono');
const sample = el('span', 'badge', t('sample'));
sample.hidden = true;
const status = el('div', 'status');
const marker = el('span', 'marker');
const progressText = el('span', 'progress-text', t('scanning'));
const stats = el('span', 'stats');
const progressBar = el('progress', 'scan-bar');
progressBar.max = 100;
label(progressBar, t('scanning'));
const association = el('div', 'association');
const analysisBadge = el('button', 'btn attached');
analysisBadge.type = 'button';
const chooseFile = () => post('attach');
analysisBadge.onclick = chooseFile;
const open = btn(t('open'), chooseFile, 'open', true, 'primary');
open.title = t('attach');
const unlink = btn(t('detach'), () => post('detach'), 'close');
const mapping = fieldDialog(post);
const settings = btn(t('mapping'), mapping.open, 'settings');
const toggleScan = btn(
  t('pause'),
  () => post(progress?.stage === 'paused' ? 'resume' : 'pause'),
  'pause',
);
const rebuild = btn(
  t('reload'),
  () => {
    state.selected = undefined;
    state.page = 1;
    state.expanded = false;
    persist();
    list = undefined;
    progress = undefined;
    currentDetail = undefined;
    detailSeq++;
    seq++;
    waitingPage = false;
    updateExpand();
    body.replaceChildren();
    pager.hidden = true;
    empty.hidden = false;
    empty.textContent = t('waiting');
    inspector.reset(t('waiting'));
    dismiss();
    post('rebuild');
  },
  'reload',
);
const exportBtn = btn(t('export'), () => post('export', { filters: state.filters }), 'download');
const headerActions = el('div', 'header-actions');
status.append(marker, progressText, stats);
association.append(open, analysisBadge, unlink, settings);
analysisBadge.hidden = unlink.hidden = true;
headerActions.append(association, exportBtn, toggleScan, rebuild);
head.append(brand, filename, sample, status, headerActions);
const notice = el('div', 'alert');
const alertText = el('span');
notice.hidden = true;
notice.setAttribute('role', 'alert');
function dismiss() {
  notice.hidden = true;
}
function showError(message: string) {
  alertText.textContent = message;
  alertText.title = message;
  notice.hidden = false;
}
notice.append(icon('warning'), alertText, btn(t('close'), dismiss, 'close'));
const filters = el('div', 'filters');
const primary = el('div', 'filter-main');
const extra = el('div', 'filter-advanced');
const inputs = new Map<keyof Filters, HTMLInputElement | HTMLSelectElement>();
let debounce: number | undefined;
function changed() {
  window.clearTimeout(debounce);
  state.page = 1;
  state.selected = undefined;
  for (const [key, input] of inputs) state.filters[key] = input.value;
  persist();
  request();
}
function input(key: keyof Filters, placeholder: string, title = placeholder, ico?: 'search' | 'domain') {
  const box = el('div', 'input ' + key);
  const node = el('input');
  node.value = state.filters[key];
  node.type = 'search';
  node.placeholder = placeholder;
  node.autocomplete = 'off';
  node.spellcheck = false;
  node.maxLength = 1024;
  label(node, title);
  if (ico) box.append(icon(ico));
  box.append(node);
  inputs.set(key, node);
  node.oninput = () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(changed, 180);
  };
  node.onkeydown = (e) => {
    if (e.key === 'Enter') changed();
  };
  return box;
}
function select(key: 'kind' | 'analysis', title: string, values: [string, string][]) {
  const node = el('select', key);
  label(node, title);
  node.append(...values.map(([k, v]) => option(k, v)));
  if (state.filters[key] && !values.some(([k]) => k === state.filters[key]))
    node.append(option(state.filters[key], state.filters[key]));
  node.value = state.filters[key];
  node.onchange = changed;
  inputs.set(key, node);
  return node;
}
const kind = select('kind', t('kind'), [['', t('allTypes')]]);
const analysisSelect = select('analysis', t('result'), [
  ['', t('result')],
  ['matched', t('matched')],
  ['filtered', t('filtered')],
  ['missing', t('missing')],
]);
const clear = btn(
  t('clear'),
  () => {
    for (const v of inputs.values()) v.value = '';
    changed();
  },
  'reset',
);
const advanced = btn(
  t('more'),
  () => {
    state.advanced = !state.advanced;
    updateFilters();
    persist();
  },
  'filter',
  true,
  'control',
);
primary.append(
  input('q', t('q'), t('q') + '   /', 'search'),
  input('domain', t('domain'), t('domainTip'), 'domain'),
  kind,
  input('language', t('language'), t('languageTip')),
  input('status', t('status'), t('statusTip')),
  advanced,
  clear,
);
extra.append(
  input('mime', t('mime') + ' · text/html'),
  input('position', t('position'), t('positionTip')),
  analysisSelect,
);
filters.append(primary, extra);
function updateFilters() {
  extra.hidden = !state.advanced;
  const count =
    Number(!!state.filters.mime) + Number(!!state.filters.analysis) + Number(!!state.filters.position);
  const title = t(state.advanced ? 'collapse' : 'more');
  label(advanced, title);
  advanced.querySelector('.btn-label')!.textContent = t('filterPrompt') + (count ? ' · ' + count : '');
  advanced.classList.toggle('active', state.advanced || !!count);
  advanced.setAttribute('aria-expanded', String(state.advanced));
  clear.disabled = !Object.values(state.filters).some(Boolean);
  for (const [k, node] of inputs) node.classList.toggle('filled', !!state.filters[k]);
}

const area = el('div', 'records');
const table = el('table');
label(table, t('keyboard'));
table.tabIndex = 0;
const columns = el('colgroup'),
  tr = el('tr'),
  thead = el('thead');
const headings = [
  ['number', '#', t('keyboard')],
  ['kind', t('kind'), t('kind')],
  ['url', t('url'), t('url')],
  ['status', 'HTTP', t('statusTip')],
  ['language', t('language'), t('languageTip')],
  ['mime', t('mime'), t('mime')],
  ['size', t('size'), t('sizeTip')],
  ['offset', t('offset'), t('offsetTip')],
  ['date', t('when'), t('when')],
];
for (const [key, name, title] of headings) {
  columns.append(el('col', 'c-' + key));
  const th = el('th', 'c-' + key, name);
  th.title = title;
  th.scope = 'col';
  tr.append(th);
}
thead.append(tr);
const body = el('tbody');
table.append(columns, thead, body);
const empty = el('div', 'table-empty', t('waiting'));
area.append(table, empty);
function cell(key: string, text: string, cls = '', title = text) {
  const td = el('td', 'c-' + key + ' ' + cls, text || '—');
  td.title = title;
  return td;
}
function rowView(row: ListRow) {
  const tr = el('tr');
  tr.dataset.no = String(row.no);
  tr.tabIndex = -1;
  tr.setAttribute('aria-selected', String(row.no === state.selected));
  const no = cell('number', num(row.no), 'mono');
  const kind = cell('kind', '', '', row.kind);
  kind.replaceChildren(
    el(
      'span',
      'kind-label ' +
        (['response', 'request', 'metadata', 'revisit', 'conversion'].includes(row.kind)
          ? row.kind
          : ''),
      row.kind,
    ),
  );
  const url = cell('url', '', '', row.url || row.rid);
  url.replaceChildren();
  if (row.matched) {
    const dot = el('span', 'link-dot' + (row.filtered ? ' flagged' : ''));
    dot.title = t(row.filtered ? 'filtered' : 'matched');
    url.append(dot);
  }
  if (row.domain && row.url.toLowerCase().includes(row.domain)) {
    const end = row.url.toLowerCase().indexOf(row.domain) + row.domain.length;
    url.append(el('span', 'host', row.url.slice(0, end)), el('span', 'path', row.url.slice(end)));
  } else url.append(row.url || row.rid || t('unlisted'));
  const code = cell('status', row.status, 'mono ' + (row.status ? 's' + row.status[0] : 'muted'));
  const size = cell('size', bytes(row.length), 'mono', num(row.length) + ' B');
  const offset = cell(
    'offset',
    String(row.offset) + (row.innerOffset ? '+' + row.innerOffset : ''),
    'mono',
  );
  tr.append(
    no,
    kind,
    url,
    code,
    cell('language', row.language, 'mono'),
    cell('mime', row.mime),
    size,
    offset,
    cell('date', row.date.slice(0, 10), 'mono', row.date),
  );
  tr.onclick = () => selectRecord(row.no);
  tr.ondblclick = () => toggleExpand();
  return tr;
}

const pager = el('div', 'pager');
const range = el('span', 'range');
range.setAttribute('aria-live', 'polite');
const details = el('span', 'row-summary mono');
const pages = el('div', 'pages');
const pageNum = el('input', 'page-no mono');
pageNum.type = 'number';
pageNum.min = '1';
label(pageNum, t('page'));
const pageCount = el('span', 'mono');
const prev = btn(t('previous'), () => goTo(state.page - 1), 'left');
const next = btn(t('next'), () => goTo(state.page + 1), 'right');
const pageSize = el('select', 'page-size');
label(pageSize, t('perPage'));
function sizes() {
  pageSize.replaceChildren(
    ...[...new Set([25, 50, 100, 200, state.size])]
      .sort((a, b) => a - b)
      .map((n) => option(String(n), num(n) + t('sizeSuffix'))),
  );
  pageSize.value = String(state.size);
}
pageSize.onchange = () => {
  state.size = Number(pageSize.value);
  goTo(1);
};
pageNum.onchange = () => goTo(Number(pageNum.value) || 1);
pageNum.onkeydown = (e) => {
  if (e.key === 'Enter') {
    pageNum.blur();
  }
};
pages.append(pageSize, prev, pageNum, pageCount, next);
pager.append(range, details, pages);
pager.hidden = true;
function goTo(n: number) {
  state.page = clamp(n, 1, Math.max(1, Number(pageNum.max)), 1);
  state.selected = undefined;
  persist();
  request();
}
let list: Page | undefined;
let progress: ScanProgress | undefined;
let linked: AnalysisInfo | null = null;
let seq = 0,
  detailSeq = 0;
let waitingPage = false,
  queued = false,
  currentDetail: number | undefined;
let pendingDetail: number | undefined;
let lastRequestedAt = 0;
const inspector = new Inspector(state.prefs, {
  copy: (text) => post('copy', { text }),
  save: (mode, no) => post('save', { mode, no }),
  attach: chooseFile,
  toggle: toggleExpand,
  persist,
  expanded: () => state.expanded,
});
const split = el('div', 'split');
split.tabIndex = 0;
split.setAttribute('role', 'separator');
split.setAttribute('aria-orientation', 'horizontal');
label(split, t('resize'));
function adjustHeight(value: number) {
  state.height = Math.max(15, Math.min(70, Math.round(value)));
  split.setAttribute('aria-valuenow', String(state.height));
  root.style.setProperty('--table-height', state.height + 'vh');
}
split.onpointerdown = (e) => {
  split.setPointerCapture(e.pointerId);
  root.classList.add('resizing');
};
split.onpointermove = (e) => {
  if (split.hasPointerCapture(e.pointerId))
    adjustHeight(
      ((e.clientY - area.getBoundingClientRect().top - pager.offsetHeight) / window.innerHeight) * 100,
    );
};
split.onlostpointercapture = () => {
  root.classList.remove('resizing');
  persist();
};
split.ondblclick = () => {
  adjustHeight(36);
  persist();
};
split.onkeydown = (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    adjustHeight(state.height + (e.key === 'ArrowDown' ? 3 : -3));
    persist();
    e.preventDefault();
  }
};
const toast = el('div', 'toast');
toast.setAttribute('role', 'status');
toast.hidden = true;
let toastTimer: number;
function flash(message: string) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2300);
}
root.append(head, progressBar, notice, filters, area, pager, split, inspector.root, toast);
adjustHeight(state.height);
function updateExpand() {
  root.classList.toggle('expanded', state.expanded);
  inspector.update();
}
function toggleExpand() {
  state.expanded = !state.expanded;
  persist();
  updateExpand();
}
function request(auto = false) {
  if (auto && waitingPage) {
    queued = true;
    return;
  }
  waitingPage = true;
  lastRequestedAt = performance.now();
  queued = false;
  const request: PageRequest = {
    filters: state.filters,
    page: state.page,
    size: state.size,
    seq: ++seq,
  };
  updateFilters();
  post('page', { request });
}
function selectRecord(no: number, reveal = true) {
  const row = list?.rows.find((r) => r.no === no);
  if (!row) return;
  state.selected = no;
  persist();
  for (const tr of body.rows) tr.setAttribute('aria-selected', String(tr.dataset.no === String(no)));
  const active = body.querySelector('tr[aria-selected=true]');
  details.textContent = [
    row.mime,
    row.date?.slice(0, 19).replace('T', ' '),
    t('offset') + ' ' + row.offset + (row.innerOffset ? '+' + row.innerOffset : ''),
  ]
    .filter(Boolean)
    .join('   ·   ');
  details.title = details.textContent;
  if (active && reveal) {
    const rect = active.getBoundingClientRect(),
      box = area.getBoundingClientRect();
    if (rect.bottom > box.bottom) area.scrollTop += rect.bottom - box.bottom;
    else if (rect.top < box.top + thead.offsetHeight)
      area.scrollTop += rect.top - box.top - thead.offsetHeight;
  }
  if (currentDetail === no) return;
  currentDetail = no;
  const current = ++detailSeq;
  pendingDetail = current;
  window.setTimeout(() => {
    if (current === pendingDetail && current === detailSeq) inspector.reset(t('loading'));
  }, 160);
  post('detail', { no, seq: current });
}
let selectLast = false;
function renderPage(result: Page) {
  if (result.seq !== seq) return;
  waitingPage = false;
  const old = list;
  list = result;
  const { total, page, size, rows, kinds, scanned } = result;
  state.page = page;
  const max = Math.max(1, Math.ceil(total / size));
  for (const k of kinds) if (![...kind.options].some((o) => o.value === k)) kind.append(option(k, k));
  if (document.activeElement !== pageNum) pageNum.value = String(page);
  pageNum.max = String(max);
  pageCount.textContent = '/ ' + num(max);
  prev.disabled = page <= 1;
  next.disabled = page >= max;
  const start = (page - 1) * size;
  range.replaceChildren(
    el('b', '', total ? num(start + 1) + '–' + num(start + rows.length) : '0'),
    ' / ' + num(total) + ' ' + t('recorded'),
  );
  range.title = t('count') + ' ' + num(scanned) + ' ' + t('recorded');
  pager.hidden = false;
  const preserve =
    old?.page === page && old?.rows[0]?.no === rows[0]?.no && state.selected !== undefined;
  const savedScroll = preserve ? area.scrollTop : 0;
  body.replaceChildren(...rows.map(rowView));
  area.scrollTop = savedScroll;
  empty.hidden = !!rows.length;
  if (!rows.length) {
    const waiting = progress?.stage === 'scanning' && !scanned;
    empty.replaceChildren(blank(t(waiting ? 'waiting' : 'empty'), 'search'));
    details.textContent = '';
    state.selected = undefined;
    currentDetail = undefined;
    detailSeq++;
    state.expanded = false;
    updateExpand();
    inspector.reset(t('choose'));
  } else {
    const initial = !old?.rows.length && page === 1;
    const row =
      rows.find((r) => r.no === state.selected) ??
      (selectLast
        ? rows[rows.length - 1]
        : initial
          ? (rows.find((r) => r.kind === 'response') ?? rows[0])
          : rows[0]);
    selectLast = false;
    selectRecord(row.no, !preserve);
  }
  if (queued) request(true);
}
function setProgress(p: ScanProgress) {
  progress = p;
  const pct = Math.min(100, Math.floor((100 * p.bytes) / Math.max(1, p.size)));
  const active = p.stage === 'scanning' || p.stage === 'paused';
  progressBar.value = pct;
  progressBar.hidden = !active;
  status.dataset.stage = p.stage;
  progressText.textContent = t(p.stage) + (active ? ' ' + pct + '%' : '');
  stats.textContent = num(p.scanned) + ' ' + t('recorded') + ' · ' + bytes(p.size);
  status.title = [
    p.gzip ? 'GZIP' : 'WARC',
    bytes(p.bytes) + ' / ' + bytes(p.size),
    p.persistent ? t('onDisk') : t('temp'),
  ].join(' · ');
  label(toggleScan, t(p.stage === 'paused' ? 'resume' : 'pause'));
  toggleScan.replaceChildren(icon(p.stage === 'paused' ? 'resume' : 'pause'));
  toggleScan.hidden = !active;
  exportBtn.disabled = !p.scanned;
  exportBtn.title = t('export') + (active ? ' · ' + t('indexOnly') : '');
  if (p.stage === 'partial') showError(t('stageError') + ' ' + p.message);
  if (!active || !list?.rows.length || performance.now() - lastRequestedAt > 900) request(true);
}
function setAnalysis(info: AnalysisInfo | null) {
  linked = info;
  open.hidden = !!info;
  analysisBadge.hidden = unlink.hidden = !info;
  if (info) {
    const text = info.loading ? t('matching') + ' ' + info.progress + '%' : info.file;
    analysisBadge.replaceChildren(icon('link'), el('span', 'analysis-file', text));
    const warnings = [
      info.rejected ? num(info.rejected) + ' ' + t('invalid') : '',
      info.duplicates ? num(info.duplicates) + ' ' + t('duplicates') : '',
    ].filter(Boolean);
    if (warnings.length) analysisBadge.append(icon('warning'));
    label(
      analysisBadge,
      [info.file, num(info.count) + ' ' + t('rows'), ...warnings, t('replace')].join(' · '),
    );
    if (!info.loading && warnings.length) showError(warnings.join(' · '));
  }
  if (!info?.loading) {
    if (!info) {
      state.filters.analysis = '';
      analysisSelect.value = '';
    }
    currentDetail = undefined;
    pendingDetail = undefined;
    detailSeq++;
    request();
  }
}
window.addEventListener(
  'message',
  (
    event: MessageEvent<
      | HostEvent
      | { type: 'init'; file: string; pageSize: number; sample: boolean; fields?: FieldMap }
      | { type: 'copied' | 'saving' }
    >,
  ) => {
    const m = event.data;
    switch (m.type) {
      case 'init':
        mapping.init(m.fields);
        filename.textContent = m.file;
        filename.title = m.file;
        sample.hidden = !m.sample;
        if (!previous) state.size = m.pageSize;
        sizes();
        updateFilters();
        updateExpand();
        break;
      case 'progress':
        setProgress(m.progress);
        break;
      case 'analysis':
        setAnalysis(m.info);
        break;
      case 'page':
        renderPage(m.result);
        break;
      case 'detail':
        if (m.seq !== detailSeq || m.preview.row.no !== state.selected) return;
        pendingDetail = undefined;
        inspector.display(m.preview, !!linked);
        currentDetail = m.preview.row.no;
        if (document.body.dataset.hostTest)
          post('host-test', {
            rows: body.rows.length,
            panes: document.querySelectorAll('.pane').length,
            matched: !!m.preview.analysis,
            hasSource: !!document.querySelector('.source')?.textContent,
            styled: getComputedStyle(root).display === 'flex',
          });
        break;
      case 'done':
        toast.hidden = true;
        break;
      case 'saving':
        flash(t('saving'));
        break;
      case 'copied':
        flash(t('copied'));
        break;
      case 'error':
        if (m.seq !== undefined && m.seq !== detailSeq) return;
        if (m.action === 'detail') {
          pendingDetail = undefined;
          currentDetail = undefined;
          inspector.reset(m.message);
        }
        if (m.action === 'worker' || m.action === 'scan') {
          state.expanded = false;
          updateExpand();
          empty.hidden = false;
          empty.textContent = t('failed');
          toggleScan.hidden = true;
          progressBar.hidden = true;
          progressText.textContent = t('partial');
          status.dataset.stage = 'partial';
        }
        waitingPage = false;
        showError(m.message);
        break;
    }
  },
);
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  )
    return;
  if (e.key === '/') {
    e.preventDefault();
    state.expanded = false;
    updateExpand();
    inputs.get('q')?.focus();
    return;
  }
  if (e.key === 'Escape' && state.expanded) {
    toggleExpand();
    return;
  }
  if (e.target === split || (e.target as HTMLElement)?.closest('.scroll')) return;
  if (!list || !list.rows.length) return;
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    const i = list.rows.findIndex((r) => r.no === state.selected),
      step = e.key === 'ArrowDown' ? 1 : -1;
    const row = list.rows[i + step];
    e.preventDefault();
    if (row) selectRecord(row.no);
    else if (step === 1 && !next.disabled) goTo(state.page + 1);
    else if (step === -1 && !prev.disabled) {
      selectLast = true;
      goTo(state.page - 1);
    }
  }
});
post('ready');
