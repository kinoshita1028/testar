// XML の小さな道具（DOM を作らない。タグの位置だけを読む）
export class OoxmlError extends Error {
  readonly code: string;
  readonly detail: Record<string, string | number>;
  constructor(code: string, detail: Record<string, string | number> = {}) {
    super(code); this.code = code; this.detail = detail;
  }
}

export interface Tok { start: number; end: number; kind: 'open' | 'close' | 'empty' | 'other'; name: string }

/** タグを順に読む。引用符の中の > ・コメント・PI を正しく飛ばす。DOCTYPE・CDATA は断る。 */
export function tokens(xml: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  for (;;) {
    const s = xml.indexOf('<', i);
    if (s < 0) break;
    if (xml.startsWith('<!--', s)) {
      const e = xml.indexOf('-->', s + 4); if (e < 0) throw new OoxmlError('XML_BROKEN');
      out.push({ start: s, end: e + 3, kind: 'other', name: '' }); i = e + 3; continue;
    }
    if (xml.startsWith('<![CDATA[', s)) throw new OoxmlError('XML_CDATA');
    if (xml.startsWith('<?', s)) {
      const e = xml.indexOf('?>', s + 2); if (e < 0) throw new OoxmlError('XML_BROKEN');
      out.push({ start: s, end: e + 2, kind: 'other', name: '' }); i = e + 2; continue;
    }
    if (xml.startsWith('<!', s)) throw new OoxmlError('XML_DOCTYPE');
    let j = s + 1, q = '';
    for (; j < xml.length; j++) {
      const c = xml[j]!;
      if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
    }
    if (j >= xml.length) throw new OoxmlError('XML_BROKEN');
    const raw = xml.slice(s, j + 1);
    const close = raw[1] === '/';
    const empty = !close && raw[raw.length - 2] === '/';
    const m = /^<\/?([^\s/>]+)/.exec(raw);
    if (!m) throw new OoxmlError('XML_BROKEN');
    out.push({ start: s, end: j + 1, kind: close ? 'close' : empty ? 'empty' : 'open', name: m[1]! });
    i = j + 1;
  }
  return out;
}

/** 開き・閉じが対応しているか（出力の検査用） */
export function assertBalanced(xml: string): void {
  const stack: string[] = [];
  for (const t of tokens(xml)) {
    if (t.kind === 'open') stack.push(t.name);
    else if (t.kind === 'close') { if (stack.pop() !== t.name) throw new OoxmlError('XML_BROKEN'); }
  }
  if (stack.length) throw new OoxmlError('XML_BROKEN');
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unesc = (s: string): string =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : NAMED[e]!);
export const escText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = (s: string): string => escText(s).replace(/"/g, '&quot;');

/** XML 1.0 に書けない文字を落とし、改行を LF にそろえる。対になっていないサロゲートも落とす。 */
export function cleanText(s: string): string {
  return s.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

export function attrs(tag: string): Record<string, string> {
  const o: Record<string, string> = {};
  const re = /([^\s=<>\/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) o[m[1]!] = unesc(m[2] !== undefined ? m[2] : m[3]!);
  return o;
}

/** うしろから当てる差しかえ。同じ場所への差しこみは order の小さい順に並ぶ。 */
export interface Op { at: number; del: number; ins: string; order?: number }
export function applyOps(xml: string, ops: Op[]): string {
  const sorted = [...ops].sort((x, y) => y.at - x.at || y.del - x.del || (y.order ?? 0) - (x.order ?? 0));
  let prevAt = Infinity;
  let out = xml;
  for (const o of sorted) {
    if (o.at + o.del > prevAt) throw new OoxmlError('OUTPUT_CHECK_FAILED', { check: 'overlap' });
    out = out.slice(0, o.at) + o.ins + out.slice(o.at + o.del);
    prevAt = o.at;
  }
  return out;
}

const dec = new TextDecoder('utf-8', { fatal: true });
const enc = new TextEncoder();
/** 部品を文字にする。UTF-16 は断る。BOM は呼び出し側で残す。 */
export function partText(data: Uint8Array): { bom: boolean; text: string } {
  if ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff)) throw new OoxmlError('XML_ENCODING');
  const bom = data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf;
  try { return { bom, text: dec.decode(bom ? data.subarray(3) : data) }; }
  catch { throw new OoxmlError('XML_ENCODING'); }
}
export function partBytes(text: string, bom: boolean): Uint8Array {
  const body = enc.encode(text);
  if (!bom) return body;
  const out = new Uint8Array(body.length + 3); out.set([0xef, 0xbb, 0xbf]); out.set(body, 3); return out;
}
