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
      return { data: { fields, unsure: [] }, usage: { in: est(u), out: est(JSON.stringify(fields)) } };
    },
    async embed() { return null; },
  };
}
function fakeAnswer(sys: string, q: string): string {
  const srcs = [...sys.matchAll(/\[(\d+)\] 資料「([^」]+)」（([^）]*)）\n([\s\S]*?)(?=\n\[\d+\] 資料「|\n=== 資料ここまで|$)/g)].map((m) => ({ n: m[1]!, title: m[2]!, loc: m[3]!, body: m[4]!.trim() }));
  const head = '（これは見本の返事です。AI のキーを設定すると、本物の AI が答えます）\n\n';
  const cls = /担当クラス：([^\n]+)/.exec(sys)?.[1]?.trim() ?? '';
  if (/雨|室内|あそび|遊び|アイデア/.test(q)) {
    return head + `${cls && !cls.startsWith('（') ? `${cls}に合わせた、` : ''}室内でできる あそびのアイデアです。\n\n1. **新聞紙あそび**\n・ねらい：ちぎる・丸める感触を楽しむ\n・準備：新聞紙、大きなポリ袋\n・進め方：ちぎる → 雨のように降らせる → 袋に集めて大きなボールにする\n\n2. **サーキットあそび**\n・ねらい：体をたっぷり動かす\n・準備：マット、巧技台、トンネル\n・進め方：くぐる・のぼる・とぶ を順番に。待つ場所に目印を置く\n\n3. **まねっこリズム**\n・ねらい：音楽に合わせて表現を楽しむ\n・進め方：動物になりきって歩く・止まる・ねむる\n\n気をつけること：ぶつからない広さをとり、1 つ 15〜20 分を目安に切りかえます。`;
  }
  const words = [...new Set(q.match(/[一-龠々]{2,}|[ァ-ヶー]{2,}/g) ?? [])].filter((w) => !/^(今年度|今年|担当|場合|方法|対応)$/.test(w));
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
