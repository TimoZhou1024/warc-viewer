export interface TextDiff {
  removed: Set<number>;
  added: Set<number>;
}
// Longest common subsequence on normalized lines. Bound both memory and work.
export function lineDiff(a: string, b: string): TextDiff | undefined {
  if (a.length + b.length > 512 * 1024) return;
  const before = a.split(/\r?\n/),
    after = b.split(/\r?\n/);
  if (before.length + after.length > 4000 || before.length * after.length > 800000) return;
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
  const x = before.map(normalize),
    y = after.map(normalize);
  const n = x.length,
    m = y.length;
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const pos = i * width + j;
      dp[pos] = x[i] === y[j] ? 1 + dp[pos + width + 1] : Math.max(dp[pos + width], dp[pos + 1]);
    }
  }
  const removed = new Set<number>(),
    added = new Set<number>();
  let i = 0,
    j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      i++;
      j++;
      continue;
    }
    const pos = i * width + j;
    if (i < n && (j === m || dp[pos + width] >= dp[pos + 1])) {
      if (x[i]) removed.add(i);
      i++;
    } else {
      if (y[j]) added.add(j);
      j++;
    }
  }
  return { removed, added };
}
