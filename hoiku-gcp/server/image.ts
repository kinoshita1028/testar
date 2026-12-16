// 画像生成（「絵をつくる」）の入口。提供元は GPT（OpenAI 互換の /images/generations）と Gemini（generateContent の画像出力。GEMINI_API_KEY か、鍵なしの Vertex AI）。
// モデル名は環境変数 AI_MODEL_IMAGE（「gemini:名前」「openai:名前」のように頭に提供元を付けられる）か、運営者設定（app_settings の ai 行の image）。
// 鍵がないとき：見本用の設定（AI_SAMPLE）のときだけ、見本の絵（SVG）を返す。本番ではエラーにする。
import { AiError, sampleAllowed } from './ai.ts';
import { accessToken, forgetAccessToken, vertexBase, vertexEnabled, GcpAuthError } from './gcp.ts';

export interface ImageResult { bytes: Uint8Array; mime: string; ext: 'png' | 'jpg' | 'webp' | 'svg'; provider: string; model: string; sample: boolean }
export interface Imager {
  /** 見本の絵で動いている */
  sample: boolean;
  /** modelOverride＝運営者設定のモデル（空なら環境変数） */
  generate(prompt: string, modelOverride?: string): Promise<ImageResult>;
}

const KEY_ENV: Record<string, string> = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
const BASE: Record<string, [string, string]> = { openai: ['OPENAI_BASE_URL', 'https://api.openai.com/v1'], gemini: ['GEMINI_BASE_URL', 'https://generativelanguage.googleapis.com/v1beta'] };
const EXT: Record<string, ImageResult['ext']> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** 中身の先頭から画像の種類を見分ける（提供元が言う種類をうのみにしない） */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 5 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/** 見本の絵。入力した言葉は入れない（決まった絵に「見本」と書くだけ） */
export function sampleSvg(): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="見本の絵">
<rect width="512" height="512" fill="#FFF6DC"/>
<circle cx="392" cy="112" r="56" fill="#FFC83D"/>
<path d="M0 392 Q128 312 256 392 T512 392 V512 H0 Z" fill="#8FD18A"/>
<rect x="176" y="248" width="160" height="128" rx="10" fill="#FF9F80"/>
<path d="M156 256 L256 168 L356 256 Z" fill="#E86A5C"/>
<rect x="236" y="312" width="40" height="64" rx="6" fill="#7A5236"/>
<rect x="24" y="24" width="150" height="56" rx="12" fill="#ffffff" stroke="#3B3B3B" stroke-width="4"/>
<text x="99" y="63" font-size="30" font-weight="700" text-anchor="middle" fill="#3B3B3B" font-family="sans-serif">見本の絵</text>
<text x="256" y="470" font-size="20" text-anchor="middle" fill="#3B3B3B" font-family="sans-serif">AI のキーを設定すると、本物の絵になります</text>
</svg>`;
  return new TextEncoder().encode(svg);
}

export function makeImager(env: NodeJS.ProcessEnv = process.env): Imager {
  const keys: Record<string, string> = {};
  for (const id of Object.keys(KEY_ENV)) { const k = (env[KEY_ENV[id]!] ?? '').trim(); if (k) keys[id] = k; }
  if (vertexEnabled(env)) keys.vertex = 'service-account';   // 鍵ではない。「使える」というしるしだけ
  const viaVertex = (env.GEMINI_VIA ?? '').trim().toLowerCase() === 'vertex';
  const route = (id: string) => (id === 'gemini' && keys.vertex && (viaVertex || !keys.gemini) ? 'vertex' : id);
  const ids = Object.keys(keys);
  if (!ids.length) {
    if (sampleAllowed(env)) return { sample: true, async generate() { return { bytes: sampleSvg(), mime: 'image/svg+xml', ext: 'svg', provider: 'sample', model: 'sample', sample: true }; } };
    return { sample: false, async generate() { throw new AiError('AI_KEY_MISSING', 'AI の設定（キー）が まだ入っていません。提供元に知らせてください。'); } };
  }
  const wanted = route((env.AI_PROVIDER ?? '').trim().toLowerCase());
  const defProvider = wanted && keys[wanted] ? wanted : ids[0]!;
  return {
    sample: false,
    async generate(prompt, modelOverride) {
      const spec = (modelOverride || env.AI_MODEL_IMAGE || '').trim();
      const m = /^(openai|gemini|vertex):(.+)$/.exec(spec); const provider = m ? route(m[1]!) : defProvider; const model = (m ? m[2]! : spec).trim();
      if (!model || !keys[provider]) throw new AiError('AI_MODEL', '絵をつくる AI の設定（モデル名）が まだ入っていません。提供元に知らせてください。');
      const fail = (code: string, message: string) => { const e = new AiError(code, message); e.provider = provider; e.model = model; return e; };
      const post = async (path: string, body: unknown, again = false): Promise<any> => {
        let res: Response; let base: string; let key = keys[provider]!;
        if (provider === 'vertex') {
          // Vertex AI：あて先とトークンを その場で用意する（Cloud Run のサービスアカウント。鍵は持たない）
          try { base = await vertexBase(env); key = await accessToken(env); }
          catch (e) { if (e instanceof GcpAuthError) throw fail('AI_KEY', 'AI の設定（Google Cloud の権限）が正しくありません。提供元に知らせてください。'); throw e; }
        } else base = (env[BASE[provider]![0]] || BASE[provider]![1]).replace(/\/$/, '');
        try {
          res = await fetch(base + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000), body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', ...(provider === 'gemini' ? { 'x-goog-api-key': key } : { authorization: `Bearer ${key}` }) } });
        } catch { throw fail('AI_NETWORK', 'AI につながりませんでした。少し待ってから、もう一度ためしてください。'); }
        if (res.ok) return res.json();
        const text = await res.text().catch(() => '');
        if (res.status === 401 && provider === 'vertex' && !again) { forgetAccessToken(); return post(path, body, true); }   // トークンの期限切れ
        if (res.status === 401 || res.status === 403) throw fail('AI_KEY', 'AI の設定（キー）が正しくありません。提供元に知らせてください。');
        if (res.status === 404) throw fail('AI_MODEL', '絵をつくる AI の設定（モデル名）が正しくありません。提供元に知らせてください。');
        if (res.status === 429) throw fail('AI_BUSY', 'いま AI がこみあっています。少し待ってから、もう一度ためしてください。');
        if (res.status === 400 && /safety|policy|moderation|blocked/i.test(text)) throw fail('AI_REFUSED', 'この内容の絵は つくれませんでした。言い方を変えて、もう一度ためしてください。');
        throw fail('AI_FAILED', '絵を つくれませんでした。もう一度ためしてください。');
      };
      let b64 = '';
      if (provider === 'gemini' || provider === 'vertex') {
        const j = await post(`/models/${encodeURIComponent(model)}:generateContent`, { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } });
        const part = (j?.candidates?.[0]?.content?.parts ?? []).find((p: any) => p?.inlineData?.data);
        b64 = part?.inlineData?.data ?? '';
      } else {
        const j = await post('/images/generations', { model, prompt, n: 1, size: '1024x1024' });
        const d = j?.data?.[0];
        if (d?.b64_json) b64 = d.b64_json;
        else if (typeof d?.url === 'string' && /^https:\/\//.test(d.url)) {
          try { const r = await fetch(d.url, { signal: AbortSignal.timeout(60_000) }); if (r.ok) b64 = Buffer.from(await r.arrayBuffer()).toString('base64'); } catch { /* 下でエラーにする */ }
        }
      }
      const bytes = b64 ? new Uint8Array(Buffer.from(b64, 'base64')) : new Uint8Array(0);
      const mime = sniffImage(bytes);
      if (!mime || !EXT[mime] || bytes.length > 20 * 1024 * 1024) throw fail('AI_EMPTY', '絵を 受け取れませんでした。もう一度ためしてください。');
      return { bytes, mime, ext: EXT[mime]!, provider, model, sample: false };
    },
  };
}
