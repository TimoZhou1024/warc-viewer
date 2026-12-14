// Insert only whitespace between tokens. JSON.parse / stringify round-trips
// can round 64-bit IDs, normalize exponents or drop repeated object keys.
export function prettyJson(source: string): string {
  let result = '',
    indent = 0,
    prev = '',
    tokens = 0;
  const nl = () => '\n' + '  '.repeat(indent);
  // Only called for a complete row already validated by the worker.
  for (let i = 0; i < source.length;) {
    if (++tokens > 180000 || result.length > 5 * 1024 * 1024) return source;
    const c = source[i++];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') continue;
    if (c === '}' || c === ']') {
      indent--;
      if (indent < 0) return source;
      if (prev !== '{' && prev !== '[') result += nl();
    } else if (prev === ',' || prev === '[' || prev === '{') result += nl();
    if (c === '{' || c === '[') {
      if (++indent > 120) return source;
      result += c;
    } else if (c === '"') {
      const start = i - 1;
      while (i < source.length) {
        const ch = source[i++];
        if (ch === '\\') i++;
        else if (ch === '"') break;
      }
      result += source.slice(start, i);
    } else if (c === ':') result += ': ';
    else if (/[-\dntf]/.test(c)) {
      const start = i - 1;
      while (i < source.length && !/[,\s\]}]/.test(source[i])) i++;
      result += source.slice(start, i);
    } else result += c;
    prev = c;
  }
  return result;
}
