// 資料：文字を取り出す → かたまりに分ける → 検索する（日本語の二文字の組＋あれば埋め込み）。
import type { Db } from './db.ts';
import type { Ai } from './ai.ts';
import type { Me } from './auth.ts';
import { extractXlsx } from './lib/extract/xlsx.ts';
import { extractDocx } from './lib/extract/docx.ts';
import { extractTxt, extractMd, extractCsv } from './lib/extract/textfiles.ts';
import { chunkBlocks, indexText, type FileKind } from './lib/extract/chunk.ts';
import { indexTokens, queryTokens } from './lib/extract/tokens.ts';
import type { Block } from './lib/extract/blocks.ts';
import { storageInfo } from './storage.ts';

export const KINDS = ['方針', '年間計画', 'マニュアル', '担当表', '過去の資料', 'その他'];
export const extOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
export class MaterialError extends Error {}

export async function extractBlocks(bytes: Uint8Array, filename: string): Promise<{ blocks: Block[]; kind: FileKind }> {
  const ext = extOf(filename);
  if (ext === 'xlsx') return { blocks: extractXlsx(bytes).blocks, kind: 'xlsx' };
  if (ext === 'docx') return { blocks: extractDocx(bytes).blocks, kind: 'docx' };
  if (ext === 'txt') return { blocks: extractTxt(bytes).blocks, kind: 'txt' };
  if (ext === 'md') return { blocks: extractMd(bytes).blocks, kind: 'md' };
  if (ext === 'csv') return { blocks: extractCsv(bytes).blocks, kind: 'csv' };
  if (ext === 'pdf') {
    const { extractPdf, judgePdf } = await import('./lib/extract/pdf.ts');
    const t = await extractPdf(new Uint8Array(bytes));
    const j = judgePdf(t);
    if (!j.ok) throw new MaterialError('この PDF からは文字を読み取れませんでした（紙をスキャンしただけの PDF かもしれません）。Word や Excel の元のファイル、または文字を選べる PDF で登録してください。');
    const blocks: Block[] = [];
    for (const p of t.pages) if (p.lines.length) blocks.push({ kind: 'para', text: p.lines.join('\n'), page: p.page });
    return { blocks, kind: 'pdf' };
  }
  throw new MaterialError('このファイルの種類は読み取れません。Excel（.xlsx）・Word（.docx）・PDF・テキスト（.txt / .csv）で登録してください。');
}

const f32 = (v: number[]) => Buffer.from(new Float32Array(v).buffer);
const unf32 = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export interface NewMaterial { title: string; kind: string; fiscalYear: number | null; nurseryId: string | null; audience: 'all' | 'leaders' | 'hq'; filename: string; bytes: Uint8Array }
/** 保存先がつながっている法人では、資料の本文を DB に入れない（A01。原本は保存先。server/knowledge.ts が受け持つ） */
async function onlyTrial(db: Db, orgId: string): Promise<void> {
  if (!(await storageInfo(db, orgId)).trial) throw new MaterialError('保存先がつながっているので、資料は ドライブ／OneDrive の「資料」フォルダに置いてください（ほいくAI の中には取り込みません）。');
}
/** 資料を保存して、読めるところまで取り込む。読めなかったときも「読めませんでした」として残す。 */
export async function addMaterial(db: Db, ai: Ai, me: Me, m: NewMaterial): Promise<{ id: string; status: string; note: string; chunkCount: number }> {
  await onlyTrial(db, me.orgId);
  let chunks: { ordinal: number; heading: string; locator: string; body: string }[] = []; let note = ''; let status = 'ready';
  try {
    const { blocks, kind } = await extractBlocks(m.bytes, m.filename);
    chunks = chunkBlocks(blocks, kind);
    if (!chunks.length) { status = 'failed'; note = 'このファイルからは文字を読み取れませんでした。中身を確かめて、もう一度登録してください。'; }
  } catch (e) {
    status = 'failed'; note = e instanceof MaterialError ? e.message : 'このファイルは読み取れませんでした。ファイルがこわれていないか確かめてください。';
  }
  let embs: number[][] | null = null;
  if (chunks.length) { try { embs = await ai.embed(chunks.map((c) => indexText({ title: m.title, fiscalYear: m.fiscalYear }, c))); } catch { embs = null; } }
  return db.tx(async (t) => {
    const row = await t.one<{ id: string }>(`insert into materials (org_id, nursery_id, audience, title, kind, fiscal_year, filename, bytes, status, note, chunk_count, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`, [me.orgId, m.nurseryId, m.audience, m.title, m.kind, m.fiscalYear, m.filename, Buffer.from(m.bytes), status, note, chunks.length, me.id]);
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      await t.q('insert into chunks (org_id, material_id, ordinal, heading, locator, body, tokens, emb) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [me.orgId, row!.id, c.ordinal, c.heading, c.locator, c.body, indexTokens(indexText({ title: m.title, fiscalYear: m.fiscalYear }, c)).join(' '), embs?.[i] ? f32(embs[i]!) : null]);
    }
    return { id: row!.id, status, note, chunkCount: chunks.length };
  });
}

