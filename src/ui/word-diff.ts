// Embedded in the page like agentName. Return plain text so the renderer can escape both sides.
export function wordDiff(before: string, after: string) {
  const tokens = (s: string) => s.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) ?? [];
  const a = tokens(before), b = tokens(after);
  const left = new Set<number>(), right = new Set<number>();
  let i = 0, j = 0, n = a.length, m = b.length;
  while (i < n && j < m && a[i] === b[j]) { left.add(i++); right.add(j++); }
  while (n > i && m > j && a[n-1] === b[m-1]) { left.add(--n); right.add(--m); }
  // Bound the longest common subsequence table for unusually large pasted lessons.
  if (i < n && j < m && (n-i)*(m-j) < 1_000_000) {
    const x = i, y = j;
    const lengths = Array.from({length:n-x+1}, () => new Uint32Array(m-y+1));
    for (let p=n-x-1; p>=0; p--) for (let q=m-y-1; q>=0; q--)
      lengths[p]![q] = a[x+p] === b[y+q] ? 1 + lengths[p+1]![q+1]! : Math.max(lengths[p+1]![q]!, lengths[p]![q+1]!);
    while (i<n && j<m) {
      if (a[i] === b[j]) { left.add(i++); right.add(j++); }
      else if (lengths[i-x+1]![j-y]! > lengths[i-x]![j-y+1]!) i++;
      else j++;
    }
  }
  function parts(words: string[], same: Set<number>) {
    const out: { text:string; changed:boolean }[] = [];
    words.forEach((text,k) => {
      const changed = !same.has(k), last = out.at(-1);
      if (last?.changed === changed) last.text += text;
      else out.push({text,changed});
    });
    return out;
  }
  return { before:parts(a,left), after:parts(b,right) };
}
