/**
 * ほいくAI 開発用：OpenAI と Gemini の「きびしい」偽物
 * 本物の API と同じように、モデルのなかまごとに受け付けない指定は 400 で返し、
 * キーの違い・モデルが見つからない・混み合いなども再現できます（state.fake.faults）。
 * （本番では使いません。gas-mock.js の UrlFetchApp から呼ばれます）
 *
 * 書類の下書きの決まった答え（v6・spec 6.1）
 *  - 日誌の出欠は「在籍12名／出席11名／欠席1名（要確認：欠席の理由）」（要確認の印つき）
 *  - 週案の表（水曜の準備・配慮）と、行事の書類の表（1行目の担当）にも要確認の印を1つずつ入れる
 *  - state.fake.draft：下書きの答えを差しかえる（オブジェクトなら fields などを上書き、関数なら (プロンプト, いつもの答え) → 答え）
 *  - 文章を整える（ai.refine）：元の文の「（要確認：…）」は【要確認：…】にして返す。state.fake.refineMarker なら最後に【要確認】を足す
 * AIの会社に送ったもの：state.aiCalls（送った形のまま）と state.aiSent（文章とファイルの部分 { provider, model, kind, text, files }）
 */
'use strict';
const crypto = require('crypto');

/* ---------- OpenAI のモデル（なかまごとの受け付ける指定） ---------- */
const O_EFFORTS = {
  noneless: ['low', 'medium', 'high', 'xhigh', 'max'],
  none: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  g5x: ['none', 'low', 'medium', 'high', 'xhigh'],
  g5: ['minimal', 'low', 'medium', 'high'],
  o: ['low', 'medium', 'high'],
  chat: null
};
const O_MODELS = {
  'gpt-6.2-astra': 'noneless', 'gpt-6.2-sol': 'noneless', 'gpt-6.1-sol': 'noneless', 'gpt-6-astra': 'noneless',
  'gpt-6.1-terra': 'none', 'gpt-6-sol': 'none', 'gpt-6-luna': 'none',
  'gpt-5.6-sol': 'g5x', 'gpt-5.6-terra': 'g5x', 'gpt-5.6-luna': 'g5x', 'gpt-5.5': 'g5x', 'gpt-5.4': 'g5x', 'gpt-5.4-mini': 'g5x',
  'gpt-5.4-nano': 'g5x', 'gpt-5.2': 'g5x', 'gpt-5.1': 'g5x',
  'gpt-5': 'g5', 'gpt-5-mini': 'g5', 'gpt-5-nano': 'g5', 'o3': 'o',
  'gpt-4.1': 'chat', 'gpt-4.1-mini': 'chat', 'gpt-4o': 'chat', 'gpt-4o-mini': 'chat',
  'gpt-6.3-nova': 'noneless'   // 「これから出る」モデル（一覧の取得の確認用）
};
const O_TRANSCRIBE = { 'gpt-transcribe': 'new', 'gpt-4o-transcribe': 'old', 'gpt-4o-mini-transcribe': 'old', 'whisper-1': 'old' };
const O_SHUTDOWN = { 'gpt-5': '2026-12-11', 'gpt-5-mini': '2026-12-11', 'gpt-5-nano': '2026-12-11', 'o3': '2026-12-11', 'gpt-4.1': '2027-01-14', 'gpt-4o-mini': '2027-01-14', 'whisper-1': '2027-02-26' };

/* ---------- Gemini のモデル ---------- */
const G_MODELS = {
  'gemini-3.8-flash': { levels: ['low', 'medium', 'high'] },
  'gemini-3.5-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'] },
  'gemini-4-hydrogen': { levels: ['low', 'medium', 'high', 'xhigh'] },
  'gemini-4-neon': { levels: ['low', 'medium', 'high', 'xhigh'], paid: true },
  'gemini-4-carbon': { levels: ['low', 'medium', 'high'], paid: true },
  'gemini-4-argon': { levels: ['low', 'medium', 'high'], paid: true },
  'gemini-3.6-flash': { levels: ['minimal', 'low', 'medium', 'high'] },
  'gemini-3.1-pro-preview': { levels: ['low', 'medium', 'high'], paid: true },
  'gemini-3.1-flash-lite': { levels: ['minimal', 'low', 'medium', 'high'] },
  'gemini-2.5-flash-lite': { budget: [0, 24576] },
  'gemini-2.5-flash': { budget: [0, 24576] },
  'gemini-2.5-pro': { budget: [128, 32768] },
  'gemini-flash-latest': { alias: 'gemini-3.8-flash' },
  'gemini-flash-lite-latest': { alias: 'gemini-3.5-flash-lite' },
  'gemini-4.1-helium': { levels: ['low', 'medium', 'high'] }   // 「これから出る」モデル
};
const G_MIMES = /^(image\/(png|jpeg|webp|heic|heif)|application\/pdf|audio\/(mp4|m4a|webm|ogg|mpeg|mp3|wav|flac|aac|aiff)|text\/plain)$/;

