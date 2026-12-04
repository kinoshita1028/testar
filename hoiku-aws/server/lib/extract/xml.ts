// とても小さな XML の読み取り（土台の lib/xml.ts の xmlTokens() と同じ考え）。DOCTYPE があれば止める。
export type Tok = { t: 'open' | 'close' | 'empty'; name: string; attrs: Record<string, string> } | { t: 'text'; text: string };
const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e[0] === '#') { const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    return ENT[e] ?? m;
  });
}
export function* xmlTokens(xml: string): Generator<Tok> {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('XML_DOCTYPE');
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) yield { t: 'text', text: m[1] };
    else if (m[3]) {
      const attrs: Record<string, string> = {};
      if (m[4]) for (const a of m[4].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = unescapeXml(a[2] ?? a[3] ?? '');
      yield { t: m[2] ? 'close' : m[5] ? 'empty' : 'open', name: m[3], attrs };
    } else if (m[6] !== undefined) yield { t: 'text', text: unescapeXml(m[6]) };
  }
}
