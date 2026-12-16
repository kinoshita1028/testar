// 機能キー：だれが どの機能を使えるか。役割ごとの既定があり、本部が役割ごと・アカウントごとに増やしたり減らしたりできる。
// 上の役割は下の役割の機能を含む。本部はいつも全部。判定は hasFeature / requireFeature だけを通す。
import type { Hono } from 'hono';
import type { Me } from './auth.ts';
import { type Deps, type Env, type C, forbidden, bad, notFound, requireRole, audit, uuidOrNull } from './http.ts';

export type FeatureMin = 'staff' | 'leader' | 'hq';
export interface FeatureDef { key: string; label: string; min: FeatureMin; group: string; fixed?: boolean }
/** 機能の一覧。足すときは、ここに 1 行（fixed＝本部だけで、ほかの役割には配れない） */
export const FEATURES: FeatureDef[] = [
  { key: 'consult', label: 'AIに相談', min: 'staff', group: 'みんな' },
  { key: 'docs', label: '共有書類・書類をつくる', min: 'staff', group: 'みんな' },
  { key: 'play', label: 'あそびば', min: 'staff', group: 'みんな' },
  { key: 'shift_view', label: 'シフトを見る', min: 'staff', group: 'みんな' },
  { key: 'attach', label: '相談に写真・ファイルを付ける', min: 'staff', group: 'みんな' },
  { key: 'image', label: '画像をつくる', min: 'staff', group: 'みんな' },
  { key: 'ai_search', label: 'AI検索（資料から確認）', min: 'leader', group: '園長・主任' },
  { key: 'docs_leader', label: '園長・主任向けの書類', min: 'leader', group: '園長・主任' },
  { key: 'shift_edit', label: 'シフトをつくる・直す', min: 'leader', group: '園長・主任' },
  { key: 'payroll', label: '給与計算の支え', min: 'leader', group: '園長・主任' },
  { key: 'nursery_ops', label: '園の運営（行事・タスク）', min: 'leader', group: '園長・主任' },
  { key: 'materials', label: '資料の登録', min: 'leader', group: '園長・主任' },
  { key: 'templates', label: '書式・ひな形の登録', min: 'leader', group: '園長・主任' },
  { key: 'people', label: 'クラスと職員', min: 'leader', group: '園長・主任' },
  { key: 'connect', label: 'ドライブ連携', min: 'leader', group: '園長・主任' },
  { key: 'contracts', label: '雇用契約の管理', min: 'hq', group: '本部', fixed:true },
  { key: 'inspection', label: '監査対応（園長・本部）', min: 'leader', group: '園長・主任' },
  { key: 'allowance', label: '処遇改善の試算（園長・本部）', min: 'leader', group: '園長・主任' },
  { key: 'labor', label: '労務・職員・契約', min: 'hq', group: '本部' },
  { key: 'org_status', label: '各園の状況', min: 'hq', group: '本部' },
  { key: 'docs_hq', label: '本部向けの書類', min: 'hq', group: '本部' },
  { key: 'notices_edit', label: 'お知らせ・必須タスクを出す', min: 'hq', group: '本部' },
  { key: 'links_edit', label: '外部リンクを足す', min: 'hq', group: '本部' },
  { key: 'usage', label: '利用のようす', min: 'hq', group: '本部' },
  { key: 'setup', label: 'はじめの設定', min: 'hq', group: '本部' },
  { key: 'features', label: '機能の増減（権限の設定）', min: 'hq', group: '本部', fixed: true },
  { key: 'audit', label: '相談履歴を読む（別に権限が要る）', min: 'hq', group: '本部', fixed: true },
];
const ROLES = ['staff', 'chief', 'director', 'hq'] as const;
const RANK: Record<string, number> = { staff: 0, chief: 1, director: 1, hq: 2 };
const MIN_RANK: Record<FeatureMin, number> = { staff: 0, leader: 1, hq: 2 };
const defOf = (key: string) => FEATURES.find((f) => f.key === key);

export interface Override { add?: string[]; remove?: string[] }
/** 役割の既定（上の役割は下の機能を含む） */
export const defaultFeatures = (role: string): string[] => FEATURES.filter((f) => MIN_RANK[f.min] <= (RANK[role] ?? 0)
  && (role === 'director' || role === 'hq' || !['inspection', 'allowance'].includes(f.key))).map((f) => f.key);
const apply = (set: Set<string>, o: Override | null | undefined) => {
  for (const k of Array.isArray(o?.add) ? o!.add! : []) { const d = defOf(k); if (d && !d.fixed) set.add(k); }
  for (const k of Array.isArray(o?.remove) ? o!.remove! : []) set.delete(k);
};
/** 使える機能キー：既定 → 法人の役割ごとの上書き → アカウントごとの上書き。本部はいつも全部（締め出しを防ぐ）。 */
export function featuresOf(u: { role: string; orgSettings?: Record<string, any>; featureOverride?: Override | null }): string[] {
  if (u.role === 'hq') return FEATURES.map((f) => f.key);
  const set = new Set(defaultFeatures(u.role));
  apply(set, u.orgSettings?.features?.[u.role]);
  apply(set, u.featureOverride);
  if (u.role !== 'director') { set.delete('inspection'); set.delete('allowance'); }
  return FEATURES.map((f) => f.key).filter((k) => set.has(k));
}
export const hasFeature = (me: Pick<Me, 'role'> & Partial<Me>, key: string): boolean => (Array.isArray(me.features) ? me.features : featuresOf(me)).includes(key);
/** 使えなければ 403。使えるときは me を返す（1 行で書けるように） */
export function requireFeature(c: C, key: string): Me {
  const me = c.get('me'); if (!hasFeature(me, key)) throw forbidden();
  return me;
}

