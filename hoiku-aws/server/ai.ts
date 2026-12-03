// AI の入口。本物（OpenAI 互換の HTTP）と、キーなしで動く見本（fake）。モデル名は環境変数で渡す（コードに一覧を持たない）。
export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string }
export interface Usage { in: number; out: number }
export interface Ai {
  name: string;
  real: boolean;
  chatStream(messages: ChatMsg[], onDelta: (t: string) => void, signal?: AbortSignal): Promise<{ text: string; usage: Usage }>;
  json(messages: ChatMsg[]): Promise<{ data: any; usage: Usage }>;
  embed(texts: string[]): Promise<number[][] | null>;
}
export class AiError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

const est = (s: string) => Math.ceil(s.length / 1.5);

export function makeAi(env: NodeJS.ProcessEnv = process.env): Ai {
  const key = env.OPENAI_API_KEY; const model = env.AI_MODEL_CHAT;
  if (!key || !model) return fakeAi();
  const base = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const fast = env.AI_MODEL_FAST || model; const embedModel = env.AI_MODEL_EMBED || '';
  const call = async (path: string, body: unknown, signal?: AbortSignal): Promise<Response> => {
    for (let i = 0; ; i++) {
      let res: Response;
      try { res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(120_000) }); }
      catch (e) { if (i < 1 && !signal?.aborted) continue; throw new AiError('AI_NETWORK', 'AI につながりませんでした。少し待ってから、もう一度ためしてください。'); }
      if (res.ok) return res;
      const text = await res.text().catch(() => '');
      if ((res.status === 429 || res.status >= 500) && i < 2 && !/insufficient_quota/.test(text)) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); continue; }
      if (res.status === 401) throw new AiError('AI_KEY', 'AI の設定（キー）が正しくありません。提供元に知らせてください。');
      if (res.status === 404 || /model/.test(text) && res.status === 400) throw new AiError('AI_MODEL', 'AI の設定（モデル名）が正しくありません。提供元に知らせてください。');
      if (res.status === 429) throw new AiError('AI_BUSY', 'いま AI がこみあっています。少し待ってから、もう一度ためしてください。');
      throw new AiError('AI_FAILED', 'AI から答えを受け取れませんでした。もう一度ためしてください。');
    }
  };
  return {
    name: 'openai', real: true,
    async chatStream(messages, onDelta, signal) {
      const res = await call('/chat/completions', { model, messages, stream: true, stream_options: { include_usage: true } }, signal);
      let text = ''; let usage: Usage | null = null; let buf = '';
      const dec = new TextDecoder();
      for await (const part of res.body as any as AsyncIterable<Uint8Array>) {
        buf += dec.decode(part, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const d = line.slice(5).trim(); if (d === '[DONE]') continue;
          try {
            const j = JSON.parse(d);
            const t = j.choices?.[0]?.delta?.content; if (t) { text += t; onDelta(t); }
            if (j.usage) usage = { in: j.usage.prompt_tokens ?? 0, out: j.usage.completion_tokens ?? 0 };
          } catch { /* 途中で切れた行は読みとばす */ }
        }
      }
      if (!text.trim()) throw new AiError('AI_EMPTY', 'AI から答えを受け取れませんでした。もう一度ためしてください。');
      return { text, usage: usage ?? { in: est(messages.map((m) => m.content).join('')), out: est(text) } };
    },
    async json(messages) {
      const res = await call('/chat/completions', { model: fast, messages, response_format: { type: 'json_object' } });
      const j: any = await res.json(); const raw: string = j.choices?.[0]?.message?.content ?? '';
      let data: any;
      try { data = JSON.parse(raw); } catch { const m = /\{[\s\S]*\}/.exec(raw); try { data = m ? JSON.parse(m[0]) : null; } catch { data = null; } }
      if (!data) throw new AiError('AI_EMPTY', 'AI の答えを読み取れませんでした。もう一度ためしてください。');
      return { data, usage: { in: j.usage?.prompt_tokens ?? 0, out: j.usage?.completion_tokens ?? 0 } };
    },
    async embed(texts) {
      if (!embedModel || !texts.length) return null;
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 64) {
        const res = await call('/embeddings', { model: embedModel, input: texts.slice(i, i + 64).map((t) => t.slice(0, 6000)) });
        const j: any = await res.json(); for (const d of j.data) out.push(d.embedding);
      }
      return out;
    },
  };
}

/** キーがないときの見本の AI。決まった形で答える（デモと自動テスト用）。 */
export function fakeAi(): Ai {
  return {
    name: 'fake', real: false,
    async chatStream(messages, onDelta) {
      const sys = messages.find((m) => m.role === 'system')?.content ?? '';
      const q = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const text = fakeAnswer(sys, q);
      for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) { onDelta(piece); await new Promise((r) => setTimeout(r, 8)); }
      return { text, usage: { in: est(sys + q), out: est(text) } };
    },
    async json(messages) {
      const u = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const memo = /【入力メモ】\n([\s\S]*?)\n【/.exec(u)?.[1]?.trim() ?? '';
      const keys = [...u.matchAll(/^- ([a-z_0-9]+)（/gm)].map((m) => m[1]!);
      const sents = memo.split(/(?<=[。！？\n])/).map((s) => s.trim()).filter(Boolean).map((s) => (/[。！？]$/.test(s) ? s : s + '。'));
      const fields: Record<string, string> = {};
      keys.forEach((k, i) => { fields[k] = keys.length === 1 ? sents.join('') : sents.filter((_, j) => j % keys.length === i).join('') || ''; });
      return { data: { fields, unsure: [] }, usage: { in: est(u), out: est(JSON.stringify(fields)) } };
    },
    async embed() { return null; },
  };
}
function fakeAnswer(sys: string, q: string): string {
  const srcs = [...sys.matchAll(/\[(\d+)\] 資料「([^」]+)」（([^）]*)）\n([\s\S]*?)(?=\n\[\d+\] 資料「|\n=== 資料ここまで|$)/g)].map((m) => ({ n: m[1]!, title: m[2]!, loc: m[3]!, body: m[4]!.trim() }));
  const head = '（これは見本の返事です。AI のキーを設定すると、本物の AI が答えます）\n\n';
  if (srcs.length) {
    const words = (q.match(/[一-龠々]{2,}|[ァ-ヶー]{2,}/g) ?? []);
    const pick = (s: { body: string }) => s.body.split(/\n|｜/).filter((l) => words.some((w) => l.includes(w))).slice(0, 3).join('／') || s.body.slice(0, 80);
    const top = srcs.slice(0, 2);
    let t = head + '【資料で確認できたこと】\n' + top.map((s) => `・${pick(s)} [${s.n}]`).join('\n');
    if (/担当|だれ|誰/.test(q) && !top.some((s) => /担当/.test(pick(s)))) t += '\n\n【資料では確認できなかったこと】\n・担当者は、資料からは確認できませんでした。';
    return t;
  }
  if (/雨|室内|あそび|遊び/.test(q)) return head + '室内でできる遊びのアイデアです。\n\n1. **新聞紙あそび**：ちぎる・丸める・まとめて大きなボールに。\n2. **サーキットあそび**：マットや巧技台を並べて、くぐる・のぼる・とぶ。\n3. **まねっこリズム**：動物になりきって音楽に合わせて動く。\n\nクラスの人数や子どもの様子に合わせて、時間は15〜20分ずつが目安です。';
  return head + 'ご相談ありがとうございます。園の資料には、関係する記載が見つかりませんでした。一般的には、子どもの様子をよく見て、園の決まりに沿って主任・園長に相談しながら進めるのがおすすめです。';
}
