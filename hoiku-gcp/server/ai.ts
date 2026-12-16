// AI の入口。本物（提供元を差し替えられる：OpenAI 互換＝GPT など／Gemini＝generateContent の REST／Vertex AI＝同じ generateContent を Google Cloud の中から鍵なしで）と、キーなしで動く見本（fake）。
// 既定は GPT（OPENAI_API_KEY）。Gemini は GEMINI_API_KEY、または GEMINI_VIA=vertex（Cloud Run のサービスアカウントで Vertex AI を呼ぶ。鍵は要らない）。
// モデル名は環境変数か運営者設定（app_settings の ai 行）で渡す（コードに一覧を持たない）。モデルを足すのは設定だけでよい。
// 呼ぶ側の決まり：じかに呼ばず、usage.ts の meteredAi(deps, me, '機能の名前') を通す（利用の記録がもれないように）。
import { hasRealDb } from './db.ts';
import { accessToken, forgetAccessToken, vertexBase, vertexEnabled, GcpAuthError } from './gcp.ts';

/** 画像の入力（base64。data: の頭は付けない） */
export interface ChatImage { mime: string; data: string }
export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string; images?: ChatImage[] }
/** estimated＝提供元がトークン数を返さなかったので、文字数からの概算 */
export interface Usage { in: number; out: number; estimated?: boolean }
/** モデルの指定。「gemini:名前」「openai:名前」のように頭に提供元を付けられる（なければ既定の提供元） */
export interface AiModels { chat?: string; fast?: string; premium?: string; embed?: string }
/** tier＝'premium' のときだけ上位モデルを使う（本部が指定したアカウントだけ。meteredAi が決める）。models＝法人ごとの指定（運営者が決める。空なら全体の設定） */
export interface AiOpts { tier?: 'standard' | 'premium'; models?: AiModels }
/** 実際に使った提供元とモデル（利用の記録用） */
export interface AiMeta { provider: string; model: string }
export interface Ai {
  name: string;
  /** 本物の AI につながっている */
  real: boolean;
  /** 見本の返事で動いている（画面に「見本の返事」と出す） */
  sample: boolean;
  chatStream(messages: ChatMsg[], onDelta: (t: string) => void, signal?: AbortSignal, opts?: AiOpts): Promise<{ text: string; usage: Usage } & AiMeta>;
  json(messages: ChatMsg[], opts?: AiOpts): Promise<{ data: any; usage: Usage } & AiMeta>;
  embed(texts: string[]): Promise<number[][] | null>;
  /** 運営者設定でモデルを入れ替える（空の項目は環境変数のまま） */
  setModels?(m: AiModels): void;
  /** 運営者の画面用：鍵が入っている提供元と、いまのモデルの指定（鍵そのものは返さない） */
  describe?(): { providers: Record<string, boolean>; defaultProvider: string; models: AiModels; envModels: AiModels };
}
export class AiError extends Error { code: string; provider = ''; model = ''; constructor(code: string, message: string) { super(message); this.code = code; } }

const est = (s: string) => Math.ceil(s.length / 1.5);
/** 見本の返事を使ってよいか：AI_SAMPLE=1、または 手元の内蔵 DB で動かしているとき（AI_SAMPLE=0 で切れる） */
export const sampleAllowed = (env: NodeJS.ProcessEnv = process.env): boolean => env.AI_SAMPLE === '1' || (env.AI_SAMPLE !== '0' && !hasRealDb(env));

/* ---------- 提供元の差し替え口。足すときは、ここに 1 つ書いて PROVIDERS に入れる ---------- */
interface Target { provider: string; model: string; key: string; base: string }
interface Provider {
  keyEnv: string; baseEnv: string; defaultBase: string;
  headers(key: string): Record<string, string>;
  /** 少しずつ流す。usage は、提供元が返したときだけ（なければ null） */
  stream(t: Target, post: Post, messages: ChatMsg[], onDelta: (t: string) => void, signal?: AbortSignal): Promise<{ text: string; usage: Usage | null }>;
  /** JSON で答えさせる（下書き用）。raw は答えの文字そのまま */
  json(t: Target, post: Post, messages: ChatMsg[]): Promise<{ raw: string; usage: Usage | null }>;
  embed?(t: Target, post: Post, texts: string[]): Promise<number[][]>;
}
type Post = (t: Target, path: string, body: unknown, signal?: AbortSignal) => Promise<Response>;

