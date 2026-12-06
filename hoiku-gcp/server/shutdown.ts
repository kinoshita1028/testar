// 止まるときの後始末。Cloud Run は、台を止める前に SIGTERM を送り、そのあと 10 秒で強制的に止める。
// 1) 新しい受付を止める  2) 動いているリクエストが終わるのを待つ（graceMs まで）  3) 残った接続を切る  4) DB を閉じる  5) 終わる
import type { Server } from 'node:http';

export interface ShutdownOpts {
  /** 動いているリクエストを待つ時間（既定 8 秒。SHUTDOWN_GRACE_MS）。全体で 10 秒に収める */
  graceMs?: number;
  /** DB を閉じるなどの後始末 */
  close: () => Promise<unknown>;
  log?: (message: string) => void;
}
export function shutdownGraceMs(env: NodeJS.ProcessEnv = process.env): number { const n = Number(env.SHUTDOWN_GRACE_MS); return Number.isInteger(n) && n >= 0 && n <= 9000 ? n : 8000; }

/** 後始末をして、終わったら resolve する（プロセスを終わらせるのは呼ぶ側）。2 回呼ばれても 1 回だけ動く */
export function makeShutdown(server: Pick<Server, 'close' | 'closeIdleConnections' | 'closeAllConnections'>, opts: ShutdownOpts): () => Promise<void> {
  let running: Promise<void> | null = null;
  return () => (running ??= (async () => {
    const grace = opts.graceMs ?? shutdownGraceMs();
    opts.log?.('止まる合図を受け取りました。新しい受付を止めて、動いている処理が終わるのを待ちます。');
    const closed = new Promise<void>((ok) => server.close(() => ok()));
    server.closeIdleConnections?.();   // 何もしていない接続（keep-alive）は、すぐ切る
    let timer: NodeJS.Timeout | undefined;
    const forced = await Promise.race([closed.then(() => false), new Promise<boolean>((ok) => { timer = setTimeout(() => ok(true), grace); })]);
    clearTimeout(timer);
    if (forced) { server.closeAllConnections?.(); opts.log?.('時間までに終わらなかった接続を切りました。'); }
    // DB を閉じる（1.5 秒まで待つ。閉じられなくても終わる）
    await Promise.race([opts.close().catch(() => {}), new Promise((ok) => setTimeout(ok, 1500).unref())]);
    opts.log?.('後始末が終わりました。');
  })());
}
