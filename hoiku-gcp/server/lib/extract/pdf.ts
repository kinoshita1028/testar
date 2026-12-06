// PDF から文字を取り出す（pdfjs-dist の legacy ビルド。Node でそのまま動く）
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
const PDFJS_DIR = dirname(require.resolve('pdfjs-dist/package.json'));

export interface PdfPage { page: number; lines: string[]; chars: number; images: number }
export interface PdfText { pages: PdfPage[]; pageCount: number }
export type PdfErrorCode = 'MAT_PDF_PASSWORD' | 'MAT_PDF_BROKEN' | 'MAT_TOO_MANY_PAGES';
export class PdfError extends Error { readonly code: PdfErrorCode; constructor(code: PdfErrorCode) { super(code); this.code = code; } }

export async function extractPdf(bytes: Uint8Array, opts: { cmaps?: boolean; maxPages?: number } = {}): Promise<PdfText> {
  const task = getDocument({
    data: bytes.slice(),                                   // pdf.js は渡した配列を持っていくので写しを渡す
    ...(opts.cmaps === false ? {} : { cMapUrl: join(PDFJS_DIR, 'cmaps') + '/', cMapPacked: true }),
    standardFontDataUrl: join(PDFJS_DIR, 'standard_fonts') + '/',
    wasmUrl: join(PDFJS_DIR, 'wasm') + '/',
    isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0,
    stopAtErrors: false,
  });
  let doc: PDFDocumentProxy;
  try { doc = await task.promise; }
  catch (e) {
    const name = (e as { name?: string }).name;
    throw new PdfError(name === 'PasswordException' ? 'MAT_PDF_PASSWORD' : 'MAT_PDF_BROKEN');
  }
  try {
    if (doc.numPages > (opts.maxPages ?? 500)) throw new PdfError('MAT_TOO_MANY_PAGES');
    const pages: PdfPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
      // 行にまとめる：pdf.js の並び順のまま、y がほぼ同じものを 1 行に。行の中で横に大きくあいたら「 ｜ 」を入れる（表の列）。
      // 行と行のあいだが広ければ段落の切れ目（空の行を 1 つ入れる）。
      type Item = { str: string; x: number; y: number; w: number; h: number; eol: boolean };
      const items: Item[] = [];
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        items.push({ str: it.str, x: it.transform[4] as number, y: it.transform[5] as number, w: it.width as number, h: (it.height as number) || 0, eol: !!it.hasEOL });
      }
      // 位置で並べ直す（Excel から作った PDF は、列ごとにまとめて書かれていて、流れの順では行がばらばらになる）
      const lines: string[] = [];
      const vis = items.filter((it) => it.str.trim() !== '');
      const hs = vis.map((it) => it.h).filter((h) => h > 0).sort((a, b) => a - b);
      const H = hs[Math.floor(hs.length / 2)] ?? 10;                          // ふつうの文字の高さ（中央の値）
      vis.sort((a, b) => b.y - a.y || a.x - b.x);
      const rows: Item[][] = [];
      for (const it of vis) {
        const row = rows[rows.length - 1];
        if (row && Math.abs(row[0]!.y - it.y) <= H * 0.5) row.push(it); else rows.push([it]);
      }
      let prevY: number | null = null;
      for (const row of rows) {
        row.sort((a, b) => a.x - b.x);
        let text = ''; let end = row[0]!.x;
        for (const it of row) {
          if (text && it.x - end > H * 1.5) text += ' ｜ ';
          else if (text && it.x - end > H * 0.3 && /[\x21-\x7e]$/.test(text) && /^[\x21-\x7e]/.test(it.str)) text += ' ';
          text += it.str; end = Math.max(end, it.x + it.w);
        }
        if (prevY !== null && prevY - row[0]!.y > H * 2.2) lines.push('');     // 段落の切れ目
        lines.push(text); prevY = row[0]!.y;
      }
      // 絵の数（スキャンの見分けに使う）
      const ops = await page.getOperatorList();
      let images = 0;
      for (const fn of ops.fnArray) if (fn === 85 /* paintImageXObject */ || fn === 86 || fn === 82 /* inline */) images++;
      const clean = lines.map((l) => l.replace(/\s+/g, ' ').trim());
      pages.push({ page: n, lines: clean, chars: clean.join('').replace(/\s/g, '').length, images });
      page.cleanup();
    }
    return { pages, pageCount: doc.numPages };
  } finally { await task.destroy(); }
}

/** 読めたかどうか。空白でない文字が全体で 20 字未満なら「読めませんでした」。絵のページが半分以上ならスキャンとみなす。 */
export function judgePdf(t: PdfText): { ok: true; warnings: string[]; scanPages: number } | { ok: false; code: 'MAT_NO_TEXT_SCAN' | 'MAT_NO_TEXT' } {
  const total = t.pages.reduce((s, p) => s + p.chars, 0);
  if (total < 20) {
    const imgPages = t.pages.filter((p) => p.images > 0).length;
    return { ok: false, code: imgPages * 2 >= t.pageCount ? 'MAT_NO_TEXT_SCAN' : 'MAT_NO_TEXT' };
  }
  const scanPages = t.pages.filter((p) => p.chars < 10 && p.images > 0).length;      // 文字がほぼ無く、絵だけのページ
  return { ok: true, warnings: scanPages > 0 ? ['MAT_WARN_PARTIAL_SCAN'] : [], scanPages };
}

if (process.argv[1]?.endsWith('pdf.ts')) {
  for (const f of process.argv.slice(2)) {
    const bytes = new Uint8Array(await readFile(f));
    for (const cmaps of [true, false]) {
      try {
        const t0 = performance.now();
        const t = await extractPdf(bytes, { cmaps });
        console.log(`\n== ${f} cmaps=${cmaps} pages=${t.pageCount} ms=${Math.round(performance.now() - t0)} judge=${JSON.stringify(judgePdf(t))}`);
        for (const p of t.pages.slice(0, 2)) console.log(`  p.${p.page} chars=${p.chars} images=${p.images}\n    ` + p.lines.slice(0, 30).join('\n    '));
      } catch (e) { console.log(`\n== ${f} cmaps=${cmaps} ERROR ${(e as Error).message}`); }
    }
  }
}
