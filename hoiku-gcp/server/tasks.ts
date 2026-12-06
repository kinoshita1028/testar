// 定期の仕事の入口：POST /tasks/<名前>。Cloud Scheduler が決まった時刻に呼ぶ。
// Cloud Run は、台数が 0 になったり何台にもなったりするので、メモリ上のタイマーには頼らない（タイマーは手元で動かすときだけ）。
//
// 守り方（どちらか）：
//   1) Cloud Scheduler が付ける OIDC トークン（Authorization: Bearer …）。Google の署名、aud＝このアプリの URL、email＝決めたサービスアカウント（TASKS_INVOKER_EMAIL）
//   2) 合い言葉：x-tasks-secret ヘッダーが TASKS_SECRET と同じ（TASKS_REQUIRE_OIDC=1 のときは使えない）。
//      手元用。Cloud Run で 1) が通らないとき（Cloud Run が署名を外して渡す場合）の代わりの道にもなる（配置の定義の TASKS_AUTH=secret）
// どちらの設定もなければ、入口は いつも断る。
// 同じ仕事を 2 台で同時に走らせないよう、DB の task_runs の行を札にする（終わっていない札が新しい間は、ほかの台は何もしないで返る）。
// 返事と記録は 数だけ（本文・名前・トークンは入れない）。
import type { Hono } from 'hono';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Deps, Env } from './http.ts';
import type { Db } from './db.ts';
import { verifyGoogleServiceToken } from './oidc.ts';
import { syncDue } from './connect.ts';
import { localTimersEnabled } from './gcp.ts';

type TaskResult = Record<string, number>;
interface Task { /** 何をする仕事か（一覧用） */ about: string; /** Cloud Scheduler のおすすめの間隔（cron。日本時間） */ schedule: string; run(deps: Deps, budgetMs: number): Promise<TaskResult> }

/** 古くなった行を消す（ログインの試行、切れたセッション、ログインの途中の合い札）。本文は さわらない。 */
export async function cleanup(db: Db): Promise<TaskResult> {
  const n = async (sql: string) => (await db.q(`with gone as (${sql} returning 1) select count(*)::int as n from gone`))[0]?.n ?? 0;
  return {
    // ログインの試行：止めるかどうかは直近 15 分だけを見る。1 日より古いものは要らない
    loginAttempts: await n(`delete from login_attempts where at < now() - interval '1 day'`),
    // セッション：ふつうは長くても 240 分で切れる。「この端末を覚える」は 30 日
    sessions: await n(`delete from sessions where (not personal and last_seen < now() - interval '1 day') or last_seen < now() - interval '31 days'`),
    operatorSessions: await n(`delete from operator_sessions where created_at < now() - interval '2 days'`),
    loginStates: await n(`delete from login_states where created_at < now() - interval '1 day'`),
    connectStates: await n(`delete from connect_states where created_at < now() - interval '1 day'`),
  };
}

export const TASKS: Record<string, Task> = {
  'sync-drive': {
    about: 'ドライブ連携の見回り（24 時間 取り込んでいない連携を、少しずつ取り込む）', schedule: '7 * * * *',
    run: async (deps, budgetMs) => ({ synced: await syncDue(deps, 24, 3, budgetMs) }),
  },
  cleanup: {
    about: '古くなった行の掃除（ログインの試行・切れたセッション・ログインの途中の合い札）', schedule: '20 3 * * *',
    run: (deps) => cleanup(deps.db),
  },
};

/* ---------- 排他（同じ仕事は、同時に 1 つだけ） ---------- */
const LEASE_MINUTES = 15;   // これより古い「走っている」札は、止まった台のものとみなして引きつぐ
async function acquire(db: Db, name: string, owner: string): Promise<boolean> {
  const r = await db.one(`insert into task_runs (name, owner, started_at, finished_at, ok) values ($1, $2, now(), null, null)
    on conflict (name) do update set owner = excluded.owner, started_at = now(), finished_at = null, ok = null
      where task_runs.finished_at is not null or task_runs.started_at < now() - make_interval(mins => $3::int)
    returning owner`, [name, owner, LEASE_MINUTES]);
  return !!r;
}
const release = (db: Db, name: string, owner: string, ok: boolean, result: TaskResult) =>
  db.q(`update task_runs set finished_at = now(), ok = $3, result = $4::jsonb where name = $1 and owner = $2`, [name, owner, ok, JSON.stringify(result)]);

