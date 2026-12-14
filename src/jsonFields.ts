import { ALIASES, pick } from './analysis';
import type { FieldMap } from './types';
import type { Column } from './jsonTypes';

type Field = Column & { parts: string[]; value: unknown };
const textNames = ['clean', 'apo'] as const;
const metricNames = ['language', 'quality', 'duplicate', 'tokens', 'reason'] as const;

function kindOf(parts: string[], fields: FieldMap, v: unknown) {
  const name = parts.join('.');
  for (const k of [...metricNames, ...textNames, 'url'] as const) {
    if (fields[k] ? fields[k] === name : ALIASES[k].includes(name)) return k;
  }
  const leaf = parts.at(-1) ?? '';
  if (
    /^(?:content|text|body|article|description|prompt|response|messages?|completion|output|input|markdown|document|answer|question|summary|paragraphs)$/i.test(
      leaf,
    )
  )
    return 'text';
  if (/^(?:title|name|headline|subject)$/i.test(leaf)) return 'title';
  if (/^(?:id|key|uuid|doc_id|record_id|warc_record_id)$/i.test(leaf)) return 'id';
  if (typeof v === 'number') return 'number';
  return 'other';
}

// A column id encodes literal key components. {"a.b":1} and {"a":{"b":2}} remain distinct.
export function discover(
  data: unknown,
  fields: FieldMap,
  limit = 192,
  known?: ReadonlyMap<string, Column>,
): Field[] {
  const result: Field[] = [];
  let budget = limit * 2;
  function visit(x: unknown, parts: string[]) {
    if (result.length >= limit || --budget < 0) return;
    if (x !== null && typeof x === 'object' && !Array.isArray(x) && parts.length < 6) {
      let seen = false;
      for (const k in x) {
        if (!Object.hasOwn(x, k)) continue;
        if (result.length >= limit || budget <= 0) break;
        if (k.length > 256) {
          budget--;
          continue;
        }
        seen = true;
        visit((x as Record<string, unknown>)[k], [...parts, k]);
      }
      if (seen) return;
    }
    const id = JSON.stringify(parts);
    if (id.length > 1024 || known?.has(id)) return;
    const name =
      parts.map((k) => (k && !/[.\[\]"\\\n\r]/.test(k) ? k : '[' + JSON.stringify(k) + ']')).join('.') ||
      '$';
    result.push({ parts, id, name, kind: kindOf(parts, fields, x), value: x });
  }
  visit(data, []);
  return result;
}
export function discoverColumns(data: unknown, fields: FieldMap, known: Map<string, Column>) {
  if (known.size >= 192) return;
  for (const { id, name, kind } of discover(data, fields, 192, known)) {
    if (!known.has(id)) known.set(id, { id, name, kind });
    if (known.size >= 192) break;
  }
}
export function defaultColumns(cols: Column[]) {
  const chosen = new Set<string>();
  const choose = (...kinds: string[]) => {
    for (const k of kinds) {
      const c = cols.find((x) => x.kind === k && !chosen.has(x.id));
      if (c) {
        chosen.add(c.id);
        return;
      }
    }
  };
  choose('title', 'url', 'id');
  choose('clean', 'text', 'apo');
  for (const k of metricNames) choose(k);
  const desired = Math.min(6, cols.length);
  for (const col of cols) {
    if (chosen.size >= desired) break;
    chosen.add(col.id);
  }
  return [...chosen];
}
function at(data: unknown, parts: string[]) {
  let v = data;
  for (const k of parts) {
    if (!v || typeof v !== 'object' || !Object.hasOwn(v, k)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}
function short(x: unknown): string | null {
  if (x === undefined) return null;
  if (Array.isArray(x)) {
    const rendered = x.slice(0, 4).map((y) => (typeof y === 'object' ? '…' : String(y).slice(0, 64)));
    return '[' + rendered.join(', ') + (x.length > 4 ? ', …' : '') + ']';
  }
  if (x !== null && typeof x === 'object') return '{…}';
  if (x === '') return '""';
  const s = String(x);
  return s.slice(0, 180).replace(/\s+/g, ' ') + (s.length > 180 ? '…' : '');
}
export function cellsFor(columns: string[]) {
  const keys = columns.map((id) => JSON.parse(id) as string[]);
  return (data: unknown) => keys.map((parts) => short(at(data, parts)));
}

export function clip(s: string, limit: number) {
  if (Buffer.byteLength(s) <= limit) return { s, clipped: false };
  const b = Buffer.from(s.slice(0, limit));
  return {
    s: new TextDecoder('utf-8', { ignoreBOM: true }).decode(b.subarray(0, limit), { stream: true }),
    clipped: true,
  };
}
function displayText(v: unknown, limit: number) {
  if (typeof v === 'string') return clip(v, limit);
  if (!Array.isArray(v)) return { s: '', clipped: false };
  const parts: string[] = [];
  let bytes = 0;
  for (const item of v) {
    const text =
      typeof item === 'string'
        ? item
        : item && typeof item.content === 'string'
          ? (typeof item.role === 'string' ? item.role + '\n' : '') + item.content
          : '';
    if (!text) continue;
    parts.push(text);
    bytes += Buffer.byteLength(text) + 1;
    if (bytes > limit) break;
  }
  return clip(parts.join('\n'), limit);
}
export function longText(data: unknown, fields: FieldMap, requested: string, limit: number) {
  const sorted = discover(data, fields).filter(
    ({ value }) =>
      typeof value === 'string' ||
      (Array.isArray(value) &&
        value.some((x) => typeof x === 'string' || typeof x?.content === 'string')),
  );
  const rank = (f: Field) => {
    if (f.kind === 'clean') return 0;
    if (f.kind === 'text') return 1;
    if (f.kind === 'apo') return 2;
    if (f.kind === 'title') return 4;
    return 3;
  };
  const length = (f: Field) => (typeof f.value === 'string' ? f.value.length : 0);
  sorted.sort((a, b) => rank(a) - rank(b) || length(b) - length(a));
  const first = sorted.find((x) => x.id === requested) ?? sorted[0];
  const text = displayText(first?.value, limit);
  return {
    textKeys: sorted.map(({ id, name, kind }) => ({ id, name, kind })),
    textKey: first?.id ?? '',
    text: text.s,
    textClipped: text.clipped,
  };
}

// Preserve large numeric identifiers in tables on Node versions with JSON source context.
// Export, raw view and formatted view always use the original UTF-8, without reserialization.
export function tableData(s: string) {
  if (!/\d{16}/.test(s)) return JSON.parse(s);
  try {
    return JSON.parse(s, (_k: string, v: unknown, context?: { source?: string }) => {
      if (
        typeof v === 'number' &&
        !Number.isSafeInteger(v) &&
        context?.source &&
        /^-?\d+$/.test(context.source)
      )
        return context.source;
      return v;
    });
  } catch (e) {
    // V8's reviver traverses recursively. Plain parsing can still handle deeply nested data.
    if (e instanceof RangeError) return JSON.parse(s);
    throw e;
  }
}
export function isFlagged(data: unknown, fields: FieldMap) {
  const reason = pick(data, 'reason', fields);
  if (Array.isArray(reason)) return reason.some((s) => !!String(s ?? '').trim());
  if (reason === false || reason === 0 || reason == null) return false;
  const s = String(reason).trim();
  return !!s && s !== 'false';
}
