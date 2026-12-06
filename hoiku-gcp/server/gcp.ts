// Google Cloud（Cloud Run）で動くための小さな道具。Google の SDK は使わず、メタデータサーバーと REST を直接呼ぶ。
// ・Cloud Run の上かどうか（K_SERVICE は Cloud Run が入れる環境変数）
// ・サービスアカウントのアクセストークン（メタデータサーバーから。鍵ファイルは使わない）
// ・Vertex AI のあて先
// トークンは、ログにも画面にも出さない。

type Env = NodeJS.ProcessEnv;

/** Cloud Run の上で動いているか */
export const onCloudRun = (env: Env = process.env): boolean => !!env.K_SERVICE;

/**
 * メモリ上のタイマーで定期の仕事を動かすか。
 * Cloud Run では動かさない（台数が 0 になる・リクエストのない間は CPU が止まる・何台もが同じ仕事をする）。かわりに Cloud Scheduler が /tasks/<名前> を呼ぶ。
 * LOCAL_TIMERS=1／0 で、はっきり決めることもできる。
 */
export const localTimersEnabled = (env: Env = process.env): boolean => (env.LOCAL_TIMERS === '1' ? true : env.LOCAL_TIMERS === '0' ? false : !onCloudRun(env));

/** あて先の土台。確かめ（テスト）のときだけ環境変数で差しかえられる。https か、自分の機械・メタデータサーバーだけ受け付ける。 */
function baseOf(v: string | undefined, def: string): string {
  const s = (v ?? '').trim().replace(/\/+$/, '');
  if (s) {
    try { const u = new URL(s); if (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', 'metadata.google.internal', '169.254.169.254'].includes(u.hostname))) return s; } catch { /* 下の既定に落とす */ }
  }
  return def;
}

/* ---------- メタデータサーバー ---------- */
const METADATA_DEFAULT = 'http://metadata.google.internal';
async function metadata(path: string, env: Env): Promise<Response> {
  // Metadata-Flavor: Google を付けないと断られる（ブラウザなどから まちがって呼ばれないための決まり）
  return fetch(`${baseOf(env.GCP_METADATA_BASE, METADATA_DEFAULT)}/computeMetadata/v1/${path}`, { headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', signal: AbortSignal.timeout(5_000) });
}
export class GcpAuthError extends Error {}

const tokens = new Map<string, { token: string; until: number; pending?: Promise<string> }>();
/**
 * Cloud Run のサービスアカウントのアクセストークン。期限の少し前まで おぼえておく（毎回は取りに行かない）。
 * 手元では メタデータサーバーがないので失敗する（GcpAuthError）。
 */
export async function accessToken(env: Env = process.env, now = Date.now()): Promise<string> {
  const key = baseOf(env.GCP_METADATA_BASE, METADATA_DEFAULT);
  const hit = tokens.get(key);
  if (hit && hit.until > now) return hit.token;
  if (hit?.pending) return hit.pending;
  const pending = (async () => {
    try {
      let j: any = null;
      try { const res = await metadata('instance/service-accounts/default/token', env); if (res.ok) j = await res.json(); } catch { /* 下でエラーにする */ }
      const token = typeof j?.access_token === 'string' ? j.access_token : '';
      if (!token) throw new GcpAuthError('metadata');
      const life = Math.max(30, Math.min(Number(j.expires_in) || 300, 3600));
      tokens.set(key, { token, until: Date.now() + Math.max(15, life - 120) * 1000 });
      return token;
    } catch (e) { tokens.delete(key); throw e; }
  })();
  tokens.set(key, { token: hit?.token ?? '', until: 0, pending });
  return pending;
}
/** おぼえたトークンを忘れる（401 が返ったとき・テスト用） */
export const forgetAccessToken = () => tokens.clear();

let projectMemo: Promise<string> | null = null;
/** プロジェクト ID：環境変数（VERTEX_PROJECT → GOOGLE_CLOUD_PROJECT）、なければメタデータサーバーに聞く */
export async function projectId(env: Env = process.env): Promise<string> {
  const fixed = (env.VERTEX_PROJECT || env.GOOGLE_CLOUD_PROJECT || '').trim();
  if (fixed) return fixed;
  projectMemo ??= (async () => { const res = await metadata('project/project-id', env); if (!res.ok) throw new GcpAuthError('project'); return (await res.text()).trim(); })();
  try { return await projectMemo; } catch { projectMemo = null; throw new GcpAuthError('project'); }
}

/* ---------- Vertex AI ---------- */
/** Vertex AI を使う設定か（GEMINI_VIA=vertex、または AI_PROVIDER=vertex） */
export const vertexEnabled = (env: Env = process.env): boolean => (env.GEMINI_VIA ?? '').trim().toLowerCase() === 'vertex' || (env.AI_PROVIDER ?? '').trim().toLowerCase() === 'vertex';
/** Vertex AI の場所。既定は東京（Cloud Run と同じ）。使いたいモデルが東京にないときは VERTEX_LOCATION=global などにする */
export const vertexLocation = (env: Env = process.env): string => { const l = (env.VERTEX_LOCATION ?? '').trim().toLowerCase(); return /^[a-z0-9-]{2,40}$/.test(l) ? l : 'asia-northeast1'; };
/**
 * Vertex AI の generateContent のあて先の土台（この後ろに /models/<名前>:generateContent が付く。Gemini API と同じ形の本文が使える）。
 * 例：https://asia-northeast1-aiplatform.googleapis.com/v1/projects/<プロジェクト>/locations/asia-northeast1/publishers/google
 */
export async function vertexBase(env: Env = process.env): Promise<string> {
  const loc = vertexLocation(env); const project = await projectId(env);
  if (!/^[a-z0-9.:-]{4,80}$/.test(project)) throw new GcpAuthError('project');
  const host = baseOf(env.VERTEX_BASE_URL, loc === 'global' ? 'https://aiplatform.googleapis.com' : `https://${loc}-aiplatform.googleapis.com`);
  return `${host}/v1/projects/${project}/locations/${loc}/publishers/google`;
}