/** 既存の API を機能キーで守る（入口で 1 回）。新しい API は、それぞれで requireFeature を呼ぶ。 */
// 「a|b」は、どちらかを持っていればよい（ひな形は、書類を作る人と、ひな形を登録する人が読む）
const PATH_FEATURE: [RegExp, string][] = [[/^\/api\/conversations(\/|$)/, 'consult'], [/^\/api\/documents(\/|$)/, 'docs'], [/^\/api\/templates(\/|$)/, 'docs|templates'], [/^\/api\/play(\/|$)/, 'play']];
export const featureForPath = (path: string): string | null => PATH_FEATURE.find(([re]) => re.test(path))?.[1] ?? null;

const cleanOverride = (v: any): Override => {
  const pick = (a: unknown, grantable: boolean) => [...new Set((Array.isArray(a) ? a : []).filter((k): k is string => typeof k === 'string' && !!defOf(k) && (!grantable || !defOf(k)!.fixed)))];
  const add = pick(v?.add, true); const remove = pick(v?.remove, false).filter((k) => !add.includes(k));
  return { add, remove };
};
const isEmpty = (o: Override) => !o.add?.length && !o.remove?.length;

export function featureRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  const view = async (me: Me) => {
    const o = await db.one<{ settings: any }>('select settings from orgs where id = $1', [me.orgId]);
    const roleOv: Record<string, Override> = o?.settings?.features ?? {};
    const users = await db.q<{ id: string; name: string; role: string; nursery: string; is_shared: boolean; features: Override }>(`select u.id, u.name, u.role, coalesce(n.name,'') as nursery, u.is_shared, u.features
      from users u left join nurseries n on n.id = u.nursery_id where u.org_id = $1 and u.status = 'active' and u.role <> 'hq' order by n.sort nulls first, array_position(array['director','chief','staff'], u.role), u.name`, [me.orgId]);
    return {
      features: FEATURES,
      defaults: Object.fromEntries(ROLES.map((r) => [r, defaultFeatures(r)])),
      roles: Object.fromEntries(ROLES.map((r) => [r, featuresOf({ role: r, orgSettings: { features: roleOv } })])),
      overrides: { roles: Object.fromEntries(ROLES.filter((r) => r !== 'hq').map((r) => [r, cleanOverride(roleOv[r])])) },
      users: users.map((u) => ({ id: u.id, name: u.name, role: u.role, nursery: u.nursery, isShared: u.is_shared, override: cleanOverride(u.features), features: featuresOf({ role: u.role, orgSettings: { features: roleOv }, featureOverride: u.features }) })),
    };
  };
  app.get('/api/features', async (c) => { const me = c.get('me'); requireRole(me, 'hq'); return c.json(await view(me)); });
  /** 本部が、役割ごと（roles）か、アカウントごと（user）に、機能を増やす・減らす */
  app.put('/api/features', async (c) => {
    const me = c.get('me'); requireRole(me, 'hq'); const b = await c.req.json().catch(() => ({}));
    if (b.roles && typeof b.roles === 'object') {
      const cur = (await db.one<{ settings: any }>('select settings from orgs where id = $1', [me.orgId]))?.settings ?? {};
      const next: Record<string, Override> = { ...(cur.features ?? {}) };
      for (const r of Object.keys(b.roles)) {
        if (r === 'hq' || !(ROLES as readonly string[]).includes(r)) throw bad('本部の機能は減らせません。園長・主任・職員の役割を選んでください。');
        const o = cleanOverride(b.roles[r]); if (isEmpty(o)) delete next[r]; else next[r] = o;
      }
      await db.q(`update orgs set settings = jsonb_set(settings, '{features}', $2::jsonb) where id = $1`, [me.orgId, JSON.stringify(next)]);
      await audit(db, me, 'features_role_update', '', { roles: Object.keys(b.roles) });
    }
    if (b.user && typeof b.user === 'object') {
      const t = await db.one<{ id: string; role: string }>('select id, role from users where org_id = $1 and id = $2', [me.orgId, uuidOrNull(b.user.id)]);
      if (!t) throw notFound();
      if (t.role === 'hq') throw bad('本部の人の機能は減らせません。');
      const o = cleanOverride(b.user);
      await db.q('update users set features = $3::jsonb where org_id = $1 and id = $2', [me.orgId, t.id, JSON.stringify(isEmpty(o) ? {} : o)]);
      await audit(db, me, 'features_user_update', t.id, { add: o.add, remove: o.remove });
    }
    return c.json(await view(me));
  });
}
