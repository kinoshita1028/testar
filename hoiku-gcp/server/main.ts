// 起動。PORT（Cloud Run が渡す。既定 8080）で待つ。
// DB：INSTANCE_CONNECTION_NAME（Cloud SQL）・DATABASE_URL・DB_HOST のどれかがあれば PostgreSQL。なければ手元用の DB（./data/pg）で動き、空ならデモ法人を入れる。
// 鍵は、Secret Manager から Cloud Run が環境変数として渡す（このアプリは環境変数を読むだけ）。
import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { openDb, hasRealDb } from './db.ts';
import { makeAi } from './ai.ts';
import { createApp } from './app.ts';
import { onCloudRun } from './gcp.ts';
import { installJsonConsole } from './log.ts';
import { makeShutdown } from './shutdown.ts';

installJsonConsole();
if (process.env.AWS_DEPLOYMENT === '1') {
  const e=process.env;
  if (!e.DB_HOST || !e.DB_PASSWORD || e.DATABASE_URL || e.INSTANCE_CONNECTION_NAME || e.DB_SSL!=='verify-full' || !e.DB_SSL_CA ||
      e.COOKIE_SECURE!=='1' || e.SEED_DEMO==='1' || e.AI_SAMPLE!=='0' || e.OPERATOR_DEV || e.HOIKU_LAB ||
      !e.APP_BASE_URL?.startsWith('https://') || !makeAi().real) {
    throw new Error('AWS 設定不足。DB・TLS・AI・認証とデモ無効化を確認してください。');
  }
}
if (onCloudRun() && !hasRealDb()) console.error('Cloud SQL の設定（INSTANCE_CONNECTION_NAME など）がありません。このままでは、台が止まるたびにデータが消えます。');
if (onCloudRun() && process.env.COOKIE_SECURE !== '1') console.warn('COOKIE_SECURE=1 が入っていません。Cloud Run では必ず入れてください。');
const db = await openDb();
const ai = makeAi();
if (!hasRealDb() || process.env.SEED_DEMO === '1') {
  const { seedDemo } = await import('../tools/seed.ts');
  if (await seedDemo(db, ai)) console.log('デモ法人を入れました：法人コード mihon（ログインID と パスワードは README を見てください）');
}
const app = createApp({ db, ai, now: () => new Date() });
const port = Number(process.env.PORT ?? 8080);
const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, () => console.log(`ほいくAI を起動しました  http://localhost:${port}/  （AI：${ai.real ? '本物' : ai.sample ? '見本の返事（キー未設定）' : 'キー未設定（AI を使うとエラーになります。見本で動かすなら AI_SAMPLE=1）'}）`));
// 止まるとき（Cloud Run は SIGTERM のあと 10 秒で強制的に止める）：受付を止め、動いている処理を待ち、DB を閉じてから終わる
const shutdown = makeShutdown(server as Server, { close: () => db.close(), log: (m) => console.log(m) });
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { shutdown().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 9500).unref(); });
