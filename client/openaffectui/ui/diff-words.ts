export type DiffSegment =
  | { type: 'equal'; text: string }
  | { type: 'change'; remove: string; insert: string };

const TOKEN = /[\p{L}\p{N}\p{M}_'’\-\u200c]+\s*|[^\p{L}\p{N}\p{M}\s\u200c]+\s*/gu;
const tokenize = (s: string): string[] => {
  const t = s.trim().match(TOKEN) ?? [];
  if (t.length && !/\s$/.test(t[t.length - 1])) t[t.length - 1] += ' ';
  return t;
};
const key = (t: string) => t.trim();

export function diffWords(original: string, suggested: string): DiffSegment[] {
  const a = tokenize(original);
  const b = tokenize(suggested);
  const n = a.length;
  const m = b.length;
  const out: DiffSegment[] = [];
  let rem = '';
  let ins = '';
  const flush = () => {
    if (rem || ins) out.push({ type: 'change', remove: rem, insert: ins });
    rem = '';
    ins = '';
  };
  const equal = (text: string) => {
    flush();
    const last = out[out.length - 1];
    if (last && last.type === 'equal') last.text += text;
    else out.push({ type: 'equal', text });
  };

  if (n * m > 4_000_000) {
    rem = a.join('');
    ins = b.join('');
    flush();
    return out;
  }

  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = key(a[i]) === key(b[j]) ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (key(a[i]) === key(b[j])) { equal(b[j]); i++; j++; }
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) rem += a[i++];
    else ins += b[j++];
  }
  while (i < n) rem += a[i++];
  while (j < m) ins += b[j++];
  flush();
  return out;
}