/** 読める種類（拡張子）。登録・取り込み・差し替えで同じものを使う。 */
export const SUPPORTED_EXT = ['xlsx', 'docx', 'pdf', 'txt', 'md', 'csv'];
/** ファイル名から、資料の種類の見当をつける */
export const guessKind = (name: string) => (/年間|行事|計画/.test(name) ? '年間計画' : /マニュアル|手順|対応/.test(name) ? 'マニュアル' : /方針|理念|目標/.test(name) ? '方針' : /担当|当番|分担/.test(name) ? '担当表' : 'その他');

/**
 * 資料の中身を新しいファイルに入れかえる。資料の id は変えない（前の相談の出典が、同じ資料を指し続けるため）。
 * 新しいファイルが読めなかったときは、前の中身を残して replaced: false を返す。
 */
export async function replaceMaterial(db: Db, ai: Ai, orgId: string, id: string, f: { filename: string; bytes: Uint8Array }): Promise<{ id: string; status: string; note: string; chunkCount: number; replaced: boolean }> {
  await onlyTrial(db, orgId);
  const cur = await db.one<{ title: string; fiscal_year: number | null; status: string; note: string; chunk_count: number }>('select title, fiscal_year, status, note, chunk_count from materials where org_id = $1 and id = $2', [orgId, id]);
  if (!cur) throw new MaterialError('資料が見つかりませんでした。');
  let chunks: { ordinal: number; heading: string; locator: string; body: string }[] = []; let note = '';
  try {
    const { blocks, kind } = await extractBlocks(f.bytes, f.filename);
    chunks = chunkBlocks(blocks, kind);
    if (!chunks.length) note = 'このファイルからは文字を読み取れませんでした。中身を確かめて、もう一度ためしてください。';
  } catch (e) {
    note = e instanceof MaterialError ? e.message : 'このファイルは読み取れませんでした。ファイルがこわれていないか確かめてください。';
  }
  if (!chunks.length) return { id, status: cur.status, note, chunkCount: cur.chunk_count, replaced: false };
  const meta = { title: cur.title, fiscalYear: cur.fiscal_year };
  let embs: number[][] | null = null;
  try { embs = await ai.embed(chunks.map((c) => indexText(meta, c))); } catch { embs = null; }
  return db.tx(async (t) => {
    const row = await t.one(`update materials set filename = $3, bytes = $4, status = 'ready', note = '', chunk_count = $5, updated_at = now() where org_id = $1 and id = $2 returning id`, [orgId, id, f.filename, Buffer.from(f.bytes), chunks.length]);
    if (!row) throw new MaterialError('資料が見つかりませんでした。');
    await t.q('delete from chunks where org_id = $1 and material_id = $2', [orgId, id]);
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      await t.q('insert into chunks (org_id, material_id, ordinal, heading, locator, body, tokens, emb) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [orgId, id, c.ordinal, c.heading, c.locator, c.body, indexTokens(indexText(meta, c)).join(' '), embs?.[i] ? f32(embs[i]!) : null]);
    }
    return { id, status: 'ready', note: '', chunkCount: chunks.length, replaced: true };
  });
}