/** SSE（data: の行）を 1 つずつ JSON にして渡す */
async function eachSse(res: Response, on: (j: any) => void): Promise<void> {
  const dec = new TextDecoder(); let buf = '';
  const line = (raw: string) => {
    const l = raw.trim(); if (!l.startsWith('data:')) return;
    const d = l.slice(5).trim(); if (!d || d === '[DONE]') return;
    try { on(JSON.parse(d)); } catch { /* 途中で切れた行は読みとばす */ }
  };
  for await (const part of res.body as any as AsyncIterable<Uint8Array>) {
    buf += dec.decode(part, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  if (buf) line(buf);
}
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);

/** OpenAI 互換（GPT など）：/chat/completions */
const openaiProvider: Provider = {
  keyEnv: 'OPENAI_API_KEY', baseEnv: 'OPENAI_BASE_URL', defaultBase: 'https://api.openai.com/v1',
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  async stream(t, post, messages, onDelta, signal) {
    const res = await post(t, '/chat/completions', { model: t.model, messages: messages.map(openaiMsg), stream: true, stream_options: { include_usage: true } }, signal);
    let text = ''; let usage: Usage | null = null;
    await eachSse(res, (j) => {
      const d = j.choices?.[0]?.delta?.content; if (d) { text += d; onDelta(d); }
      if (j.usage) usage = { in: num(j.usage.prompt_tokens), out: num(j.usage.completion_tokens) };
    });
    return { text, usage };
  },
  async json(t, post, messages) {
    const res = await post(t, '/chat/completions', { model: t.model, messages: messages.map(openaiMsg), response_format: { type: 'json_object' } });
    const j: any = await res.json();
    return { raw: j.choices?.[0]?.message?.content ?? '', usage: j.usage ? { in: num(j.usage.prompt_tokens), out: num(j.usage.completion_tokens) } : null };
  },
  async embed(t, post, texts) {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const res = await post(t, '/embeddings', { model: t.model, input: texts.slice(i, i + 64).map((x) => x.slice(0, 6000)) });
      const j: any = await res.json(); for (const d of j.data) out.push(d.embedding);
    }
    return out;
  },
};
function openaiMsg(m: ChatMsg): unknown {
  if (!m.images?.length || m.role !== 'user') return { role: m.role, content: m.content };
  return { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } }))] };
}

/** Gemini：generateContent の REST（/models/<名前>:generateContent、流すときは :streamGenerateContent?alt=sse） */
const geminiProvider: Provider = {
  keyEnv: 'GEMINI_API_KEY', baseEnv: 'GEMINI_BASE_URL', defaultBase: 'https://generativelanguage.googleapis.com/v1beta',
  headers: (key) => ({ 'x-goog-api-key': key }),   // 鍵は URL に付けない（ログに残らないように）
  async stream(t, post, messages, onDelta, signal) {
    const res = await post(t, `/models/${encodeURIComponent(t.model)}:streamGenerateContent?alt=sse`, geminiBody(messages, false), signal);
    let text = ''; let usage: Usage | null = null;
    await eachSse(res, (j) => {
      const d = geminiText(j); if (d) { text += d; onDelta(d); }
      usage = geminiUsage(j) ?? usage;
    });
    return { text, usage };
  },
  async json(t, post, messages) {
    const res = await post(t, `/models/${encodeURIComponent(t.model)}:generateContent`, geminiBody(messages, true));
    const j: any = await res.json();
    return { raw: geminiText(j), usage: geminiUsage(j) };
  },
};
function geminiBody(messages: ChatMsg[], json: boolean): unknown {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }, ...(m.role === 'user' ? (m.images ?? []).map((i) => ({ inlineData: { mimeType: i.mime, data: i.data } })) : [])] }));
  if (!contents.length) contents.push({ role: 'user', parts: [{ text: '' }] });
  return { ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}), contents, ...(json ? { generationConfig: { responseMimeType: 'application/json' } } : {}) };
}
/** 答えの文字（考え中の部分＝thought は入れない） */
const geminiText = (j: any): string => (Array.isArray(j?.candidates?.[0]?.content?.parts) ? j.candidates[0].content.parts.filter((p: any) => !p?.thought && typeof p?.text === 'string').map((p: any) => p.text).join('') : '');
/** トークン数。考えるのに使った分（thoughtsTokenCount）は出力に数える */
const geminiUsage = (j: any): Usage | null => (j?.usageMetadata && typeof j.usageMetadata === 'object' ? { in: num(j.usageMetadata.promptTokenCount), out: num(j.usageMetadata.candidatesTokenCount) + num(j.usageMetadata.thoughtsTokenCount) } : null);

