// 日本語の語の検索のための「二文字の組」。取り込み（索引）と質問（検索）で同じ関数を使う。
const HIRAGANA_ONLY = /^[ぁ-ゖゝゞー]+$/;

/** 1. NFKC → 小文字。2. 文字・数字以外で区切る。3. 英字の続き・数字の続きは 1 つの単位、それ以外は 1 文字が 1 単位。 */
export function units(text: string): string[][] {
  const s = text.normalize('NFKC').toLowerCase();
  const segs: string[][] = []; let cur: string[] = [];
  const re = /[a-z]+|[0-9]+|[\p{L}\p{N}ー々〆]/gu; let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index !== last && cur.length) { segs.push(cur); cur = []; }
    cur.push(m[0].slice(0, 40)); last = m.index + m[0].length;
  }
  if (cur.length) segs.push(cur);
  return segs;
}
/** 索引用：単位が英字・数字ならそのまま 1 語。となりあう 2 単位をつないだ組。1 単位だけの区切りはその 1 文字。 */
export function indexTokens(text: string, max = 4000): string[] {
  const out = new Set<string>();
  for (const seg of units(text)) {
    if (seg.length === 1) out.add(seg[0]!);
    for (let i = 0; i < seg.length; i++) {
      if (/^[a-z0-9]/.test(seg[i]!)) out.add(seg[i]!);
      if (i + 1 < seg.length) out.add(seg[i]! + seg[i + 1]!);
      if (out.size >= max) return [...out];
    }
  }
  return [...out];
}
/** 検索用：同じ切り方。ひらがなだけの組は、ほかの組が 1 つでもあれば捨てる。64 個まで。 */
export function queryTokens(text: string): string[] {
  const all = indexTokens(text, 400);
  const strong = all.filter((t) => !HIRAGANA_ONLY.test(t));
  return (strong.length ? strong : all).slice(0, 64);
}
/** to_tsquery に渡す文字列。'避難' | '難訓' の形。 */
export function toTsQuery(tokens: string[]): string {
  return tokens.map((t) => `'${t.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`).join(' | ');
}