function createFakeAi(state, BlobClass) {
  state.fake = state.fake || { faults: [], goneModels: [], geminiFreeTier: false };
  state.aiLog = state.aiLog || [];
  state.aiSent = state.aiSent || [];
  const files = {};

  function resp(code, body, headers) {
    const t = typeof body === 'string' ? body : JSON.stringify(body);
    const h = Object.assign({ 'Content-Type': 'application/json; charset=UTF-8' }, headers || {});
    return { getResponseCode: () => code, getContentText: () => t, getHeaders: () => Object.assign({}, h), getAllHeaders: () => Object.assign({}, h) };
  }
  const oerr = (code, message, type, ecode, param) => resp(code, { error: { message, type: type || 'invalid_request_error', param: param === undefined ? null : param, code: ecode === undefined ? null : ecode } });
  const gerr = (code, status, message, details) => resp(code, { error: { code, message, status, details: details || [] } });
  const header = (o, name) => { const h = (o && o.headers) || {}; const k = Object.keys(h).find(x => x.toLowerCase() === name.toLowerCase()); return k ? h[k] : undefined; };

  /** 決めておいた失敗を返す（テスト用） */
  function fault(provider, url, model) {
    const i = state.fake.faults.findIndex(f => f.provider === provider && (!f.model || f.model === model) && (!f.url || f.url.test(url)));
    if (i < 0) return null;
    const f = state.fake.faults[i];
    f.times = (f.times || 1) - 1;
    if (f.times <= 0) state.fake.faults.splice(i, 1);
    if (f.elapse) state.clock = (state.clock || 0) + f.elapse;   // 本物で時間がかかった呼び出しのふり
    if (f.throw) throw new Error(f.throw);
    return resp(f.status, f.body, f.headers);
  }

  /* ---------- 答えの中身（前のモックと同じ） ---------- */
  function answer(system, turns, json) {
    const last = turns[turns.length - 1] || { text: '' };
    const text = last.text;
    if (json && /# 項目（この key で返す）/.test(text)) return JSON.stringify(fakeDraft(text));
    if (json && /入力アプリの「項目」と「印刷する枠」/.test(text)) return JSON.stringify(fakeTemplate(text));
    if (json && /一覧を取り出して/.test(text)) return JSON.stringify(fakeRows(text));
    if (/接続できました/.test(text)) return '接続できました';
    if (/要約してください/.test(text)) return '（テスト要約）' + text.split('---').pop().trim().slice(0, 60);
    if (/書き起こし/.test(text)) return '（テスト）写真から読み取った文字：12月の行事予定　3日 避難訓練／10日 発表会／24日 クリスマス会';
    if (/ヒヤリハット・事故報告/.test(text)) return '## 全体の傾向\n・園庭と午睡中の報告が多い\n・10〜11時台に集中\n\n## 対策\n・園庭の遊具点検を朝の当番に組み込む\n・午睡チェック表を5分ごとに\n\n## 研修テーマ\n・「見守りの立ち位置」ロールプレイ';
    if (/相談にのる/.test(system)) {
      return '**まずはこう声をかけてみてください**\n・「たたきたくなるくらい、いやだったんだね」と気持ちを受け止める\n・「でも、たたくと○○ちゃんが痛いよ。『かして』って言ってみよう」と代わりの言葉を伝える\n\n**理由**\n2歳ごろは気持ちを言葉にするのがまだ難しく、手が先に出やすい時期です。\n\n（テスト応答・やり取り' + turns.filter(m => m.role === 'user').length + '回目）\n相談内容：' + text.slice(0, 40);
    }
    const src = text.split('---').pop().trim();
    if (/翻訳/.test(text)) return refined('[English (test)] ' + src.slice(0, 200));
    if (/やさしい日本語/.test(text)) return refined('みなさま\n' + src.slice(0, 120) + '\n（やさしい にほんご：テスト）');
    if (/字以内/.test(text)) return refined(src.slice(0, 40) + '（短くしました）');
    return refined(src.replace(/。/g, '。\n').trim() + '（整えました）');
  }
  /** 整えた文：AIが印の形を変えてしまう（「（要確認：…）」→【要確認：…】）のを再現する */
  function refined(out) {
    out = out.replace(/（要確認(：[^）]*)?）/g, '【要確認$1】');
    if (state.fake.refineMarker) out += '【要確認】';
    return out;
  }
  const TRANSCRIPT = '今日は園庭で砂遊びをしました。はなちゃんが初めてスコップで山を作れて、とても嬉しそうでした。';

  function fakeDraft(text) {
    const input = ((/# 保育者が話した・書いた内容\n([\s\S]*?)(\n# |$)/.exec(text) || [])[1] || '').trim();
    const sentences = input.split(/[。\n]/).map(s => s.trim()).filter(Boolean);
    const dateIso = (/（(\d{4}-\d{2}-\d{2})）/.exec(text) || [])[1] || '';
    const fields = {};
    let n = 0;
    const lines = text.split('\n').filter(l => /^- key: "/.test(l));
    lines.forEach(l => {
      const key = /key: "([^"]+)"/.exec(l)[1];
      const label = (/名前: ([^／]+)/.exec(l) || [])[1].trim();
      if (/形式: 日付/.test(l)) { fields[key] = dateIso; return; }
      if (/形式: 日時/.test(l)) { fields[key] = dateIso + 'T10:30'; return; }
      if (/形式: 年月/.test(l)) { fields[key] = dateIso.slice(0, 7); return; }
      if (/形式: 次のどれか/.test(l)) { fields[key] = (/（([^）]+)）/.exec(l.split('形式:')[1]) || [])[1].split('、')[0]; return; }
      if (/形式: 表/.test(l)) {
        const rows = (/行は「([^」]+)」/.exec(l) || [])[1];
        const cols = (/\{([^}]+)\}/.exec(l) || [])[1].split(',').map(s => /"([^"]+)"/.exec(s)[1]).filter(k => k !== 'row');
        const list = rows ? rows.split('・') : ['', ''];
        fields[key] = list.map((r, i) => { const o = {}; if (r) o.row = r; cols.forEach((c, j) => { o[c] = (sentences[(n + i + j) % Math.max(sentences.length, 1)] || label); }); return o; });
        // 週案（水曜の準備・配慮）と行事の書類（1行目の担当）の表に、要確認の印を1つ
        const mark = key === 'days' ? { row: 2, col: 'note', text: '（要確認：雨の日の代案）' } : key === 'program' ? { row: 0, col: 'staff', text: '（要確認：担当）' } : null;
        if (mark && fields[key][mark.row]) {
          const col = cols.indexOf(mark.col) >= 0 ? mark.col : cols[0];
          fields[key][mark.row][col] = String(fields[key][mark.row][col] || '') + mark.text;
        }
        n++;
        return;
      }
      if (key === 'attendance') { fields[key] = '在籍12名／出席11名／欠席1名（要確認：欠席の理由）'; return; }
      if (/形式: 1行/.test(l)) { fields[key] = sentences[n % Math.max(sentences.length, 1)] ? sentences[n++ % sentences.length].slice(0, 20) : ''; return; }
      const s = sentences.length ? sentences[n++ % sentences.length] : '';
      fields[key] = s ? `${s}。（${label}についてのAIの下書き）` : '';
    });
    const base = { fields, title: '', missing: ['欠席の理由（要確認）'], note: 'テスト用のAIが作った下書きです。' };
    const ov = state.fake.draft;
    if (typeof ov === 'function') return ov(text, base);
    if (ov && typeof ov === 'object') return Object.assign({}, base, ov, { fields: Object.assign({}, base.fields, ov.fields || {}) });
    return base;
  }
  function fakeTemplate(text) {
    const keys = text.split('\n').filter(l => /^- key: /.test(l)).map(l => ({ key: /key: (\w+)/.exec(l)[1], label: /名前: ([^/]+)/.exec(l)[1].trim(), type: /形式: (\w+)/.exec(l)[1] }));
    const fields = keys.map(k => ({ key: k.key, label: k.label + '（読み取り）', type: k.type }));
    fields.push({ key: 'song', label: '今週の歌', type: 'text' });
    const boxes = fields.map((f, i) => ({ field: f.key, row: null, col: null, x: 5 + (i % 2) * 48, y: 6 + Math.floor(i / 2) * 11, w: 45, h: 9 }));
    return { name: '読み取った書式（テスト）', fields, boxes, notes: 'テスト用の読み取り結果です。' };
  }
  function fakeRows(text) {
    const src = text.split('---').pop().trim().split('\n').filter(Boolean);
    if (/「園児」/.test(text)) return { rows: src.map(l => { const p = l.split(/\s+/); return { name: (p[0] || '') + ' ' + (p[1] || ''), kana: '', nickname: p[2] || '', className: p[3] || '' }; }), notes: '' };
    if (/「職員」/.test(text)) return { rows: src.map(l => { const p = l.split(/\s+/); return { name: p[0], email: p[1], role: p[2] || '保育者', className: p[3] || '' }; }), notes: '' };
    return { rows: src.map(l => { const p = l.split(/\s+/); return { name: p[0], age: p[1] || '', count: (p[2] || '').replace(/\D/g, ''), teachers: p[3] || '' }; }), notes: '' };
  }

  /* ---------- AIに送ったもの（文章とファイル）を残す ---------- */
  function fileOf(mime, name, buf) {
    return { mime: String(mime || ''), name: String(name || ''), size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
  }
  function fromDataUrl(url, name) {
    const m = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/.exec(String(url || ''));
    return m ? fileOf(m[1], name, Buffer.from(m[2], 'base64')) : fileOf('', name, Buffer.alloc(0));
  }
  function sent(provider, model, kind, text, fileList) {
    state.aiSent.push({ provider, model: model || '', kind, text: String(text || ''), files: fileList || [], at: Date.now() + (state.clock || 0) });
  }
  function recordOpenai(model, messages) {
    const texts = [], fl = [];
    (Array.isArray(messages) ? messages : []).forEach(m => {
      if (typeof m.content === 'string') texts.push(m.content);
      else if (Array.isArray(m.content)) m.content.forEach(p => {
        if (p && p.type === 'text') texts.push(String(p.text));
        else if (p && p.type === 'image_url') fl.push(fromDataUrl(p.image_url && p.image_url.url, ''));
        else if (p && p.type === 'file') fl.push(fromDataUrl(p.file && p.file.file_data, p.file && p.file.filename));
      });
    });
    sent('openai', model, 'chat', texts.join('\n'), fl);
  }
  function recordGemini(model, req) {
    const texts = [], fl = [];
    ((req.systemInstruction || {}).parts || []).forEach(p => { if (p && typeof p.text === 'string') texts.push(p.text); });
    (Array.isArray(req.contents) ? req.contents : []).forEach(c => (c.parts || []).forEach(p => {
      if (!p) return;
      if (typeof p.text === 'string') texts.push(p.text);
      else if (p.inlineData) fl.push(fileOf(p.inlineData.mimeType, '', Buffer.from(String(p.inlineData.data || ''), 'base64')));
      else if (p.fileData) fl.push({ mime: String(p.fileData.mimeType || ''), name: '', size: 0, sha256: '', uri: p.fileData.fileUri });
    }));
    sent('gemini', model, 'chat', texts.join('\n'), fl);
  }

  /* ---------- OpenAI ---------- */
  function openaiAuth(o) {
    const key = state.props.OPENAI_API_KEY;
    const auth = header(o, 'Authorization');
    if (!key || auth !== 'Bearer ' + key) {
      const shown = String(auth || '').replace(/^Bearer\s*/, '');
      return oerr(401, 'Incorrect API key provided: ' + (shown ? shown.slice(0, 3) + '****' + shown.slice(-4) : '(none)') + '. You can find your API key at https://platform.openai.com/account/api-keys.', 'invalid_request_error', 'invalid_api_key');
    }
    return null;
  }
  const gone = id => state.fake.goneModels.indexOf(id) >= 0;

  function openaiChat(url, o) {
    if (o.contentType !== 'application/json') return oerr(400, 'Content-Type must be application/json');
    const req = JSON.parse(o.payload);
    const model = req.model;
    state.aiCalls.push(Object.assign({ _provider: 'openai' }, req));
    recordOpenai(model, req.messages);
    const f = fault('openai', url, model); if (f) return f;
    const a = openaiAuth(o); if (a) return a;
    if (O_TRANSCRIBE[model]) return oerr(404, 'This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?', 'invalid_request_error', null, 'model');
    if (!(model in O_MODELS) || gone(model)) return oerr(404, `The model \`${model}\` does not exist or you do not have access to it.`, 'invalid_request_error', 'model_not_found');
    const fam = O_MODELS[model];
    const allowed = ['model', 'messages', 'max_completion_tokens', 'max_tokens', 'reasoning_effort', 'response_format', 'temperature', 'top_p', 'verbosity', 'store', 'seed', 'n', 'user'];
    const unknown = Object.keys(req).find(k => allowed.indexOf(k) < 0);
    if (unknown) return oerr(400, `Unrecognized request argument supplied: ${unknown}`);
    const reasoning = !!O_EFFORTS[fam];
    if (req.max_tokens !== undefined && reasoning) return oerr(400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", 'invalid_request_error', 'unsupported_parameter', 'max_tokens');
    if (req.reasoning_effort !== undefined) {
      if (!reasoning) return oerr(400, "Unsupported parameter: 'reasoning_effort' is not supported with this model.", 'invalid_request_error', 'unsupported_parameter', 'reasoning_effort');
      if (O_EFFORTS[fam].indexOf(req.reasoning_effort) < 0) return oerr(400, `Unsupported value: 'reasoning_effort' does not support '${req.reasoning_effort}' with this model. Supported values are: ${O_EFFORTS[fam].map(x => "'" + x + "'").join(', ')}.`, 'invalid_request_error', 'unsupported_value', 'reasoning_effort');
    }
    const effort = req.reasoning_effort || (reasoning ? (O_EFFORTS[fam].indexOf('none') === 0 && /^g5x$/.test(fam) ? 'none' : 'medium') : '');
    if ((req.temperature !== undefined || req.top_p !== undefined) && reasoning && effort !== 'none') return oerr(400, "Unsupported parameter: 'temperature' is not supported with this model.", 'invalid_request_error', 'unsupported_parameter', 'temperature');
    if (!Array.isArray(req.messages) || !req.messages.length) return oerr(400, "Invalid 'messages': empty array.", 'invalid_request_error', 'empty_array', 'messages');
    let system = '';
    const turns = [];
    for (let i = 0; i < req.messages.length; i++) {
      const m = req.messages[i];
      if (['system', 'developer', 'user', 'assistant'].indexOf(m.role) < 0) return oerr(400, `Invalid value: '${m.role}'. Supported values are: 'system', 'assistant', 'user', 'developer'.`, 'invalid_request_error', 'invalid_value', `messages[${i}].role`);
      let text = '';
      if (typeof m.content === 'string') text = m.content;
      else if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p.type === 'text' && typeof p.text === 'string') text += p.text + '\n';
          else if (p.type === 'image_url' && p.image_url && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(p.image_url.url || '') && ['low', 'high', 'auto', 'original', undefined].indexOf(p.image_url.detail) >= 0) { /* ok */ }
          else if (p.type === 'file' && p.file && p.file.filename && /^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(p.file.file_data || '')) { /* ok */ }
          else return oerr(400, `Invalid content part in messages[${i}]: ${JSON.stringify(p).slice(0, 80)}`, 'invalid_request_error', 'invalid_value', `messages[${i}].content`);
        }
      } else return oerr(400, `Invalid type for 'messages[${i}].content'`, 'invalid_request_error', 'invalid_type');
      if (m.role === 'system' || m.role === 'developer') system += text;
      else turns.push({ role: m.role, text });
    }
    const json = req.response_format && req.response_format.type === 'json_object';
    if (req.response_format && ['json_object', 'json_schema', 'text'].indexOf(req.response_format.type) < 0) return oerr(400, "Invalid value: 'response_format.type'", 'invalid_request_error', 'invalid_value', 'response_format.type');
    if (json && !/json/i.test(JSON.stringify(req.messages))) return oerr(400, "'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.", 'invalid_request_error', null, 'messages');
    const content = answer(system, turns, json);
    const prompt = Math.ceil(JSON.stringify(req.messages).length / 3);
    const reasoningTokens = reasoning && effort !== 'none' ? 64 : 0;
    const completion = Math.ceil(content.length / 2) + reasoningTokens;
    const limit = req.max_completion_tokens || req.max_tokens || 1e9;
    const cut = completion > limit;
    return resp(200, {
      id: 'chatcmpl-' + crypto.randomUUID().slice(0, 12), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
      choices: [{ index: 0, message: { role: 'assistant', content: cut ? (reasoningTokens >= limit ? '' : content.slice(0, limit)) : content, refusal: null }, finish_reason: cut ? 'length' : 'stop' }],
      usage: { prompt_tokens: prompt, completion_tokens: Math.min(completion, limit), total_tokens: prompt + Math.min(completion, limit), prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: reasoningTokens } }
    });
  }

  function openaiTranscribe(url, o) {
    const p = o.payload || {};
    state.aiCalls.push({ _provider: 'openai', _transcribe: true, model: p.model, fields: Object.keys(p).filter(k => k !== 'file'), prompt: p.prompt });
    sent('openai', p.model, 'transcribe', p.prompt || '', p.file && typeof p.file.getBytes === 'function' ? [fileOf(p.file.getContentType(), p.file.getName(), Buffer.from(p.file.getBytes().map(b => b & 255)))] : []);
    const f = fault('openai', url, p.model); if (f) return f;
    const a = openaiAuth(o); if (a) return a;
    if (o.contentType) return oerr(400, 'Could not parse multipart form');
    if (typeof p !== 'object' || !p.file || typeof p.file.getBytes !== 'function') return oerr(400, "Missing required parameter: 'file'.", 'invalid_request_error', null, 'file');
    if (!(p.model in O_TRANSCRIBE) || gone(p.model)) return oerr(404, `The model \`${p.model}\` does not exist or you do not have access to it.`, 'invalid_request_error', 'model_not_found');
    const ext = (/\.([a-z0-9]+)$/i.exec(p.file.getName()) || [])[1] || '';
    if (['flac', 'm4a', 'mp3', 'mp4', 'mpeg', 'mpga', 'oga', 'ogg', 'wav', 'webm'].indexOf(ext.toLowerCase()) < 0) return oerr(400, `Invalid file format. Supported formats: ['flac', 'm4a', 'mp3', 'mp4', 'mpeg', 'mpga', 'oga', 'ogg', 'wav', 'webm']`, 'invalid_request_error', null, 'file');
    if (p.file.getBytes().length > 25 * 1024 * 1024) return oerr(413, 'Maximum content size limit (26214400) exceeded.');
    const isNew = O_TRANSCRIBE[p.model] === 'new';
    if (isNew && p.language !== undefined) return oerr(400, "Unsupported parameter: 'language' is not supported with this model. Use 'languages' instead.", 'invalid_request_error', 'unsupported_parameter', 'language');
    if (!isNew && p['languages[]'] !== undefined) return oerr(400, "Unsupported parameter: 'languages' is not supported with this model.", 'invalid_request_error', 'unsupported_parameter', 'languages');
    if (isNew) return resp(200, { text: TRANSCRIPT, languages: ['ja'], usage: { type: 'duration', seconds: 12 } });
    return resp(200, { text: TRANSCRIPT, usage: { type: 'tokens', input_tokens: 200, output_tokens: 40, total_tokens: 240 } });
  }

  function openaiModels(url, o) {
    const f = fault('openai', url, ''); if (f) return f;
    const a = openaiAuth(o); if (a) return a;
    const m = /\/v1\/models\/([^/?]+)$/.exec(url);
    const all = Object.keys(O_MODELS).concat(Object.keys(O_TRANSCRIBE)).filter(id => !gone(id));
    const obj = id => ({ id, object: 'model', created: 1763337600, owned_by: 'system', shutdown_date: O_SHUTDOWN[id] || null });
    if (m) {
      const id = decodeURIComponent(m[1]);
      return all.indexOf(id) >= 0 ? resp(200, obj(id)) : oerr(404, `The model '${id}' does not exist`, 'invalid_request_error', 'model_not_found', 'model');
    }
    const extra = ['gpt-6.2-sol-2026-11-17', 'gpt-image-2', 'text-embedding-3-large', 'gpt-realtime-2', 'tts-1', 'gpt-5.5-pro', 'omni-moderation-latest', 'gpt-live-transcribe'];
    return resp(200, { object: 'list', data: all.concat(extra).map(obj) });
  }

  /* ---------- Gemini ---------- */
  function geminiAuth(o, url) {
    if (/[?&]key=/.test(url)) return gerr(400, 'INVALID_ARGUMENT', 'テスト用の偽物：キーはヘッダー（x-goog-api-key）で送ってください。');
    const key = state.props.GEMINI_API_KEY;
    const got = header(o, 'x-goog-api-key');
    if (!got) return gerr(403, 'PERMISSION_DENIED', "Method doesn't allow unregistered callers (callers without established identity). Please use API Key or other form of API consumer identity to call this API.");
    if (!key || got !== key) return gerr(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }]);
    return null;
  }
  const notFound = id => gerr(404, 'NOT_FOUND', `models/${id} is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.`);

  function geminiGenerate(url, o) {
    const id = decodeURIComponent(/\/models\/([^/:]+):generateContent/.exec(url)[1]);
    if (o.contentType !== 'application/json') return gerr(400, 'INVALID_ARGUMENT', 'Invalid JSON payload received.');
    const req = JSON.parse(o.payload);
    state.aiCalls.push(Object.assign({ _provider: 'gemini', _model: id }, req));
    recordGemini(id, req);
    const f = fault('gemini', url, id); if (f) return f;
    const a = geminiAuth(o, url); if (a) return a;
    let def = G_MODELS[id];
    if (!def || gone(id)) return notFound(id);
    const served = def.alias || id;
    if (def.alias) def = G_MODELS[def.alias];
    if (def.paid && state.fake.geminiFreeTier) return gerr(400, 'FAILED_PRECONDITION', 'Gemini API free tier is not available for this model. Please enable billing on your project to use it.');
    const top = ['contents', 'systemInstruction', 'generationConfig', 'safetySettings', 'tools', 'toolConfig', 'cachedContent'];
    const unknown = Object.keys(req).find(k => top.indexOf(k) < 0);
    if (unknown) return gerr(400, 'INVALID_ARGUMENT', `Invalid JSON payload received. Unknown name "${unknown}": Cannot find field.`);
    if (!Array.isArray(req.contents) || !req.contents.length) return gerr(400, 'INVALID_ARGUMENT', '* GenerateContentRequest.contents: contents is not specified');
    let system = '';
    if (req.systemInstruction) {
      if (!Array.isArray(req.systemInstruction.parts) || !req.systemInstruction.parts.every(p => typeof p.text === 'string')) return gerr(400, 'INVALID_ARGUMENT', '* GenerateContentRequest.system_instruction.parts: must have text');
      system = req.systemInstruction.parts.map(p => p.text).join('\n');
    }
    const turns = [];
    let audio = false;
    for (let i = 0; i < req.contents.length; i++) {
      const c = req.contents[i];
      if (c.role !== 'user' && c.role !== 'model') return gerr(400, 'INVALID_ARGUMENT', 'Please use a valid role: user, model.');
      if (!Array.isArray(c.parts) || !c.parts.length) return gerr(400, 'INVALID_ARGUMENT', `* GenerateContentRequest.contents[${i}].parts: contents.parts must not be empty.`);
      let text = '';
      for (const p of c.parts) {
        const kinds = ['text', 'inlineData', 'fileData'].filter(k => p[k] !== undefined);
        if (kinds.length !== 1) return gerr(400, 'INVALID_ARGUMENT', `Invalid JSON payload received. contents[${i}].parts must have exactly one of text, inlineData, fileData. Unknown name: ${Object.keys(p).join(',')}`);
        if (p.text !== undefined) text += p.text + '\n';
        if (p.inlineData) {
          const d = p.inlineData;
          if (!G_MIMES.test(d.mimeType || '')) return gerr(400, 'INVALID_ARGUMENT', `Unsupported MIME type: ${d.mimeType}`);
          if (typeof d.data !== 'string' || /^data:/.test(d.data) || !/^[A-Za-z0-9+/=]+$/.test(d.data)) return gerr(400, 'INVALID_ARGUMENT', "Invalid value at 'contents[" + i + "].parts.inline_data.data' (TYPE_BYTES), Base64 decoding failed");
          if (/^audio\//.test(d.mimeType)) audio = true;
        }
        if (p.fileData) {
          const fid = /\/files\/([^/?]+)$/.exec(p.fileData.fileUri || '');
          if (!fid || !files[fid[1]]) return gerr(400, 'INVALID_ARGUMENT', 'File not found or not ACTIVE.');
          if (/^audio\//.test(p.fileData.mimeType)) audio = true;
        }
      }
      turns.push({ role: c.role === 'model' ? 'assistant' : 'user', text });
    }
    const gc = req.generationConfig || {};
    const gcAllowed = ['maxOutputTokens', 'temperature', 'topP', 'topK', 'thinkingConfig', 'responseMimeType', 'responseJsonSchema', 'responseSchema', 'mediaResolution', 'candidateCount', 'stopSequences'];
    const gcUnknown = Object.keys(gc).find(k => gcAllowed.indexOf(k) < 0);
    if (gcUnknown) return gerr(400, 'INVALID_ARGUMENT', `Invalid JSON payload received. Unknown name "${gcUnknown}" at 'generation_config': Cannot find field.`);
    if (gc.maxOutputTokens !== undefined && (!Number.isInteger(gc.maxOutputTokens) || gc.maxOutputTokens < 1 || gc.maxOutputTokens > 65536)) return gerr(400, 'INVALID_ARGUMENT', 'The specified max_output_tokens is out of range [1, 65537).');
    if (gc.responseJsonSchema && gc.responseSchema) return gerr(400, 'INVALID_ARGUMENT', 'responseJsonSchema and responseSchema cannot both be set.');
    if (gc.responseMimeType !== undefined && ['text/plain', 'application/json', 'text/x.enum'].indexOf(gc.responseMimeType) < 0) return gerr(400, 'INVALID_ARGUMENT', `* GenerateContentRequest.generation_config.response_mime_type: allowed mimetypes are text/plain, application/json, text/x.enum.`);
    if (gc.mediaResolution !== undefined && ['MEDIA_RESOLUTION_LOW', 'MEDIA_RESOLUTION_MEDIUM', 'MEDIA_RESOLUTION_HIGH'].indexOf(gc.mediaResolution) < 0) return gerr(400, 'INVALID_ARGUMENT', "Invalid value at 'generation_config.media_resolution'");
    const tc = gc.thinkingConfig;
    if (tc) {
      const tcUnknown = Object.keys(tc).find(k => ['thinkingLevel', 'thinkingBudget', 'includeThoughts'].indexOf(k) < 0);
      if (tcUnknown) return gerr(400, 'INVALID_ARGUMENT', `Invalid JSON payload received. Unknown name "${tcUnknown}" at 'generation_config.thinking_config'`);
      if (tc.thinkingLevel !== undefined && tc.thinkingBudget !== undefined) return gerr(400, 'INVALID_ARGUMENT', 'thinking_budget and thinking_level cannot both be set.');
      if (tc.thinkingLevel !== undefined) {
        if (!def.levels) return gerr(400, 'INVALID_ARGUMENT', 'thinking_level is not supported for this model. Use thinking_budget instead.');
        if (def.levels.indexOf(String(tc.thinkingLevel).toLowerCase()) < 0) return gerr(400, 'INVALID_ARGUMENT', `Unsupported thinking_level "${tc.thinkingLevel}" for this model. Supported: ${def.levels.join(', ')}.`);
      }
      if (tc.thinkingBudget !== undefined) {
        if (!def.budget) return gerr(400, 'INVALID_ARGUMENT', 'thinking_budget is not supported for this model. Use thinking_level instead.');
        if (tc.thinkingBudget !== -1 && (tc.thinkingBudget < def.budget[0] || tc.thinkingBudget > def.budget[1])) return gerr(400, 'INVALID_ARGUMENT', `thinking_budget is out of range [${def.budget[0]}, ${def.budget[1]}].`);
      }
    }
    const json = gc.responseMimeType === 'application/json';
    const content = audio ? TRANSCRIPT : answer(system, turns, json);
    if (json && !/^\s*[{[]/.test(content)) return gerr(500, 'INTERNAL', 'テスト用の偽物：JSON を返せませんでした');
    const thoughts = tc && (tc.thinkingLevel === 'minimal' || tc.thinkingBudget === 0) ? 0 : 48;
    const out = Math.ceil(content.length / 2);
    const limit = gc.maxOutputTokens || 65536;
    const cut = out + thoughts > limit;
    const prompt = Math.ceil(JSON.stringify(req.contents).length / 3);
    return resp(200, {
      candidates: [{ content: { role: 'model', parts: cut && thoughts >= limit ? [] : [{ text: cut ? content.slice(0, Math.max(0, limit - thoughts)) : content }] }, finishReason: cut ? 'MAX_TOKENS' : 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: prompt, candidatesTokenCount: Math.min(out, limit), thoughtsTokenCount: thoughts, totalTokenCount: prompt + Math.min(out + thoughts, limit) },
      modelVersion: served, responseId: crypto.randomUUID().slice(0, 16)
    });
  }

  function geminiModels(url, o) {
    const f = fault('gemini', url, ''); if (f) return f;
    const a = geminiAuth(o, url); if (a) return a;
    const one = /\/v1beta\/models\/([^/?:]+)$/.exec(url);
    const entry = (id, methods, out) => ({ name: 'models/' + id, baseModelId: id, version: '001', displayName: id, inputTokenLimit: 1048576, outputTokenLimit: out || 65536, supportedGenerationMethods: methods || ['generateContent', 'countTokens', 'createCachedContent', 'batchGenerateContent'], temperature: 1, maxTemperature: 2, topP: 0.95, topK: 64, thinking: true });
    const ids = Object.keys(G_MODELS).filter(id => !gone(id));
    if (one) {
      const id = decodeURIComponent(one[1]);
      return ids.indexOf(id) >= 0 ? resp(200, entry(id)) : gerr(404, 'NOT_FOUND', `models/${id} is not found for API version v1beta`);
    }
    const all = ids.map(id => entry(id)).concat([
      entry('gemini-embedding-001', ['embedContent', 'countTokens'], 1), entry('imagen-4.0-generate-001', ['predict'], 1),
      entry('gemini-3.8-flash-tts'), entry('gemini-3.7-flash'), entry('gemma-4-27b-it', null, 8192), entry('gemini-3.8-flash-001'), entry('gemini-3.8-flash-live')
    ]);
    const page = /pageToken=([^&]+)/.exec(url);
    const half = Math.ceil(all.length / 2);
    if (!page) return resp(200, { models: all.slice(0, half), nextPageToken: 'page2' });
    return resp(200, { models: all.slice(half) });
  }

  function geminiFiles(url, o) {
    const a = geminiAuth(o, url.replace(/[?&]upload_id=[^&]+/, '')); if (a) return a;
    const method = (o.method || 'get').toLowerCase();
    if (/\/upload\/v1beta\/files$/.test(url)) {
      if (header(o, 'X-Goog-Upload-Command') !== 'start' || header(o, 'X-Goog-Upload-Protocol') !== 'resumable') return gerr(400, 'INVALID_ARGUMENT', 'Upload command must be start.');
      const fid = 'f' + crypto.randomUUID().slice(0, 8);
      files[fid] = { state: 'PENDING', mime: header(o, 'X-Goog-Upload-Header-Content-Type'), size: Number(header(o, 'X-Goog-Upload-Header-Content-Length')) };
      return resp(200, {}, { 'X-Goog-Upload-URL': 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=' + fid + '&upload_protocol=resumable', 'X-Goog-Upload-Status': 'active' });
    }
    const up = /upload_id=([^&]+)/.exec(url);
    if (up) {
      const fr = files[up[1]];
      if (!fr || header(o, 'X-Goog-Upload-Command') !== 'upload, finalize' || header(o, 'X-Goog-Upload-Offset') !== '0') return gerr(400, 'INVALID_ARGUMENT', 'bad upload');
      if (!o.payload || o.payload.length !== fr.size) return gerr(400, 'INVALID_ARGUMENT', 'size mismatch');
      sent('gemini', '', 'upload', '', [fileOf(fr.mime, '', Buffer.from(Array.from(o.payload).map(b => b & 255)))]);
      fr.state = 'PROCESSING';
      fr.polls = 0;
      return resp(200, { file: { name: 'files/' + up[1], uri: 'https://generativelanguage.googleapis.com/v1beta/files/' + up[1], mimeType: fr.mime, sizeBytes: String(fr.size), state: 'PROCESSING' } });
    }
    const m = /\/v1beta\/files\/([^/?]+)$/.exec(url);
    if (m && files[m[1]]) {
      if (method === 'delete') { delete files[m[1]]; state.fake.deletedFiles = (state.fake.deletedFiles || 0) + 1; return resp(200, {}); }
      const fr = files[m[1]];
      if (fr.state === 'PROCESSING' && ++fr.polls >= 1) fr.state = 'ACTIVE';
      return resp(200, { name: 'files/' + m[1], uri: 'https://generativelanguage.googleapis.com/v1beta/files/' + m[1], mimeType: fr.mime, state: fr.state });
    }
    return gerr(404, 'NOT_FOUND', 'File files/x not found.');
  }

  /** gas-mock の UrlFetchApp.fetch から呼ばれる（AI以外の URL なら null） */
  function fetch(url, o) {
    o = o || {};
    let r = null, provider = '';
    if (/^https:\/\/api\.openai\.com\/v1\//.test(url)) {
      provider = 'openai';
      if (/\/chat\/completions$/.test(url)) r = openaiChat(url, o);
      else if (/\/audio\/transcriptions$/.test(url)) r = openaiTranscribe(url, o);
      else if (/\/models(\/[^/]+)?$/.test(url) && (o.method || 'get').toLowerCase() === 'get') r = openaiModels(url, o);
      else r = oerr(404, 'Invalid URL (POST ' + url.replace('https://api.openai.com', '') + ')');
    } else if (/^https:\/\/generativelanguage\.googleapis\.com\//.test(url)) {
      provider = 'gemini';
      if (/:generateContent$/.test(url)) r = geminiGenerate(url, o);
      else if (/\/files/.test(url)) r = geminiFiles(url, o);
      else if (/\/v1beta\/models/.test(url) && (o.method || 'get').toLowerCase() === 'get') r = geminiModels(url, o);
      else r = gerr(404, 'NOT_FOUND', 'Not found');
    } else return null;
    state.aiLog.push({ provider, url: url.replace(/^https:\/\/[^/]+/, ''), status: r.getResponseCode() });
    return r;
  }

  return { fetch };
}

module.exports = { createFakeAi };
