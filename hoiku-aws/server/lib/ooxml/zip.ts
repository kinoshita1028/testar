// OOXML の入れ物（ZIP）。順番を保って読み、変えた部品だけ入れかえて書く。
import { unzipSync, zipSync } from 'fflate';
import { OoxmlError, partText, partBytes } from './xml.ts';

export interface Entry { name: string; data: Uint8Array }
export interface Pkg { entries: Entry[]; kind: 'xlsx' | 'docx' }

export const LIMITS = { maxFileBytes: 10 * 1024 * 1024, maxEntries: 2000, maxEntryBytes: 50 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024 };

export function readPackage(buf: Uint8Array): Pkg {
  if (buf.length > LIMITS.maxFileBytes) throw new OoxmlError('ZIP_TOO_LARGE');
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) throw new OoxmlError('NOT_OOXML');   // 古い形式・パスワードつき
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) throw new OoxmlError('NOT_OOXML');
  let count = 0, total = 0;
  const seen = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(buf, {
      filter(f) {
        if (f.name.endsWith('/')) return false;                                    // フォルダの項目は部品ではない
        if (++count > LIMITS.maxEntries) throw new OoxmlError('ZIP_TOO_LARGE');
        if (f.originalSize > LIMITS.maxEntryBytes) throw new OoxmlError('ZIP_TOO_LARGE');
        total += f.originalSize;
        if (total > LIMITS.maxTotalBytes) throw new OoxmlError('ZIP_TOO_LARGE');
        if (f.name.includes('..') || f.name.includes('\\') || f.name.startsWith('/')) throw new OoxmlError('NOT_OOXML');
        const low = f.name.toLowerCase();
        if (seen.has(low)) throw new OoxmlError('NOT_OOXML');
        seen.add(low);
        return true;
      },
    });
  } catch (e) {
    if (e instanceof OoxmlError) throw e;
    throw new OoxmlError('NOT_OOXML');                                             // 暗号つき・こわれた ZIP
  }
  const entries = Object.keys(files).map((name) => ({ name, data: files[name]! }));   // fflate は中央ディレクトリの順で返す
  const ct = entries.find((e) => e.name === '[Content_Types].xml');
  if (!ct) throw new OoxmlError('NOT_OOXML');
  const types = partText(ct.data).text;
  if (/macroEnabled/i.test(types) || entries.some((e) => /vbaProject\.bin$/i.test(e.name))) throw new OoxmlError('MACRO_FILE');
  const kind = /spreadsheetml\.sheet\.main\+xml/.test(types) ? 'xlsx'
    : /wordprocessingml\.document\.main\+xml/.test(types) ? 'docx' : null;
  if (!kind) throw new OoxmlError('NOT_OOXML');                                    // テンプレート形式（.xltx/.dotx）もここで断る
  return { entries, kind };
}

/** 変えた部品（名前 → 新しい文字）だけ入れかえて、同じ名前・同じ順で書く。 */
export function writePackage(pkg: Pkg, changed: Map<string, string>, mtime: Date): Uint8Array {
  const o: Record<string, [Uint8Array, { level: 6; mtime: Date }]> = {};
  for (const e of pkg.entries) {
    const neu = changed.get(e.name);
    const data = neu === undefined ? e.data : partBytes(neu, partText(e.data).bom);
    o[e.name] = [data, { level: 6, mtime }];
  }
  return zipSync(o);
}

export function getText(pkg: Pkg, name: string): string {
  const e = pkg.entries.find((x) => x.name === name);
  if (!e) throw new OoxmlError('NOT_OOXML', { part: name });
  return partText(e.data).text;
}
export const hasPart = (pkg: Pkg, name: string): boolean => pkg.entries.some((x) => x.name === name);
