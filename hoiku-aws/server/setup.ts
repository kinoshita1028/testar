// はじめの設定（F10）：本部が、導入のときに することを 7 つの段で順番に進める。
// 各段の中身は、もとからある画面と API を使う。ここが持つのは「済み／あとで／まだ」の覚え書きと、動作確認（試し書き・試しの質問）だけ。
// 覚え書きは orgs.settings.setup に置く（本文は入れない）。途中でやめても、続きから進められる。
import type { Hono } from 'hono';
import type { Me } from './auth.ts';
import type { Db } from './db.ts';
import { type Deps, type Env, bad, audit } from './http.ts';
import { requireFeature, featuresOf, FEATURES } from './features.ts';
import { storeFor, storageInfo, legacyLeft } from './storage.ts';
import { aiFoldersOfOrg } from './storage_drive.ts';
import { meteredAi } from './usage.ts';

export const SETUP_STEPS = [
  { key: 'storage', title: '保存先をつなぐ' },
  { key: 'people', title: '園とアカウントを登録する' },
  { key: 'features', title: '役割ごとの機能を決める' },
  { key: 'docs', title: '書類のひな形を用意する' },
  { key: 'aifolders', title: 'AI が見てよいフォルダを決める' },
  { key: 'design', title: 'デザインを選ぶ' },
  { key: 'check', title: '動作確認をする' },
] as const;
type StepKey = (typeof SETUP_STEPS)[number]['key'];
type Mark = 'done' | 'later' | 'todo';
interface Check { ok: boolean; at: string; trial?: boolean; sample?: boolean; code?: string }
interface SetupState { seenAt?: string; finishedAt?: string | null; dismissed?: boolean; marks?: Partial<Record<StepKey, Mark>>; checks?: { storage?: Check; ai?: Check } }

const isStep = (k: unknown): k is StepKey => SETUP_STEPS.some((s) => s.key === k);
const stateOf = (settings: Record<string, any> | null | undefined): SetupState => {
  const s = settings?.setup; return s && typeof s === 'object' && !Array.isArray(s) ? (s as SetupState) : {};
};
/** /api/me に入れる小さな知らせ。auto＝代表管理者が まだ一度も開いていない（自動で案内する）、open＝本部の人に「続き」を出す */
export function setupBrief(me: Pick<Me, 'role' | 'isOwner' | 'orgSettings'>): { auto: boolean; open: boolean } {
  if (me.role !== 'hq') return { auto: false, open: false };
  const s = stateOf(me.orgSettings);
  return { auto: !!me.isOwner && !s.seenAt, open: !s.finishedAt && !s.dismissed };
}

const save = (db: Db, orgId: string, s: SetupState) => db.q(`update orgs set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{setup}', $2::jsonb) where id = $1`, [orgId, JSON.stringify(s)]);

