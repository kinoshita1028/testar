// 単価表と原価（E01）。運営者が画面で入れた単価（100 万トークンあたりの入力・出力、画像 1 枚、通貨、適用開始日）から、1 回ごとの原価を出す。
// 原価は、記録した時点の単価で確定して ai_usage に残す（あとで単価表を変えても、過去の原価は変わらない）。本文は扱わない。
import type { Db } from './db.ts';

export interface Price { id: number; provider: string; model: string; inPerM: number; outPerM: number; perImage: number; currency: string; effectiveFrom: string }
/** 日本の日付（YYYY-MM-DD）。適用開始日は日本の日付で比べる */
export const jstDate = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

const toPrice = (r: any): Price => ({ id: Number(r.id), provider: r.provider, model: r.model, inPerM: Number(r.in_per_m), outPerM: Number(r.out_per_m), perImage: Number(r.per_image), currency: r.currency,
  effectiveFrom: String(r.effective_from).slice(0, 10) });
const COLS = `id, provider, model, in_per_m, out_per_m, per_image, currency, to_char(effective_from, 'YYYY-MM-DD') as effective_from`;

/** その日に効いている単価（同じ提供元・モデルで、適用開始日が その日以前の いちばん新しいもの）。なければ null */
export async function priceAt(db: Db, provider: string, model: string, at: Date = new Date()): Promise<Price | null> {
  if (!provider || !model) return null;
  const r = await db.one(`select ${COLS} from ai_prices where provider = $1 and model = $2 and effective_from <= $3::date order by effective_from desc, id desc limit 1`, [provider, model, jstDate(at)]);
  return r ? toPrice(r) : null;
}
/** 1 回分の原価（小数 6 けたまで） */
export function costOf(p: Pick<Price, 'inPerM' | 'outPerM' | 'perImage'>, u: { inTokens?: number; outTokens?: number; images?: number }): number {
  const v = ((u.inTokens ?? 0) * p.inPerM + (u.outTokens ?? 0) * p.outPerM) / 1_000_000 + (u.images ?? 0) * p.perImage;
  return Math.round(v * 1e6) / 1e6;
}
export async function listPrices(db: Db): Promise<Price[]> {
  return (await db.q(`select ${COLS} from ai_prices order by provider, model, effective_from desc, id desc`)).map(toPrice);
}

/** 画像生成の今月の残り（運営者が法人ごとに決めた月の上限から）。limit が null＝上限なし。画像を作る前に確かめる。 */
export async function imageQuota(db: Db, me: { orgId: string; orgSettings?: Record<string, any> }, now: Date = new Date()): Promise<{ limit: number | null; used: number; left: number | null }> {
  const raw = me.orgSettings?.ai?.imageMonthlyLimit; const limit = raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw)) ? null : Math.max(0, Math.round(Number(raw)));
  const month = jstDate(now).slice(0, 7);
  const r = await db.one<{ n: number }>(`select coalesce(sum(images), 0)::int as n from ai_usage where org_id = $1 and ok and images > 0 and to_char(at at time zone 'Asia/Tokyo', 'YYYY-MM') = $2`, [me.orgId, month]);
  const used = r?.n ?? 0;
  return { limit, used, left: limit === null ? null : Math.max(0, limit - used) };
}
