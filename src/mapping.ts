import { fieldNames, sanitizeFields, type FieldMap, type FieldName } from './types';
import { btn, el, label } from './ui';

const pair = (en: string, zh: string) => (document.documentElement.lang.startsWith('zh') ? zh : en);
const paths: Record<FieldName, [string, string]> = {
  recordId: ['WARC Record ID', 'warc_record_id'],
  offset: [pair('File offset', '文件偏移量'), 'offset'],
  innerOffset: [pair('Offset inside gzip', 'gzip 内偏移量'), 'innerOffset'],
  url: ['URL', 'url'],
  language: [pair('Language', '语言'), 'language'],
  apo: [pair('APO extraction', 'APO 抽取正文'), 'apo_text'],
  clean: [pair('Cleaned text', '清洗后正文'), 'clean_text'],
  duplicate: [pair('Duplication', '重复度'), 'duplicate_ratio'],
  quality: [pair('Quality score', '质量分'), 'quality_score'],
  tokens: [pair('Token count', 'Token 数'), 'token_count'],
  reason: [pair('Filter reason', '过滤原因'), 'filter_reason'],
};
export function fieldDialog(post: (type: string, body?: object) => void, dataset = false) {
  const modal = el('dialog', 'mapping');
  const head = el('div', 'mapping-heading');
  const title = pair('JSONL field mapping', 'JSONL 字段映射');
  label(modal, title);
  head.append(
    el('h2', '', title),
    btn(pair('Close', '关闭'), () => modal.close(), 'close'),
  );
  const body = el('div', 'mapping-body');
  body.append(
    el(
      'p',
      'muted',
      dataset
        ? pair(
            'Map filters and text fields using paths such as metrics.score. Leave blank for automatic detection. Applying changes rebuilds the temporary index.',
            '用 metrics.score 等路径指定筛选和正文字段。留空时自动识别。应用后会重新建立本次浏览的临时索引。',
          )
        : pair(
            'Use a JSON path such as doc.text. Blank fields use built-in aliases. Changes apply to this editor only.',
            '填写 JSON 路径，例如 doc.text。留空时自动识别常用字段。修改仅对此编辑器生效。',
          ),
    ),
  );
  const grid = el('div', 'mapping-grid');
  const inputs = new Map<FieldName, HTMLInputElement>();
  for (const key of fieldNames) {
    if (dataset && ['recordId', 'offset', 'innerOffset'].includes(key)) continue;
    const [name, placeholder] = paths[key];
    const item = el('label', 'map-field', name);
    const input = el('input', 'mono');
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 256;
    input.placeholder = placeholder;
    inputs.set(key, input);
    item.append(input);
    grid.append(item);
  }
  body.append(grid);
  const footer = el('div', 'mapping-footer');
  const get = () => sanitizeFields(Object.fromEntries([...inputs].map(([k, v]) => [k, v.value])));
  let current: FieldMap = {};
  const fill = (fields: FieldMap) => {
    for (const [key, v] of inputs) v.value = fields[key] || '';
  };
  const clear = btn(pair('Reset', '重置'), () => fill({}), 'reset', true);
  const settings = btn(
    pair('VS Code settings', 'VS Code 设置'),
    () => {
      modal.close();
      post('settings');
    },
    'settings',
    true,
  );
  const copy = btn(
    pair('Copy settings JSON', '复制设置 JSON'),
    () => {
      post('copy', { text: JSON.stringify({ 'warcViewer.analysisFields': get() }, null, 2) });
      copy.classList.add('active');
      setTimeout(() => copy.classList.remove('active'), 1400);
    },
    'copy',
  );
  const apply = btn(
    pair('Apply', '应用映射'),
    () => {
      current = get();
      modal.close();
      post('mapFields', { fields: current });
    },
    undefined,
    false,
    'primary',
  );
  footer.append(clear, settings, copy, apply);
  modal.append(head, body, footer);
  document.body.append(modal);
  return {
    init: (fields?: FieldMap) => {
      current = sanitizeFields(fields);
    },
    open: () => {
      fill(current);
      modal.showModal();
      inputs.get(dataset ? 'language' : 'recordId')?.focus();
    },
  };
}