export function setupRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps;
  const settingsOf = async (orgId: string) => (await db.one<{ settings: Record<string, any> }>('select settings from orgs where id = $1', [orgId]))?.settings ?? {};

  /** いまのようす（数だけ。名前や本文は出さない）と、各段の 済み／あとで／まだ */
  const view = async (me: Me) => {
    const settings = await settingsOf(me.orgId); const st = stateOf(settings); const info = await storageInfo(db, me.orgId);
    const ns = await db.q<{ id: string; name: string; chief: number; staff: number; director: number }>(`select n.id, n.name,
        (select count(*)::int from users u where u.org_id = n.org_id and u.nursery_id = n.id and u.status = 'active' and u.deleted_at is null and u.is_shared and u.role = 'chief') as chief,
        (select count(*)::int from users u where u.org_id = n.org_id and u.nursery_id = n.id and u.status = 'active' and u.deleted_at is null and u.is_shared and u.role = 'staff') as staff,
        (select count(*)::int from users u where u.org_id = n.org_id and u.nursery_id = n.id and u.status = 'active' and u.deleted_at is null and u.role = 'director') as director
      from nurseries n where n.org_id = $1 order by n.sort, n.name`, [me.orgId]);
    const c = (await db.one<{ hq: number; buttons: number; templates: number; materials: number }>(`select
        (select count(*)::int from users where org_id = $1 and role = 'hq' and status = 'active' and deleted_at is null) as hq,
        (select count(*)::int from doc_buttons where org_id = $1) as buttons,
        (select count(*)::int from templates where org_id = $1) as templates,
        (select count(*)::int from materials where org_id = $1) as materials`, [me.orgId]))!;
    const roleOv = settings.features ?? {}; const changedRoles = Object.keys(roleOv).filter((r) => roleOv[r]?.add?.length || roleOv[r]?.remove?.length).length;
    const accounts = await db.q<{ role: string; is_shared: boolean; n: number }>(`select role, is_shared, count(*)::int as n from users where org_id = $1 and status = 'active' and deleted_at is null group by role, is_shared`, [me.orgId]);
    const count = (role: string, shared: boolean) => accounts.filter((a) => a.role === role && a.is_shared === shared).reduce((s, a) => s + a.n, 0);
    const label = (keys: string[]) => FEATURES.filter((f) => keys.includes(f.key) && !f.fixed).map((f) => f.label);
    const roleRow = (role: string, name: string, shared: boolean) => ({ role, name, shared, accounts: count(role, shared), features: role === 'hq' ? ['すべての機能'] : label(featuresOf({ role, orgSettings: settings })) });
    const checks = st.checks ?? {};
    const left = info.trial ? 0 : await legacyLeft(db, me.orgId);
    const facts: Record<StepKey, Record<string, unknown>> = {
      storage: { trial: info.trial, kind: info.kind, folderName: info.folderName, left },
      people: { nurseries: ns.map((n) => ({ name: n.name, chief: n.chief > 0, staff: n.staff > 0, director: n.director > 0 })), hq: c.hq },
      features: { changedRoles },
      docs: { buttons: c.buttons, templates: c.templates },
      aifolders: { trial: info.trial, folders: aiFoldersOfOrg(settings).length, materials: c.materials },
      design: { theme: typeof settings.theme === 'string' ? settings.theme : '' },
      check: { storage: checks.storage ?? null, ai: checks.ai ?? null },
    };
    // 中身から「できている」と分かる段（自分で「まだ」に戻したときは、それを優先する）
    const auto: Partial<Record<StepKey, boolean>> = {
      storage: !info.trial && left === 0,   // つないでも、DB に本体が残っているうちは「済み」にしない
      people: ns.length > 0 && ns.every((n) => n.chief > 0 && n.staff > 0),
      check: !!checks.storage?.ok && !!checks.ai?.ok,
    };
    const steps = SETUP_STEPS.map((s, i) => {
      const mark = st.marks?.[s.key]; const status: Mark = mark ?? (auto[s.key] ? 'done' : 'todo');
      return { no: i + 1, key: s.key, title: s.title, status, auto: !mark && !!auto[s.key], facts: facts[s.key] };
    });
    const done = steps.filter((s) => s.status === 'done').length;
    return { steps, done, total: steps.length, finished: !!st.finishedAt, dismissed: !!st.dismissed, loginPath: `/o/${me.orgCode}`, orgCode: me.orgCode,
      roles: [roleRow('hq', '本部', false), roleRow('director', '園長', false), roleRow('chief', '主任（共有アカウント）', true), roleRow('staff', '職員（共有アカウント）', true)] };
  };
  /** 全部の段が「済み」になったら、終わった日時を覚える（1 つでも戻したら、また「途中」にする） */
  const settle = async (me: Me) => {
    const v = await view(me); const st = stateOf(await settingsOf(me.orgId)); const all = v.done === v.total;
    if (all !== !!st.finishedAt) { await save(db, me.orgId, { ...st, finishedAt: all ? deps.now().toISOString() : null }); v.finished = all; }
    return v;
  };

  app.get('/api/setup', async (c) => {
    const me = requireFeature(c, 'setup');
    const st = stateOf(await settingsOf(me.orgId));
    if (me.isOwner && !st.seenAt) await save(db, me.orgId, { ...st, seenAt: deps.now().toISOString() });   // 自動の案内は 1 回だけ
    return c.json(await settle(me));
  });

  /** 段の 済み／あとで／まだ を覚える（{ step, status }）。案内を しまう・また出す（{ dismissed }） */
  app.put('/api/setup', async (c) => {
    const me = requireFeature(c, 'setup'); const b = await c.req.json().catch(() => ({}));
    const st = stateOf(await settingsOf(me.orgId)); const next: SetupState = { ...st, marks: { ...(st.marks ?? {}) } };
    if (b.step !== undefined) {
      if (!isStep(b.step) || !['done', 'later', 'todo'].includes(b.status)) throw bad('段の名前か、状態が ちがいます。');
      next.marks![b.step as StepKey] = b.status as Mark;
    }
    if (typeof b.dismissed === 'boolean') next.dismissed = b.dismissed;
    await save(db, me.orgId, next);
    await audit(db, me, 'setup_update', isStep(b.step) ? b.step : '', { status: b.status ?? null, dismissed: typeof b.dismissed === 'boolean' ? b.dismissed : null });
    return c.json(await settle(me));
  });

  /** 動作確認：保存先に小さなファイルを置いて、読んで、消す */
  app.post('/api/setup/check/storage', async (c) => {
    const me = requireFeature(c, 'setup'); const at = deps.now().toISOString(); const path = '業務/はじめの設定/動作確認.txt';
    let check: Check; let message = '';
    try {
      const store = await storeFor(db, me.orgId); const text = `ほいくAI の動作確認 ${at}`;
      await store.put(path, new TextEncoder().encode(text), 'text/plain');
      const back = await store.get(path);
      const same = !!back && new TextDecoder().decode(back) === text;
      await store.remove(path).catch(() => {});   // 消せなくても、確かめは済んでいる（小さな文だけのファイルが残る）
      check = { ok: same, at, trial: store.kind === 'builtin', ...(same ? {} : { code: 'MISMATCH' }) };
      if (!same) message = '置いたものを、同じ中身で読めませんでした。少し待ってから、もう一度ためしてください。';
    } catch (e) {
      check = { ok: false, at, code: String((e as any)?.code ?? 'ERROR').replace(/[^A-Z_]/g, '').slice(0, 40) || 'ERROR' };
      message = (e as any)?.status ? (e as Error).message : '保存先に書けませんでした。つながりを確かめて、もう一度ためしてください。';
    }
    const st = stateOf(await settingsOf(me.orgId));
    await save(db, me.orgId, { ...st, checks: { ...(st.checks ?? {}), storage: check } });
    return c.json({ check, message, setup: await settle(me) });
  });

  /** 動作確認：AI に、決まった短い質問を 1 つ送る（利用の記録には「setup」として数だけ残る） */
  app.post('/api/setup/check/ai', async (c) => {
    const me = requireFeature(c, 'setup'); const at = deps.now().toISOString();
    let check: Check; let message = ''; let reply = '';
    try {
      const ai = meteredAi(deps, me, 'setup', 'standard');
      const r = await ai.chatStream([{ role: 'system', content: 'あなたは保育園の仕事を手伝うアシスタントです。短く、やさしい日本語で答えます。' },
        { role: 'user', content: 'これは つながりの確認です。「つながっています」と、ひとことで答えてください。' }], () => {});
      reply = String(r.text ?? '').trim().slice(0, 200);
      check = { ok: reply.length > 0, at, sample: ai.sample, ...(reply ? {} : { code: 'EMPTY' }) };
      if (!reply) message = 'AI から、答えが返ってきませんでした。少し待ってから、もう一度ためしてください。';
    } catch (e) {
      const code = String((e as any)?.code ?? 'ERROR').replace(/[^A-Z_]/g, '').slice(0, 40) || 'ERROR';
      check = { ok: false, at, code };
      message = code.startsWith('AI_') ? (e as Error).message : 'AI に つながりませんでした。少し待ってから、もう一度ためしてください。';
    }
    const st = stateOf(await settingsOf(me.orgId));
    await save(db, me.orgId, { ...st, checks: { ...(st.checks ?? {}), ai: check } });
    return c.json({ check, message, reply, setup: await settle(me) });
  });
}