/**
 * Vertex AI：Gemini と同じ generateContent（本文の形も同じ）。ちがうのは あて先と、鍵のかわりにサービスアカウントのトークンを使うこと。
 * あて先とトークンは makeAi の post が用意する（ここには鍵を持たない）。利用の記録には provider='vertex' で残る（単価が Gemini API と別になりうるため）。
 */
const vertexProvider: Provider = { ...geminiProvider, keyEnv: '', baseEnv: 'VERTEX_BASE_URL', defaultBase: '', headers: (token) => ({ authorization: `Bearer ${token}` }) };

const PROVIDERS: Record<string, Provider> = { openai: openaiProvider, gemini: geminiProvider, vertex: vertexProvider };
/** 使える提供元の名前（運営者の画面の選択肢） */
export const PROVIDER_IDS = Object.keys(PROVIDERS);
const SPEC = new RegExp(`^(${PROVIDER_IDS.join('|')}):(.+)$`);

export function makeAi(env: NodeJS.ProcessEnv = process.env): Ai {
  const viaVertex = (env.GEMINI_VIA ?? '').trim().toLowerCase() === 'vertex';
  const keys: Record<string, string | undefined> = Object.fromEntries(PROVIDER_IDS.map((id) => [id, (PROVIDERS[id]!.keyEnv ? (env[PROVIDERS[id]!.keyEnv] ?? '').trim() : '') || undefined]));
  if (vertexEnabled(env)) keys.vertex = 'service-account';   // 鍵ではない。「使える」というしるしだけ（トークンは呼ぶたびにメタデータサーバーから）
  // 「gemini」と書かれた指定を Vertex AI に回すか：GEMINI_VIA=vertex のとき、または Gemini の鍵がなくて Vertex が使えるとき
  const route = (id: string) => (id === 'gemini' && keys.vertex && (viaVertex || !keys.gemini) ? 'vertex' : id);
  // 鍵がないとき：見本用の設定のときだけ見本の返事。本番ではエラーにする（見本を本物とまちがえないように）
  if (!PROVIDER_IDS.some((id) => keys[id])) return sampleAllowed(env) ? fakeAi() : missingAi();
  const bases: Record<string, string> = Object.fromEntries(PROVIDER_IDS.map((id) => [id, (env[PROVIDERS[id]!.baseEnv] || PROVIDERS[id]!.defaultBase).replace(/\/$/, '')]));
  const wanted = route((env.AI_PROVIDER ?? '').trim().toLowerCase());
  const defProvider = wanted && keys[wanted] ? wanted : PROVIDER_IDS.find((id) => keys[id])!;   // 既定は GPT（鍵があれば）
  // 提供元ごとの名前（GEMINI_MODEL_CHAT など）は、AI_MODEL_* が空のときに使う。上位だけ別の提供元にもできる。
  const own = (name: string | undefined, provider: string) => (name && keys[route(provider)] ? `${provider}:${name.trim()}` : undefined);
  const isGemini = defProvider === 'gemini' || defProvider === 'vertex';
  const envModels: AiModels = {
    chat: env.AI_MODEL_CHAT || (isGemini ? own(env.GEMINI_MODEL_CHAT, 'gemini') : undefined),
    fast: env.AI_MODEL_FAST || (isGemini ? own(env.GEMINI_MODEL_FAST, 'gemini') : undefined),
    premium: env.AI_MODEL_PREMIUM || own(env.GEMINI_MODEL_PREMIUM, 'gemini'),
    embed: env.AI_MODEL_EMBED,
  };
  let models: AiModels = { ...envModels };
  const target = (kind: 'chat' | 'fast' | 'premium' | 'embed', over?: AiModels): Target | null => {
    const m1 = { chat: over?.chat || models.chat, fast: over?.fast || (over?.chat ? undefined : models.fast), premium: over?.premium || models.premium, embed: models.embed };
    const spec = (kind === 'premium' ? m1.premium || m1.chat : kind === 'fast' ? m1.fast || m1.chat : m1[kind]) || '';
    const m = SPEC.exec(spec); const provider = m ? route(m[1]!) : defProvider; const model = (m ? m[2]! : spec).trim();
    return model && keys[provider] ? { provider, model, key: keys[provider]!, base: bases[provider]! } : null;
  };
  const need = (kind: 'chat' | 'fast' | 'premium', over?: AiModels): Target => { const t = target(kind, over); if (!t) throw new AiError('AI_MODEL', 'AI の設定（モデル名）がまだ入っていません。提供元に知らせてください。'); return t; };
  const tag = async <T>(t: Target, fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { if (e instanceof AiError) { e.provider = t.provider; e.model = t.model; } throw e; } };
  const post: Post = async (t, path, body, signal) => {
    for (let i = 0; ; i++) {
      let res: Response;
      // Vertex AI は、あて先（プロジェクトと場所）とトークンを その場で用意する。トークンは Cloud Run のサービスアカウントのもの（鍵は持たない）
      let base = t.base, key = t.key;
      if (t.provider === 'vertex') {
        try { base = await vertexBase(env); key = await accessToken(env); }
        catch (e) { if (e instanceof GcpAuthError) throw new AiError('AI_KEY', 'AI の設定（Google Cloud の権限）が正しくありません。提供元に知らせてください。'); throw e; }
      }
      try { res = await fetch(base + path, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...PROVIDERS[t.provider]!.headers(key) }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(120_000) }); }
      catch (e) { if (i < 1 && !signal?.aborted) continue; throw new AiError('AI_NETWORK', 'AI につながりませんでした。少し待ってから、もう一度ためしてください。'); }
      if (res.ok) return res;
      const text = await res.text().catch(() => '');
      if (res.status === 401 && t.provider === 'vertex' && i < 1) { forgetAccessToken(); continue; }   // トークンの期限切れ：取り直して もう 1 回
      if ((res.status === 429 || res.status >= 500) && i < 2 && !/insufficient_quota/.test(text)) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); continue; }
      if (res.status === 401 || res.status === 403) throw new AiError('AI_KEY', 'AI の設定（キー）が正しくありません。提供元に知らせてください。');
      if (res.status === 404 || /model/.test(text) && res.status === 400) throw new AiError('AI_MODEL', 'AI の設定（モデル名）が正しくありません。提供元に知らせてください。');
      if (res.status === 429) throw new AiError('AI_BUSY', 'いま AI がこみあっています。少し待ってから、もう一度ためしてください。');
      throw new AiError('AI_FAILED', 'AI から答えを受け取れませんでした。もう一度ためしてください。');
    }
  };
  const inText = (messages: ChatMsg[]) => messages.map((m) => m.content).join('');
  return {
    name: 'real', real: true, sample: false,
    setModels(m) { models = { chat: m.chat || envModels.chat, fast: m.fast || envModels.fast, premium: m.premium || envModels.premium, embed: m.embed || envModels.embed }; },
    describe() { return { providers: Object.fromEntries(PROVIDER_IDS.filter((id) => id !== 'vertex' || keys.vertex).map((id) => [id, !!keys[id]])), defaultProvider: defProvider, models: { ...models }, envModels: { ...envModels } }; },
    async chatStream(messages, onDelta, signal, opts) {
      const t = need(opts?.tier === 'premium' ? 'premium' : 'chat', opts?.models);
      return tag(t, async () => {
        const r = await PROVIDERS[t.provider]!.stream(t, post, messages, onDelta, signal);
        if (!r.text.trim()) throw new AiError('AI_EMPTY', 'AI から答えを受け取れませんでした。もう一度ためしてください。');
        return { text: r.text, usage: r.usage ?? { in: est(inText(messages)), out: est(r.text), estimated: true }, provider: t.provider, model: t.model };
      });
    },
    async json(messages, opts) {
      const t = need(opts?.tier === 'premium' ? 'premium' : 'fast', opts?.models);
      return tag(t, async () => {
        const r = await PROVIDERS[t.provider]!.json(t, post, messages);
        let data: any;
        try { data = JSON.parse(r.raw); } catch { const m = /\{[\s\S]*\}/.exec(r.raw); try { data = m ? JSON.parse(m[0]) : null; } catch { data = null; } }
        if (!data) throw new AiError('AI_EMPTY', 'AI の答えを読み取れませんでした。もう一度ためしてください。');
        return { data, usage: r.usage ?? { in: est(inText(messages)), out: est(r.raw), estimated: true }, provider: t.provider, model: t.model };
      });
    },
    async embed(texts) {
      const t = target('embed'); if (!t || !texts.length || !PROVIDERS[t.provider]!.embed) return null;
      return PROVIDERS[t.provider]!.embed!(t, post, texts);
    },
  };
}

