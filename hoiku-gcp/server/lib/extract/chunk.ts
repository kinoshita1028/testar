// ブロックの並び → かたまり（chunk）。表は行ごとに「見出し: 値」。文は見出しごとに 500 字めやす。
import type { Block } from './blocks.ts';

export interface Chunk { ordinal: number; heading: string; locator: string; body: string }
export const CHUNK = { target: 500, max: 800, min: 40, overlap: 80, tableTarget: 600, emptyCell: '（記載なし）' } as const;
export type FileKind = 'pdf' | 'docx' | 'xlsx' | 'txt' | 'md' | 'csv';

export function rowLine(header: string[], cells: string[], keep: boolean[]): string {
  return header.map((h, j) => (keep[j] ? `${h}: ${cells[j] || CHUNK.emptyCell}` : null)).filter(Boolean).join('｜');
}
/** 文を「。！？」と改行の後ろで切る */
export function sentences(text: string): string[] {
  return text.split(/(?<=[。！？!?]|\n)/).map((s) => s).filter((s) => s.trim() !== '');
}
function pageLabel(a: number | undefined, b: number | undefined): string { return a === undefined ? '' : a === b || b === undefined ? `p.${a}` : `p.${a}〜${b}`; }

export function chunkBlocks(blocks: Block[], kind: FileKind): Chunk[] {
  const out: Chunk[] = []; const seen = new Set<string>();
  const path: { level: number; text: string }[] = [];
  const headingText = () => path.map((p) => p.text).join(' › ').slice(0, 200);
  let buf: string[] = []; let bufLen = 0; let p1: number | undefined; let p2: number | undefined; let part = 0; let carry = '';
  const push = (body: string, locator: string, heading = headingText()) => {
    const b = body.trim(); if (!b) return;
    const key = b.replace(/\s+/g, '');
    if (seen.has(key)) return;                                         // 同じ文のくり返し（毎ページの注意書きなど）は 1 回だけ
    seen.add(key);
    out.push({ ordinal: out.length, heading, locator: locator.slice(0, 120), body: b.slice(0, 8000) });
  };
  const proseLocator = () => {
    const pg = pageLabel(p1, p2); if (pg) return pg;
    const h = path[path.length - 1]?.text;
    return h ? `「${h.slice(0, 40)}」${part > 1 ? `（${part}）` : ''}` : `はじめから ${out.length + 1} 番目の部分`;
  };
  const flush = (keepCarry: boolean) => {
    if (bufLen === 0) { if (!keepCarry) carry = ''; return; }
    part++;
    const body = buf.join('\n');
    push(body, proseLocator());
    const last = sentences(body).pop() ?? '';
    carry = keepCarry && last.length <= CHUNK.overlap ? last.trim() : '';
    buf = []; bufLen = 0; p1 = p2 = undefined;
  };
  const add = (text: string, page: number | undefined) => {
    if (bufLen > 0 && bufLen + text.length > CHUNK.target) flush(true);
    if (bufLen === 0 && carry) { buf.push(carry); bufLen += carry.length; carry = ''; }
    buf.push(text); bufLen += text.length;
    if (page !== undefined) { p1 ??= page; p2 = page; }
  };
  for (const b of blocks) {
    if (b.kind === 'heading') {
      flush(false); part = 0;
      while (path.length && path[path.length - 1]!.level >= b.level) path.pop();
      path.push({ level: b.level, text: b.text });
    } else if (b.kind === 'para') {
      if (b.text.length <= CHUNK.max) add(b.text, b.page);
      else { let piece = ''; for (const s of sentences(b.text)) {       // 長い段落は文の切れ目で分ける。1 文が長すぎるときは字数で切る
        for (let i = 0; i < s.length; i += CHUNK.max) { const seg = s.slice(i, i + CHUNK.max);
          if (piece.length + seg.length > CHUNK.target && piece) { add(piece, b.page); flush(true); piece = ''; }
          piece += seg; }
      } if (piece) add(piece, b.page); }
    } else {
      flush(false);
      const keep = b.header.map((_, j) => b.rows.some((r) => r.cells[j]));       // 全部の行で空の列は外す
      const head = [headingText(), b.caption && !headingText().includes(b.caption) ? b.caption : ''].filter(Boolean).join(' › ').slice(0, 200);
      const where = (n1: number, n2: number) => {
        const rows = n1 === n2 ? `${n1}行目` : `${n1}〜${n2}行目`;
        if (kind === 'xlsx') return `シート「${b.sheet}」${rows}`;
        if (kind === 'csv') return rows;
        const pg = pageLabel(b.page, b.page); const h = path[path.length - 1]?.text;
        return `${pg ? pg + ' ' : ''}表${h ? `（${h.slice(0, 30)}）` : ''}の${rows}`;
      };
      let lines: string[] = []; let len = 0; let n1 = 0; let n2 = 0;
      const flushRows = () => { if (lines.length) push(lines.join('\n'), where(n1, n2), head); lines = []; len = 0; };
      for (const r of b.rows) {
        if (!r.cells.some(Boolean)) continue;
        let line = rowLine(b.header, r.cells, keep);
        if (line.length > CHUNK.max) line = line.slice(0, CHUNK.max - 1) + '…';
        if (len > 0 && len + line.length > CHUNK.tableTarget) flushRows();
        if (!lines.length) n1 = r.n;
        lines.push(line); len += line.length + 1; n2 = r.n;
      }
      flushRows();
    }
  }
  flush(false);
  // 短すぎるかたまり（見出しだけの残りなど）は、同じ見出しの前のかたまりにつなぐ。つなげなければそのまま残す
  return out.map((c, i) => ({ ...c, ordinal: i }));
}

/** 埋め込みと語の検索に使う文（題・年度・見出しを前に付ける） */
export function indexText(m: { title: string; fiscalYear: number | null }, c: { heading: string; body: string }): string {
  return `資料: ${m.title}${m.fiscalYear ? `（${m.fiscalYear}年度）` : ''}\n${c.heading ? `場所: ${c.heading}\n` : ''}${c.body}`;
}