/** 仕事を 1 つ走らせる。ほかの台が走らせているときは { skipped: true }（何もしない）。 */
export async function runTask(deps: Deps, name: string, budgetMs = taskBudgetMs()): Promise<{ ok: true; skipped: boolean; result: TaskResult }> {
  const task = TASKS[name]; if (!task) throw new Error('unknown task');
  const owner = randomUUID();
  if (!(await acquire(deps.db, name, owner))) return { ok: true, skipped: true, result: {} };
  try {
    const result = await task.run(deps, budgetMs);
    await release(deps.db, name, owner, true, result);
    return { ok: true, skipped: false, result };
  } catch (e) { await release(deps.db, name, owner, false, {}).catch(() => {}); throw e; }
}
/** 1 回の仕事に使ってよい時間。Cloud Scheduler の待ち時間（既定 3 分）と Cloud Run のリクエストの制限時間より短くする */
export function taskBudgetMs(env: NodeJS.ProcessEnv = process.env): number { const n = Number(env.TASKS_BUDGET_MS); return Number.isInteger(n) && n >= 1000 && n <= 55 * 60_000 ? n : 150_000; }

/* ---------- 入口の守り ---------- */
const sameText = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const origin = (v: string) => { try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : ''; } catch { return ''; } };
/**
 * この呼び出しを通してよいか。path＝/tasks/<名前>。
 * aud（あて先）として受け付けるもの：TASKS_AUDIENCE（カンマ区切り）。なければ APP_BASE_URL と、APP_BASE_URL＋path
 * （Cloud Scheduler は、あて先を決めないと「呼ぶ URL 全体」を aud に入れる）。リクエストの Host は信用しない。
 */
export async function taskAllowed(headers: { authorization?: string; secret?: string }, path: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<boolean> {
  const invoker = (env.TASKS_INVOKER_EMAIL ?? '').trim().toLowerCase();
  const bearer = /^Bearer\s+(\S+)$/i.exec((headers.authorization ?? '').trim())?.[1] ?? '';
  if (invoker && bearer) {
    const fixed = (env.TASKS_AUDIENCE ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const app = origin((env.APP_BASE_URL ?? '').trim());
    const audiences = fixed.length ? fixed : app ? [app, `${app}/`, `${app}${path}`] : [];
    if (audiences.length) {
      try { await verifyGoogleServiceToken(bearer, { audiences, email: invoker, now }); return true; }
      catch { /* 下の手元用の合い言葉へ（OIDC 必須なら、そこで断る） */ }
    }
  }
  if (env.TASKS_REQUIRE_OIDC === '1') return false;
  const secret = (env.TASKS_SECRET ?? '').trim();
  return secret.length >= 16 && !!headers.secret && sameText(headers.secret, secret);   // 短い合い言葉は受け付けない
}

export function taskRoutes(app: Hono<Env>, deps: Deps): void {
  app.post('/tasks/:name', async (c) => {
    c.header('cache-control', 'no-store');
    const name = c.req.param('name');
    if (!(await taskAllowed({ authorization: c.req.header('authorization'), secret: c.req.header('x-tasks-secret') }, `/tasks/${name}`))) return c.json({ error: { code: 'TASK_AUTH', message: 'この入口は使えません。' } }, 401);
    if (!Object.hasOwn(TASKS, name)) return c.json({ error: { code: 'NOT_FOUND', message: '見つかりませんでした。' } }, 404);
    const t0 = Date.now();
    try {
      const r = await runTask(deps, name);
      console.log(`[task] ${name} ${r.skipped ? 'ほかの台が実行中なので、何もしませんでした' : '終わりました'} ${JSON.stringify(r.result)} ${Date.now() - t0}ms`);
      return c.json(r);
    } catch (e) {
      console.error('[task] 失敗', name, (e as Error)?.name ?? '');   // 種類だけ
      return c.json({ error: { code: 'TASK_FAILED', message: 'うまくいきませんでした。' } }, 500);   // 500 を返すと、Cloud Scheduler が決まりに沿って やり直す
    }
  });
  // 手元で動かすとき（Cloud Scheduler がない）だけ、掃除を 1 日 1 回タイマーで動かす
  if (localTimersEnabled()) setInterval(() => { runTask(deps, 'cleanup').catch(() => { /* DB が閉じているときなど */ }); }, 24 * 60 * 60_000).unref();
}
