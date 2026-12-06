// AI の利用記録の口。だれが（法人・園・アカウント）、どの機能で、どのモデルを、どれだけ使ったかを ai_usage に残す。
// 本文（質問・答え・ファイル名）は記録しない。原価は、運営者の画面が単価表から計算する（ここでは数だけ）。
import type { Db } from './db.ts';
import type { Ai, AiOpts } from './ai.ts';
import { priceAt, costOf } from './pricing.ts';

export interface AiRecord {
  orgId: string; nurseryId?: string | null; userId?: string | null;
  /** 機能キーか、その下の名前（例：consult、docs_draft、image） */
  feature: string;
  provider?: string; model?: string; tier?: 'standard' | 'premium';
  inTokens?: number; outTokens?: number; images?: number; ms?: number;
  ok?: boolean;
  /** 失敗の種類の名前だけ（例：AI_BUSY）。文章や本文は入れない */
  error?: string;
  /** トークン数が概算（提供元が数を返さなかった） */
  estimated?: boolean;
}
const int = (v: unknown) => Math.max(0, Math.min(2_000_000_000, Math.round(Number(v) || 0)));
const word = (v: unknown, max = 60) => String(v ?? '').replace(/[^A-Za-z0-9_.:\-\/]/g, '').slice(0, max);

/** 1 回の AI の利用を記録する。記録の失敗で、利用者の操作を止めない（投げない）。 */
export async function recordAi(db: Db, r: AiRecord): Promise<void> {
  try {
    const feature = word(r.feature, 40) || 'other';
    const provider = word(r.provider, 30), model = word(r.model, 80);
    // 原価は、いまの単価表（運営者が入れる）で確定して残す。単価がまだ無ければ null（運営者の画面で「単価なし」と分かる）
    const price = await priceAt(db, provider, model).catch(() => null);
    const cost = price ? costOf(price, { inTokens: int(r.inTokens), outTokens: int(r.outTokens), images: int(r.images) }) : null;
    await db.q(`insert into ai_usage (org_id, nursery_id, user_id, kind, feature, provider, model, tier, tokens_in, tokens_out, images, ms, ok, error, estimated, cost, currency, price_id)
      values ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [r.orgId, r.nurseryId ?? null, r.userId ?? null, feature, provider, model, r.tier === 'premium' ? 'premium' : 'standard',
        int(r.inTokens), int(r.outTokens), int(r.images), int(r.ms), r.ok !== false, word(r.error, 40), !!r.estimated, cost, price?.currency ?? '', price?.id ?? null]);
  } catch (e) { console.error('[usage] 記録できませんでした', (e as Error)?.name); }
}

/** 運営者設定（app_settings の ai 行）のモデルを、1 分に 1 回まで読み直す */
const synced = new WeakMap<Ai, number>();
export async function syncAiSettings(db: Db, ai: Ai, now = Date.now(), force = false): Promise<void> {
  if (!ai.setModels || (!force && now - (synced.get(ai) ?? 0) < 60_000)) return;
  synced.set(ai, now);
  try { const r = await db.one<{ value: any }>(`select value from app_settings where key = 'ai'`); ai.setModels(r?.value && typeof r.value === 'object' ? r.value : {}); }
  catch { /* 読めないときは、いまの設定のまま */ }
}

type Who = { orgId: string; id?: string | null; nurseryId?: string | null; tier?: string; orgSettings?: Record<string, any> };
/** 上位モデルを使える人か：本部が指定したアカウント（tier='premium'）で、運営者が その法人に上位モデルを止めていないとき */
export const canPremium = (me: Who): boolean => me.tier === 'premium' && me.orgSettings?.ai?.premiumAllowed !== false;
/**
 * 利用を自動で記録する AI を返す。使い方： const ai = meteredAi(deps, me, 'consult'); await ai.chatStream(…)
 * 上位モデルは、me.tier が 'premium' の人だけ（本部が指定したアカウント）。失敗した呼び出しも記録する。
 */
export function meteredAi(deps: { db: Db; ai: Ai }, me: Who, feature: string, want?: unknown): Ai {
  // want＝画面で選んだモデル（'standard' なら標準に下げる）。上げることはできない（権限はここで確かめる）
  const { db, ai } = deps; const tier: 'standard' | 'premium' = canPremium(me) && want !== 'standard' ? 'premium' : 'standard';
  const orgChat = typeof me.orgSettings?.ai?.chat === 'string' ? me.orgSettings.ai.chat.trim() : '';   // 運営者が法人ごとに決めた標準モデル（空なら全体の設定）
  const models = orgChat ? { chat: orgChat } : undefined;
  const base = { orgId: me.orgId, nurseryId: me.nurseryId ?? null, userId: me.id ?? null, tier };
  const run = async <T extends { usage: { in: number; out: number; estimated?: boolean }; provider: string; model: string }>(name: string, fn: (opts: AiOpts) => Promise<T>): Promise<T> => {
    await syncAiSettings(db, ai); const t0 = Date.now();
    try {
      const r = await fn({ tier, models });
      await recordAi(db, { ...base, feature: name, provider: r.provider, model: r.model, inTokens: r.usage.in, outTokens: r.usage.out, ms: Date.now() - t0, ok: true, estimated: !!r.usage.estimated });
      return r;
    } catch (e) {
      const x = e as { code?: string; provider?: string; model?: string; name?: string };
      await recordAi(db, { ...base, feature: name, provider: x?.provider, model: x?.model, ms: Date.now() - t0, ok: false, error: typeof x?.code === 'string' ? x.code : x?.name === 'AbortError' ? 'ABORTED' : 'ERROR' });
      throw e;
    }
  };
  return {
    name: ai.name, real: ai.real, sample: ai.sample,
    chatStream: (messages, onDelta, signal, opts) => run(feature, (o) => ai.chatStream(messages, onDelta, signal, { ...opts, ...o })),
    json: (messages, opts) => run(feature, (o) => ai.json(messages, { ...opts, ...o })),
    async embed(texts) {
      const t0 = Date.now(); const out = await ai.embed(texts);
      if (out) await recordAi(db, { ...base, feature: feature + '_embed', provider: ai.name, model: 'embed', inTokens: Math.ceil(texts.join('').length / 1.5), ms: Date.now() - t0, ok: true });
      return out;
    },
  };
}
