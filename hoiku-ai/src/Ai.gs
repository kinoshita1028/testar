/**
 * ほいくAI — OpenAI（GPT）との通信と、名前の置き換え
 *
 * APIキーはスクリプトのプロパティ（OPENAI_API_KEY）に保存し、画面やシートには出しません。
 * 管理者はアプリの「アプリの設定」画面、またはスプレッドシートのメニューから後で設定できます。
 */
var Ai = (function () {
  var BASE = 'https://api.openai.com/v1';

  function key() { return Props.get('OPENAI_API_KEY'); }
  function hasKey() { return !!key(); }

  function requireKey() {
    var k = key();
    if (!k) throw new AppError('AIの設定がまだ終わっていません。管理者に「アプリの設定」でAPIキーを登録してもらってください。', 'NO_KEY');
    return k;
  }

  function errorMessage(code, body) {
    var msg = '';
    try { msg = JSON.parse(body).error.message || ''; } catch (e) { msg = U.str(body).slice(0, 200); }
    if (code === 401) return 'APIキーが正しくないようです。管理者に「アプリの設定」で確認してもらってください。';
    if (code === 429 && /quota|billing/i.test(msg)) return 'OpenAIの利用枠（残高）が足りません。管理者に確認してもらってください。';
    if (code === 429) return 'AIが混み合っています。少し待ってからもう一度お試しください。';
    if (code === 404 && /model/i.test(msg)) return '設定されているAIのモデルが使えません。管理者に「アプリの設定」でモデルを確認してもらってください。';
    if (code >= 500) return 'AIのサービスが一時的に使えません。少し待ってからもう一度お試しください。';
    return 'AIとの通信でエラーが起きました（' + code + '）。' + (msg ? '詳細：' + msg : '');
  }

  function post(path, body, isMultipart) {
    var k = requireKey();
    var opts = {
      method: 'post', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + k }
    };
    if (isMultipart) opts.payload = body;
    else { opts.contentType = 'application/json'; opts.payload = JSON.stringify(body); }
    var res, code, text;
    for (var attempt = 0; attempt < 3; attempt++) {
      res = UrlFetchApp.fetch(BASE + path, opts);
      code = res.getResponseCode();
      text = res.getContentText();
      if (code === 429 && !/quota|billing/i.test(text) || code >= 500) {
        Utilities.sleep(1500 * (attempt + 1));
        continue;
      }
      break;
    }
    return { code: code, text: text };
  }

  function isReasoningModel(model) { return /^(gpt-5|o\d)/i.test(model); }

  /**
   * 文章の生成
   * opts: { json: bool, model, maxTokens, image: [{dataUrl}], files: [{name, dataUrl}] }
   */
  function chat(messages, opts) {
    opts = opts || {};
    var model = opts.model || Settings.get('model') || 'gpt-5-mini';
    var body = { model: model, messages: messages };
    if (opts.json) body.response_format = { type: 'json_object' };
    if (opts.maxTokens) body.max_completion_tokens = opts.maxTokens;
    var effort = U.str(Settings.get('reasoningEffort')).trim();
    if (effort && isReasoningModel(model)) body.reasoning_effort = effort;

    var r = post('/chat/completions', body);
    // 対応していない指定があれば外してもう一度
    for (var i = 0; i < 3 && r.code === 400; i++) {
      var t = r.text;
      var changed = false;
      if (/reasoning_effort/.test(t) && body.reasoning_effort) { delete body.reasoning_effort; changed = true; }
      else if (/max_completion_tokens/.test(t) && body.max_completion_tokens) { body.max_tokens = body.max_completion_tokens; delete body.max_completion_tokens; changed = true; }
      else if (/max_tokens/.test(t) && body.max_tokens) { delete body.max_tokens; changed = true; }
      else if (/response_format/.test(t) && body.response_format) { delete body.response_format; changed = true; }
      if (!changed) break;
      r = post('/chat/completions', body);
    }
    if (r.code !== 200) throw new AppError(errorMessage(r.code, r.text), 'AI_ERROR');
    var data = JSON.parse(r.text);
    var choice = data.choices && data.choices[0];
    var content = choice && choice.message ? choice.message.content : '';
    if (Array.isArray(content)) content = content.map(function (c) { return c.text || ''; }).join('');
    if (!content) {
      if (choice && choice.finish_reason === 'length') throw new AppError('AIの返答が長くなりすぎて途中で止まりました。入力を短くしてもう一度お試しください。', 'AI_LENGTH');
      throw new AppError('AIから返答がありませんでした。もう一度お試しください。', 'AI_EMPTY');
    }
    return { text: content, model: data.model || model, tokens: data.usage ? data.usage.total_tokens : 0 };
  }

  /** 画像・PDFつきのメッセージ部品 */
  function contentWithFiles(text, files) {
    var parts = [{ type: 'text', text: text }];
    (files || []).forEach(function (f) {
      if (/^data:image\//.test(f.dataUrl)) parts.push({ type: 'image_url', image_url: { url: f.dataUrl, detail: 'high' } });
      else if (/^data:application\/pdf/.test(f.dataUrl)) parts.push({ type: 'file', file: { filename: f.name || 'file.pdf', file_data: f.dataUrl } });
    });
    return parts;
  }

  /** 音声の文字起こし */
  function transcribe(blob) {
    var model = Settings.get('transcribeModel') || 'gpt-4o-mini-transcribe';
    var payload = {
      file: blob, model: model, language: 'ja',
      prompt: '保育園での記録です。登園、降園、午睡、園庭、散歩、給食、おやつ、排泄、着脱、延長保育、ねらい、援助、環境構成、ヒヤリハットなどの言葉が出てきます。'
    };
    var r = post('/audio/transcriptions', payload, true);
    if (r.code !== 200 && model !== 'whisper-1') {
      payload.model = 'whisper-1';
      r = post('/audio/transcriptions', payload, true);
      model = 'whisper-1';
    }
    if (r.code !== 200) throw new AppError(errorMessage(r.code, r.text), 'AI_ERROR');
    var data = JSON.parse(r.text);
    return { text: data.text || '', model: model };
  }

  return { chat: chat, transcribe: transcribe, hasKey: hasKey, contentWithFiles: contentWithFiles };
})();