/** この人が見てよい資料の条件（SQL の where の一部）。$1 = org_id、$2 = 自分の園（本部は null）。 */
export function visibleWhere(me: Me, alias = 'm'): string {
  const scope = me.role === 'hq' ? '($2::uuid is null or true)' : `(${alias}.nursery_id is null or ${alias}.nursery_id = $2)`;
  const aud = me.role === 'hq' ? 'true' : me.role === 'staff' ? `${alias}.audience = 'all'` : `${alias}.audience in ('all','leaders')`;
  return `${alias}.org_id = $1 and ${scope} and ${aud}`;
}

export interface Hit { chunkId: string; materialId: string; title: string; locator: string; heading: string; body: string; fiscalYear: number | null; score: number; /** 保存先から その場で読んだもの（本文を DB に残さない） */ remote?: boolean }
/** 質問に関係するかたまりを、見てよい資料の中からさがす。 */
export async function search(db: Db, ai: Ai, me: Me, query: string, opts: { fiscalYear: number; topK?: number } ): Promise<Hit[]> {
  const rows = await db.q(`select c.id, c.material_id, c.heading, c.locator, c.body, c.tokens, c.emb, m.title, m.fiscal_year
    from chunks c join materials m on m.id = c.material_id where ${visibleWhere(me)} and m.status = 'ready'`, [me.orgId, me.nurseryId]);
  if (!rows.length) return [];
  const qt = queryTokens(query); if (!qt.length) return [];
  const df = new Map<string, number>(); const sets = rows.map((r) => new Set<string>(String(r.tokens).split(' ')));
  for (const t of qt) df.set(t, sets.reduce((n, s) => n + (s.has(t) ? 1 : 0), 0));
  const idf = (t: string) => Math.log(1 + rows.length / (1 + (df.get(t) ?? 0)));
  const total = qt.reduce((s, t) => s + idf(t), 0) || 1;
  const kw = rows.map((r, i) => { let s = 0, hits = 0; for (const t of qt) if (sets[i]!.has(t)) { s += idf(t); hits++; } return { i, s: s / total, hits }; })
    .filter((x) => x.hits >= 2 || x.hits === qt.length).sort((a, b) => b.s - a.s).slice(0, 30);
  let vec: { i: number; s: number }[] = [];
  if (rows.some((r) => r.emb)) {
    try {
      const qv = (await ai.embed([query]))?.[0];
      if (qv) {
        const qn = Math.hypot(...qv);
        vec = rows.map((r, i) => { if (!r.emb) return { i, s: -1 }; const v = unf32(r.emb); let d = 0, n = 0; for (let k = 0; k < v.length; k++) { d += v[k]! * qv[k]!; n += v[k]! * v[k]!; } return { i, s: d / (Math.sqrt(n) * qn || 1) }; })
          .filter((x) => x.s > 0.25).sort((a, b) => b.s - a.s).slice(0, 30);
      }
    } catch { vec = []; }
  }
  const score = new Map<number, number>();
  kw.forEach((x, rank) => score.set(x.i, (score.get(x.i) ?? 0) + 1 / (60 + rank) + x.s * 0.01));
  vec.forEach((x, rank) => score.set(x.i, (score.get(x.i) ?? 0) + 1 / (60 + rank)));
  const out: Hit[] = []; const per = new Map<string, number>();
  const ranked = [...score.entries()].map(([i, s]) => ({ i, s: s * (rows[i]!.fiscal_year == null || rows[i]!.fiscal_year === opts.fiscalYear ? 1 : 0.6) })).sort((a, b) => b.s - a.s);
  for (const { i, s } of ranked) {
    const r = rows[i]!; const n = per.get(r.material_id) ?? 0; if (n >= 4) continue; per.set(r.material_id, n + 1);
    out.push({ chunkId: r.id, materialId: r.material_id, title: r.title, locator: r.locator, heading: r.heading, body: r.body, fiscalYear: r.fiscal_year, score: s });
    if (out.length >= (opts.topK ?? 6)) break;
  }
  return out;
}
export const fiscalYearOf = (date: string) => { const y = Number(date.slice(0, 4)); return Number(date.slice(5, 7)) >= 4 ? y : y - 1; };
export const todayJst = (now = new Date()) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