/** 本番で鍵が入っていないとき：見本の返事は出さず、はっきりエラーにする */
export function missingAi(): Ai {
  const fail = (): never => { throw new AiError('AI_KEY_MISSING', 'AI の設定（キー）が まだ入っていません。提供元に知らせてください。'); };
  return { name: 'none', real: false, sample: false, async chatStream() { return fail(); }, async json() { return fail(); }, async embed() { return null; } };
}

/** キーがないときの見本の AI。決まった形で答える（デモと自動テスト用）。 */
export function fakeAi(): Ai {
  return {
    name: 'fake', real: false, sample: true,
    async chatStream(messages, onDelta) {
      const sys = messages.find((m) => m.role === 'system')?.content ?? '';
      const q = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const text = fakeAnswer(sys, q);
      for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) { onDelta(piece); await new Promise((r) => setTimeout(r, 8)); }
      return { text, usage: { in: est(sys + q), out: est(text) }, provider: 'sample', model: 'sample' };
    },
    async json(messages) {
      const u = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const memo = /【入力メモ】\n([\s\S]*?)\n【/.exec(u)?.[1]?.trim() ?? '';
      const targets = [...u.matchAll(/^- ([A-Za-z_0-9]+)（([^）]*)）(.*)$/gm)].map((m) => ({ key: m[1]!, label: m[2]!, rest: m[3]! }));
      const sents = memo.split(/(?<=[。！？\n])/).map((s) => s.trim()).filter(Boolean).map((s) => (/[。！？]$/.test(s) ? s : s + '。'));
      const RULES: [RegExp, RegExp][] = [[/活動|内容|あそび|遊び/, /午前|午後|園庭|散歩|あそ|遊|拾|製作|絵本|体操|プール|公園/], [/子ども|様子|姿|援助|配慮/, /「|言っ|楽しん|喜ん|泣|笑|友だち|けんか/],
        [/健康|安全|食事|午睡|生活/, /給食|午睡|けが|体調|熱|食べ|眠|おやつ|排泄/], [/連絡|引き継|保護者/, /連絡|引き継|保護者|お迎え|おたより/], [/ねらい|目標/, /ねらい|目標/], [/評価|反省|ふりかえり|考察/, /反省|次は|明日は|今後|課題/]];
      const fields: Record<string, string> = {}; const used = new Set<number>();
      for (const t of targets) {
        const choose = /選ぶ：(.+)$/.exec(t.rest)?.[1]?.split('／') ?? null;
        if (choose) { const c = choose.find((x) => memo.includes(x)); if (c) fields[t.key] = c; continue; }
        if (/数字だけ/.test(t.rest)) { const core = t.label.replace(/[（(].*$/, '').replace(/(数|人数|者数)$/, ''); const m = core ? new RegExp(core + '[^0-9０-９。\n]{0,6}([0-9０-９]+)').exec(memo) : null; if (m) fields[t.key] = m[1]!.normalize('NFKC'); continue; }
        const rule = RULES.find(([l]) => l.test(t.label)); if (!rule) { fields[t.key] = ''; continue; }
        const hit = sents.map((s, i) => ({ s, i })).filter(({ s, i }) => !used.has(i) && rule[1].test(s) && !/^(天気|出席|欠席)/.test(s));
        hit.forEach(({ i }) => used.add(i)); fields[t.key] = hit.map(({ s }) => s).join('');
      }
      return { data: { fields, unsure: [] }, usage: { in: est(u), out: est(JSON.stringify(fields)) }, provider: 'sample', model: 'sample' };
    },
    async embed() { return null; },
  };
}
function fakeAnswer(sys: string, q: string): string {
  const srcs = [...sys.matchAll(/\[(\d+)\] 資料「([^」]+)」（([^）]*)）\n([\s\S]*?)(?=\n\[\d+\] 資料「|\n=== 資料ここまで|$)/g)].map((m) => ({ n: m[1]!, title: m[2]!, loc: m[3]!, body: m[4]!.trim() }));
  const head = '（これは見本の返事です。AI のキーを設定すると、本物の AI が答えます）\n\n';
  if (/雨|室内|あそび|遊び|アイデア/.test(q)) return head + playIdeas(sys, q);
  // 「おたのしみ会」のような ひらがなの行事名や、かぎかっこで囲んだ名前も、さがす言葉にする
  const named = [...q.matchAll(/「([^」]{2,40})」/g)].flatMap((m) => [m[1]!, m[1]!.replace(/[（(].*$/, '')]).filter((w) => w.length >= 2);
  const words = [...new Set([...named, ...(q.match(/[一-龠々]{2,}|[ァ-ヶー]{2,}|[ぁ-んー]{3,}[一-龠々]{1,3}/g) ?? [])])].filter((w) => !/^(今年度|今年|担当|場合|方法|対応|準備|手順|資料)$/.test(w));
  const rows = srcs.flatMap((s) => s.body.split('\n').map((l) => ({ n: s.n, line: l.trim() })).filter((r) => r.line));
  const df = (w: string) => rows.filter((r) => r.line.includes(w)).length || 1;
  const scored = rows.map((r) => ({ ...r, score: words.reduce((a, w) => a + (r.line.includes(w) ? 1 / df(w) + 0.01 : 0), 0) })).filter((r) => r.score > 0);
  if (scored.length) {
    const best = Math.max(...scored.map((r) => r.score));
    const top = scored.filter((r) => r.score >= best * 0.5).slice(0, 6);
    const fmt = (l: string) => l.replace(/(^|｜)[^｜:：]+[:：]\s*（記載なし）/g, '').replace(/^｜/, '').replace(/｜/g, '、').slice(0, 160);
    let t = head + '【資料で確認できたこと】\n' + top.map((r) => `・${fmt(r.line)} [${r.n}]`).join('\n');
    if (/担当|だれ|誰/.test(q)) {
      const miss = top.filter((r) => /担当[:：]\s*（記載なし）/.test(r.line)).map((r) => (/(?:^|｜)日[:：]\s*([^｜]+)/.exec(r.line)?.[1] ?? '').trim());
      if (miss.length) t += '\n\n【資料では確認できなかったこと】\n' + miss.map((d) => `・${d ? d + 'の' : ''}担当者は、資料からは確認できませんでした。`).join('\n') + '\n\n園長・主任に確かめてください。';
      else if (!top.some((r) => /担当/.test(r.line))) t += '\n\n【資料では確認できなかったこと】\n・担当者は、資料からは確認できませんでした。園長・主任に確かめてください。';
    }
    return t;
  }
  return head + '登録されている資料からは確認できませんでした。\n\n一般的には、子どもの様子をよく見て、園の決まりに沿って主任・園長に相談しながら進めるのがおすすめです。';
}

/** 見本の返事：あそびのアイデア。質問や担当クラスから、年齢と人数を読み取って合わせる。 */
function playIdeas(sys: string, q: string): string {
  const parse = (line: string) => line.trim().startsWith('（') ? [] : [...line.matchAll(/([^、（）]+)（([^）]*)）|([^、（）]+)/g)].map((m) => { const d = m[2] ?? ''; return { name: (m[1] ?? m[3] ?? '').trim(), age: /(\d)\s*歳/.exec(d)?.[1] ?? '', n: Number(/(\d+)\s*人/.exec(d)?.[1] ?? 0) }; }).filter((c) => c.name && !c.name.startsWith('（'));
  const mine = parse(/担当クラス：([^\n]*)/.exec(sys)?.[1] ?? ''); const all = parse(/園のクラス：([^\n]*)/.exec(sys)?.[1] ?? '');
  const t = q.normalize('NFKC'); const qAge = /(\d)\s*歳/.exec(t)?.[1] ?? ''; const qN = Number(/(\d{1,3})\s*人/.exec(t)?.[1] ?? 0);
  const named = [...all, ...mine].find((c) => t.includes(c.name));
  const pick = named ?? (qAge ? [...mine, ...all].find((c) => c.age === qAge) ?? null : mine[0] ?? null);
  const age = qAge || pick?.age || ''; const n = qN || (pick && (!qAge || pick.age === qAge) ? pick.n : 0);
  const who = [pick && (!qAge || pick.age === qAge) ? pick.name : '', [age ? `${age}歳児` : '', n ? `${n}人` : ''].filter(Boolean).join('・')].filter(Boolean);
  const lead = who.length ? `${who[0]}${who[1] ? (who.length > 1 && who[0] !== who[1] ? `（${who[1]}）` : '') : ''}に合わせた、室内でできる あそびのアイデアです。` : '室内でできる あそびのアイデアです（3〜5歳児を想定しました。年齢や人数を教えてもらえると、もっと合わせられます）。';
  const groups = n > 10 ? Math.ceil(n / 6) : 1; const per = n ? Math.ceil(n / groups) : 0;
  const split = n ? (groups > 1 ? `${n}人なので、${groups}つのグループ（${per}人くらいずつ）に分けると、待つ時間が短くなります。` : `${n}人なので、みんなで いっしょに楽しめます。`) : '';
  const a = Number(age || 3);
  const ideas: [string, string, string, string][] = a <= 1
    ? [['ふれあいあそび', '保育者とのやりとりを楽しむ', '手あそびの歌、やわらかいマット', 'ひざの上でゆらゆら → 「いない いない ばあ」 → くすぐりあそび'],
      ['感触あそび', 'さわった感じのちがいを楽しむ', `ふわふわの布、プチプチのシート、ぬれてもよい敷物${n ? `（布は ${n} 枚あると取り合いになりません）` : ''}`, 'さわる → にぎる → ひっぱる。口に入れても安全な物だけを出す'],
      ['トンネルくぐり', 'はいはい・よちよちで体を動かす', 'マットのお山、段ボールのトンネル', '保育者が出口で名前を呼んで迎える']]
    : a === 2
      ? [['新聞紙びりびり', '指先を使い、音と感触を楽しむ', `新聞紙${n ? `（1人 2 枚として ${n * 2} 枚）` : ''}、大きなポリ袋`, 'やぶる → 雨のように降らせる → 袋に集めて大きなボールにする'],
        ['マットのお山のぼり', 'のぼる・すべるで全身を動かす', 'マット、巧技台（低め）', '1 方向に進む道を作り、順番を待つ場所に目印を置く'],
        ['まねっこあそび', '保育者や友だちのまねを楽しむ', 'なし（音楽があるとよい）', 'うさぎ・ぞう・かえる になって歩く → 止まる → ねむる']]
      : a === 3
        ? [['新聞紙あそび', 'ちぎる・丸める感触を楽しみ、友だちと同じあそびを味わう', `新聞紙${n ? `（1人 2 枚として ${n * 2} 枚）` : ''}、大きなポリ袋`, 'ちぎる → 雨のように降らせる → 袋に集めて大きなボールにする'],
          ['サーキットあそび', '体をたっぷり動かす', 'マット、巧技台、トンネル', `くぐる・のぼる・とぶ を順番に。${groups > 1 ? `${groups}つのグループで、コースと見るところを交代する` : '待つ場所に目印を置く'}`],
          ['まねっこリズム', '音楽に合わせて表現を楽しむ', 'ピアノか音源', '動物になりきって歩く・止まる・ねむる']]
        : [['新聞紙でつくる', '友だちと考えを出し合って作る', `新聞紙${n ? `（1人 3 枚として ${n * 3} 枚）` : ''}、テープ`, `${groups > 1 ? `${groups}つのグループで` : 'みんなで'}「いちばん高いタワー」を作る → 見せ合う`],
          ['室内サーキット', 'ルールを守って体を動かす', 'マット、巧技台、フープ、平均台', '子どもとコースを考える。タイムではなく「できたこと」を伝え合う'],
          ['ジェスチャーゲーム', '体で表し、当てっこを楽しむ', 'お題カード', `${groups > 1 ? 'グループごとに' : '順番に'}お題を演じ、ほかの子が当てる`]];
  return `${lead}\n\n${ideas.map(([title, aim, prep, how], i) => `${i + 1}. **${title}**\n・ねらい：${aim}\n・準備：${prep}\n・進め方：${how}`).join('\n\n')}\n\n気をつけること：${split}ぶつからない広さをとり、${a <= 2 ? '1 つ 10 分くらい' : '1 つ 15〜20 分'}を目安に切りかえます。`;
}
