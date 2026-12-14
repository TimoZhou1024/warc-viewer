import { clamp, type FieldMap, type ScanProgress } from './types';

export const numericKeys = ['quality', 'duplicate', 'tokens'] as const;
export type NumericKey = (typeof numericKeys)[number];
export const jsonFilterKeys = [
  'q',
  'language',
  'reason',
  'line',
  'qualityMin',
  'qualityMax',
  'duplicateMin',
  'duplicateMax',
  'tokensMin',
  'tokensMax',
] as const;
export type JsonFilters = Record<(typeof jsonFilterKeys)[number], string>;
export const jsonEmpty = Object.fromEntries(jsonFilterKeys.map((k) => [k, ''])) as JsonFilters;
export type Column = { id: string; name: string; kind: string };
export interface JsonRequest {
  seq: number;
  page: number;
  size: number;
  filters: JsonFilters;
  columns: string[];
}
export interface JsonRow {
  no: number;
  line: number;
  bytes: number;
  flagged: boolean;
  cells: (string | null)[];
}
export interface JsonPage extends JsonRequest {
  total: number;
  scanned: number;
  rows: JsonRow[];
  fields: Column[];
}
export interface JsonDetail {
  no: number;
  line: number;
  bytes: number;
  source: string;
  clipped: boolean;
  textKeys: Column[];
  textKey: string;
  text: string;
  textClipped: boolean;
}
export interface JsonProgress extends ScanProgress {
  invalid: number;
  oversize: number;
  blanks: number;
  badLines: number[];
  lines: number;
}
export interface JsonOptions {
  file: string;
  previewBytes: number;
  fields: FieldMap;
}
export type JsonTask =
  | { type: 'page'; request: JsonRequest }
  | { type: 'detail'; no: number; seq: number; textKey: string }
  | { type: 'pause' | 'resume' | 'close' | 'cancelExport' }
  | { type: 'export'; filters: JsonFilters; file: string }
  | { type: 'save'; no: number; file: string };
export type JsonEvent =
  | { type: 'progress'; progress: JsonProgress }
  | { type: 'page'; result: JsonPage }
  | { type: 'searching'; seq: number; count: number; total: number }
  | { type: 'detail'; seq: number; preview: JsonDetail }
  | { type: 'writing'; count: number }
  | { type: 'cancelled' }
  | { type: 'done'; action: 'export' | 'save'; count: number }
  | { type: 'error'; action: string; message: string; seq?: number };

export function cleanJsonRequest(input?: Partial<JsonRequest>): JsonRequest {
  const filters = { ...jsonEmpty };
  for (const k of jsonFilterKeys) {
    const v = input?.filters?.[k];
    if (typeof v === 'string') filters[k] = v.slice(0, k === 'q' ? 1024 : 128).trim();
  }
  const columns = Array.isArray(input?.columns)
    ? [
        ...new Set(
          input.columns.filter((id): id is string => typeof id === 'string' && id.length <= 1024),
        ),
      ].slice(0, 12)
    : [];
  return {
    filters,
    columns,
    seq: clamp(input?.seq, 0, 1e12, 0),
    page: clamp(input?.page, 1, 1e9, 1),
    size: clamp(input?.size, 10, 250, 50),
  };
}
export function numeric(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (
    typeof v === 'string' &&
    v.length < 128 &&
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())
  ) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}
export function rangeError(filters: JsonFilters): NumericKey | 'line' | '' {
  if (
    filters.line &&
    (!/^\d+$/.test(filters.line) || !Number.isSafeInteger(+filters.line) || +filters.line < 1)
  )
    return 'line';
  for (const k of numericKeys) {
    const lo = filters[(k + 'Min') as keyof JsonFilters],
      hi = filters[(k + 'Max') as keyof JsonFilters];
    if (
      (lo && numeric(lo) === null) ||
      (hi && numeric(hi) === null) ||
      (lo && hi && Number(lo) > Number(hi))
    )
      return k;
  }
  return '';
}
