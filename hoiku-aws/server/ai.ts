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
