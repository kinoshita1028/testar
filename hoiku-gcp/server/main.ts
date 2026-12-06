// 起動。PORT（既定 8080）。DATABASE_URL（または DB_HOST など）がなければ手元用の DB（./data/pg）で動き、空ならデモ法人を入れる。
import { serve } from '@hono/node-server';
import { openDb, hasRealDb } from './db.ts';
import { makeAi } from './ai.ts';
import { createApp } from './app.ts';

const db = await openDb();
const ai = makeAi();
if (!hasRealDb() || process.env.SEED_DEMO === '1') {
  const { seedDemo } = await import('../tools/seed.ts');
  if (await seedDemo(db, ai)) console.log('デモ法人を入れました：法人コード mihon（ログインID と パスワードは README を見てください）');
}
const app = createApp({ db, ai, now: () => new Date() });
const port = Number(process.env.PORT ?? 8080);
const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, () => console.log(`ほいくAI を起動しました  http://localhost:${port}/  （AI：${ai.real ? '本物' : ai.sample ? '見本の返事（キー未設定）' : 'キー未設定（AI を使うとエラーになります。見本で動かすなら AI_SAMPLE=1）'}）`));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { server.close(() => db.close().finally(() => process.exit(0))); setTimeout(() => process.exit(0), 8000).unref(); });
