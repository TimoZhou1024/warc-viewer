export type Locale = 'zh-CN' | 'en';

export interface RecordRow {
  no: number;
  offset: number;
  innerOffset: number;
  headerBytes: number;
  length: number;
  kind: string;
  rid: string;
  url: string;
  domain: string;
  date: string;
  status: string;
  mime: string;
  language: string;
  truncated: string;
}

export type FieldName =
  | 'recordId'
  | 'offset'
  | 'innerOffset'
  | 'url'
  | 'language'
  | 'apo'
  | 'clean'
  | 'duplicate'
  | 'quality'
  | 'tokens'
  | 'reason';
export type FieldMap = Partial<Record<FieldName, string>>;
export const fieldNames: FieldName[] = [
  'recordId',
  'offset',
  'innerOffset',
  'url',
  'language',
  'apo',
  'clean',
  'duplicate',
  'quality',
  'tokens',
  'reason',
];
export function sanitizeFields(fields?: FieldMap): FieldMap {
  const result: FieldMap = {};
  for (const key of fieldNames) {
    const v = fields?.[key];
    if (typeof v === 'string' && v.trim()) result[key] = v.trim().slice(0, 256);
  }
  return result;
}
export interface Metrics {
  duplicate: string;
  quality: string;
  tokens: string;
  reason: string;
}
export interface Analysis extends Metrics {
  apo: string | null;
  clean: string | null;
  clipped: boolean;
  match: string;
  line: number;
}
export interface AnalysisInfo {
  file: string;
  count: number;
  rejected: number;
  duplicates: number;
  loading: boolean;
  progress: number;
}
export interface Preview {
  row: RecordRow;
  warc: string;
  http: string;
  payload: string;
  encoding: string;
  binary: boolean;
  clipped: boolean;
  warning: string;
  analysis?: Analysis;
}

export interface Filters {
  q: string;
  domain: string;
  language: string;
  status: string;
  kind: string;
  mime: string;
  analysis: string;
  position: string;
}
export const emptyFilters: Filters = {
  q: '',
  domain: '',
  language: '',
  status: '',
  kind: '',
  mime: '',
  analysis: '',
  position: '',
};
export interface PageRequest {
  filters: Filters;
  page: number;
  size: number;
  seq: number;
}
export interface ListRow extends RecordRow {
  matched: number;
  filtered: number;
}
export interface Page extends PageRequest {
  rows: ListRow[];
  total: number;
  scanned: number;
  kinds: string[];
}
export type Stage = 'scanning' | 'paused' | 'ready' | 'cached' | 'partial';
export interface ScanProgress {
  stage: Stage;
  scanned: number;
  bytes: number;
  size: number;
  gzip: boolean;
  message: string;
  persistent: boolean;
}
export interface Options {
  file: string;
  cacheDir?: string;
  previewBytes: number;
  rebuild: boolean;
}
export type Task =
  | { type: 'page'; request: PageRequest }
  | { type: 'detail'; no: number; seq: number }
  | { type: 'attach'; file: string; fields: FieldMap }
  | { type: 'detach' | 'pause' | 'resume' | 'close' }
  | { type: 'export'; file: string; filters: Filters }
  | { type: 'save'; file: string; no: number; mode: 'record' | 'payload' };
export type Event =
  | { type: 'page'; result: Page }
  | { type: 'progress'; progress: ScanProgress }
  | { type: 'detail'; preview: Preview; seq: number }
  | { type: 'analysis'; info: AnalysisInfo | null }
  | { type: 'done'; action: 'export' | 'save'; count: number }
  | { type: 'error'; message: string; action: string; seq?: number };
export function sanitizeRequest(input?: Partial<PageRequest>): PageRequest {
  const filters = { ...emptyFilters };
  for (const k of Object.keys(filters) as (keyof Filters)[]) {
    const v = input?.filters?.[k];
    if (typeof v === 'string') filters[k] = v.slice(0, 1024).trim();
  }
  return {
    filters,
    page: clamp(input?.page, 1, 1e9, 1),
    size: clamp(input?.size, 10, 250, 50),
    seq: clamp(input?.seq, 0, 1e12, 0),
  };
}
export function clamp(n: unknown, min: number, max: number, fallback: number): number {
  return typeof n === 'number' && Number.isSafeInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