/**
 * 名前の置き換え
 * AIに送る前に、登録された園児・職員の名前を [子ども1] [職員1] のような記号に置き換え、
 * 返ってきた文章で元の名前に戻します。
 */
var Mask = (function () {
  var HONORIFIC = '(?=ちゃん|くん|君|さん|様|ちゃ|たん|先生)';

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function build(facilityIds) {
    var m = { list: [], map: {}, count: 0, enabled: Settings.bool('maskNames') };
    if (!m.enabled) return m;
    var fset = {};
    (facilityIds || []).forEach(function (f) { fset[f] = true; });
    var n = 0;
    Db.all('children').forEach(function (c) {
      if (c.deleted || c.active === false || !fset[c.facilityId]) return;
      n++;
      var token = '[子ども' + n + ']';
      variantsOf(c.name, c.kana, c.nickname).forEach(function (v) { m.list.push({ s: v.s, any: v.any, token: token }); });
    });
    var k = 0;
    Db.all('users').forEach(function (u) {
      if (u.deleted || !fset[u.facilityId] || !u.name) return;
      k++;
      var token = '[職員' + k + ']';
      var name = U.str(u.name).trim();
      m.list.push({ s: name.replace(/[\s　]+/g, ''), any: true, token: token });
      if (/[\s　]/.test(name)) {
        m.list.push({ s: name, any: true, token: token });
        var family = name.split(/[\s　]+/)[0];
        if (family.length >= 2) m.list.push({ s: family, any: false, token: token, onlyBefore: '先生' });
      }
    });
    m.list = m.list.filter(function (v) { return v.s && v.s.length >= 2; });
    m.list.sort(function (a, b) { return b.s.length - a.s.length; });
    return m;
  }

  function variantsOf(name, kana, nickname) {
    var out = [];
    [name, kana].forEach(function (full) {
      full = U.str(full).trim();
      if (!full) return;
      out.push({ s: full.replace(/[\s　]+/g, ''), any: true });
      if (/[\s　]/.test(full)) {
        out.push({ s: full, any: true });
        var parts = full.split(/[\s　]+/);
        var given = parts[parts.length - 1];
        if (given) out.push({ s: given, any: given.length >= 3 });
      }
    });
    U.list(nickname).forEach(function (nk) {
      nk = nk.replace(/(ちゃん|くん|君|さん)$/, '');
      if (nk) out.push({ s: nk, any: nk.length >= 3 });
    });
    return out;
  }

  /** 文の先頭から順に、その位置で一番長い名前を記号に置き換える（「山田はなちゃん」→「[子ども1]ちゃん」） */
  function apply(text, m) {
    text = U.str(text);
    if (!m || !m.enabled || !m.list.length || !text) return text;
    if (!m.re) {
      m.lookup = {};
      m.re = new RegExp(m.list.map(function (v) {
        if (!(v.s in m.lookup)) m.lookup[v.s] = v.token;
        return escRe(v.s) + (v.onlyBefore ? '(?=' + v.onlyBefore + ')' : (v.any ? '' : HONORIFIC));
      }).join('|'), 'g');
    }
    return text.replace(m.re, function (hit) {
      var token = m.lookup[hit];
      if (!token) return hit;
      m.count++;
      if (!m.map[token]) m.map[token] = hit;
      return token;
    });
  }

  function restore(text, m) {
    text = U.str(text);
    if (!m || !m.enabled) return text;
    return text.replace(/[\[［](子ども|職員)(\d+)[\]］]/g, function (all, kind, num) {
      var token = '[' + kind + num + ']';
      return m.map[token] || all;
    });
  }

  /** オブジェクトの中の文字をすべて戻す */
  function restoreDeep(v, m) {
    if (typeof v === 'string') return restore(v, m);
    if (Array.isArray(v)) return v.map(function (x) { return restoreDeep(x, m); });
    if (v && typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) { o[k] = restoreDeep(v[k], m); });
      return o;
    }
    return v;
  }

  return { build: build, apply: apply, restore: restore, restoreDeep: restoreDeep };
})();
