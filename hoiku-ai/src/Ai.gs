/**
 * ほいくAI — AI（GPT・Gemini）との通信と、名前の置き換え
 *
 * ・Ai.chat(messages, { feature, send }) → { text, sent } / Ai.transcribe(blob, { send })：機能（下書き・相談など）ごとに、設定で選んだ会社とモデルで呼びます。
 *   messages は { role: 'system' | 'user' | 'assistant', content: 文字 または Ai.contentWithFiles() の部品 } の並び。
 * ・GPT は OpenAI の Chat Completions と音声の文字起こし、Gemini は Google の generateContent（REST）を使います。
 * ・APIキーはスクリプトのプロパティ（OPENAI_API_KEY / GEMINI_API_KEY）にだけ保存し、画面・シート・記録・エラーには出しません。
 * ・対応していない指定は外して呼び直し、混み合い・一時的な不調は待って呼び直します（回数に上限あり）。
 * ・選んだモデルが使えなくなっていたら、同じ会社のおすすめのモデルで1回だけ呼び直し、管理者に知らせる印を残します。
 */
var Ai = (function () {
  var OPENAI = 'https://api.openai.com/v1';
  var GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
  var GEMINI_UPLOAD = 'https://generativelanguage.googleapis.com/upload/v1beta/files';
  var MAX_WAIT = 20000;        // 1回に待つ最長（ミリ秒）
  // Apps Script は1回の実行が6分（360秒）で強制終了されます。止められると失敗の記録も残せないので、
  // AIの呼び出しに使う時間を330秒までにして、それを超えそうなら呼び直さずにわかりやすいエラーにします。
  var BUDGET = 330000;
  var MIN_CALL = 15000;        // 新しく呼ぶのに最低限ほしい残り時間
  var SLOW_FAIL = 20000;       // これより長くかかって失敗した呼び出しは、呼び直しても同じになりやすい
  var t0 = Date.now();
  var MB = 1024 * 1024;
  var OPENAI_AUDIO_MAX = 25 * MB;
  var GEMINI_INLINE_MAX = 15 * MB;   // これより大きい音声は Files API で送る
  var GEMINI_FILE_MAX = 45 * MB;     // GAS の通信の上限（50MB）より少し小さく
  var VOCAB = '保育園での記録です。登園、降園、午睡、園庭、散歩、給食、おやつ、排泄、着脱、延長保育、ねらい、援助、環境構成、ヒヤリハットなどの言葉が出てきます。';
  var fetched = 0;             // この実行で AIの会社に向けて送った回数（request の中で数える）
  var NONCE = '';              // Ai.trusted の印の合言葉（実行ごとに作る。入力した文で印をまねできないように）

  function P(p) { return AI_PROVIDERS[p]; }
  function key(p) { return U.str(Props.get(P(p).prop)).trim(); }
  /** キーがあるか（会社を指定しなければ、どちらか一方でも） */
  function hasKey(p) {
    if (p) return !!key(p);
    return Object.keys(AI_PROVIDERS).some(function (x) { return !!key(x); });
  }

  function err(message, code, extra) {
    var e = new AppError(message, code || 'AI_ERROR');
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  /** 実行の始まり（api() の最初に呼ぶ。Apps Script では実行ごとにこのファイルも読み直されます） */
  function reset() { t0 = Date.now(); }
  function elapsed() { return Date.now() - t0; }
  function timeoutErr(p) {
    return err((p ? P(p).label + 'の' : 'AIの') + '処理に時間がかかりすぎました。入力や参考資料を短くするか、管理者に「考える深さ」を浅くしてもらってから、もう一度お試しください。', 'AI_TIMEOUT', { aiKind: 'timeout' });
  }
  /** 残り時間で、もう1回呼べるか（expectMs＝その呼び出しにかかりそうな時間） */
  function canCall(expectMs) { return elapsed() + Math.max(expectMs || 0, MIN_CALL) <= BUDGET; }

  function requireKey(p) {
    var k = key(p);
    if (k) return k;
    if (hasKey()) throw err(P(p).label + 'のAPIキーが登録されていません。管理者に「アプリの設定」→「AIのつなぎ先」でキーを登録するか、別の会社のモデルを選んでもらってください。', 'NO_KEY');
    throw err('AIの設定がまだ終わっていません。管理者に「アプリの設定」でAPIキーを登録してもらってください。', 'NO_KEY');
  }

  /** エラーの詳細などにキーが混ざらないようにする */
  function sanitize(text) {
    var t = U.str(text);
    Object.keys(AI_PROVIDERS).forEach(function (p) {
      var k = key(p);
      if (k && k.length >= 8) t = t.split(k).join('（キー）');
    });
    return t.replace(/sk-[A-Za-z0-9_\-*]{6,}/g, '（キー）').replace(/AIza[0-9A-Za-z_\-]{10,}/g, '（キー）').replace(/([?&]key=)[^&\s]+/g, '$1（キー）');
  }

  function lowerKeys(o) {
    var out = {};
    Object.keys(o || {}).forEach(function (k) { out[String(k).toLowerCase()] = o[k]; });
    return out;
  }

  /** '1s' '6m0s' '20ms' '37s' → ミリ秒 */
  function duration(s) {
    s = U.str(s).trim();
    if (!s) return 0;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000);
    var ms = 0, m, re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
    while ((m = re.exec(s))) ms += parseFloat(m[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]]);
    return Math.round(ms);
  }

  /** どれだけ待ってから呼び直すか（相手の指定があればそれに従う） */
  function retryAfter(r) {
    var h = r.headers || {};
    if (h['retry-after-ms']) return duration(h['retry-after-ms'] + 'ms');
    if (h['retry-after']) {
      var sec = duration(h['retry-after']);
      if (sec) return sec;
      var at = Date.parse(h['retry-after']);
      if (!isNaN(at)) return Math.max(0, at - Date.now());
    }
    var details = (r.json && r.json.error && r.json.error.details) || [];
    for (var i = 0; i < details.length; i++) {
      if (/RetryInfo/.test(details[i]['@type'] || '') && details[i].retryDelay) return duration(details[i].retryDelay);
    }
    if (h['x-ratelimit-reset-requests']) return duration(h['x-ratelimit-reset-requests']);
    if (h['x-ratelimit-reset-tokens']) return duration(h['x-ratelimit-reset-tokens']);
    return 0;
  }

  /** エラーの返事を種類に分ける */
  function classify(p, r) {
    var e = (r.json && typeof r.json === 'object' && r.json.error) || {};
    if (typeof e === 'string') e = { message: e };
    var msg = U.str(e.message || (r.json ? '' : r.text)).slice(0, 500);
    var c = r.code;
    var out = function (kind, more) { var o = { kind: kind, msg: msg, status: c }; if (more) Object.keys(more).forEach(function (k) { o[k] = more[k]; }); return o; };
    if (p === 'openai') {
      var code = U.str(e.code), type = U.str(e.type), param = U.str(e.param);
      if (c === 401) return out('key');
      if (c === 403) return out(code === 'unsupported_country_region_territory' || /country|region|territory/i.test(msg) ? 'region' : 'key');
      if (c === 404) return out(/model/i.test(code + ' ' + msg) || !msg ? 'model' : 'other');
      if (c === 400 || c === 422) {
        if (/unsupported_parameter|unsupported_value/.test(code) || /Unsupported (parameter|value)/i.test(msg)) {
          return out('param', { code: code, param: param || ((/'([A-Za-z_.\[\]]+)'/.exec(msg) || [])[1] || '') });
        }
        if (/invalid_prompt|content_policy/.test(code) || /flagged|usage polic/i.test(msg)) return out('safety');
        // 返答の上限がモデルの上限より大きい（「max_tokens is too large … supports at most 16384」）→ 上限に合わせて呼び直す
        if (/max_(completion_)?tokens/.test(param + ' ' + msg) && /too large|at most/i.test(msg)) {
          var cap = /at most (\d+)/i.exec(msg);
          return out('param', { code: code, param: 'max_tokens_cap', cap: cap ? parseInt(cap[1], 10) : 0 });
        }
        if (/context_length/.test(code) || /maximum context length|too (long|large)/i.test(msg)) return out('tooLong');
        if (/model_not_found/.test(code) || (param === 'model' && /not exist|not found|access/i.test(msg))) return out('model');
        // Responses API だけに対応したモデル（Chat Completions では呼べない）→ おすすめのモデルで呼び直す
        if (/only supported in v1\/responses|not supported in v1\/chat\/completions|not a chat model/i.test(msg)) return out('model');
        return out('other');
      }
      if (c === 429) {
        if (code === 'insufficient_quota' || type === 'insufficient_quota' || /quota|billing/i.test(msg)) return out('quota');
        return out('rate', { retry: true, waitMs: retryAfter(r) });
      }
      if (c >= 500) return out('busy', { retry: true, waitMs: retryAfter(r) });
      return out('other');
    }
    // Gemini
    var status = U.str(e.status);
    var details = e.details || [];
    var reasons = details.map(function (d) { return U.str(d.reason); }).join(' ');
    var quotaIds = [];
    details.forEach(function (d) {
      (d.violations || []).forEach(function (v) { quotaIds.push(U.str(v.quotaId) + ' ' + U.str(v.quotaMetric)); });
    });
    if (c === 400 && (/API_KEY_INVALID/.test(reasons) || /API key (not valid|expired|invalid)/i.test(msg))) return out('key');
    if (c === 401 || c === 403) return out(/leak/i.test(msg) ? 'leaked' : /location|region|country/i.test(msg) ? 'region' : 'key');
    if (c === 400 && status === 'FAILED_PRECONDITION') return out(/location|region|country/i.test(msg) && !/billing|free tier|paid/i.test(msg) ? 'region' : 'paid');
    if (c === 400) {
      if (/is not found|not supported for generateContent|no longer available/i.test(msg)) return out('model');
      if (/token count|exceeds the maximum|too (large|long)|request payload size/i.test(msg)) return out('tooLong');
      if (/thinking|response_?mime_?type|media_?resolution|response_?json_?schema|Unknown name|Invalid value at 'generation_config|not supported/i.test(msg)) return out('param');
      return out('other');
    }
    if (c === 402) return out('quota');
    if (c === 404) return out(/files\//.test(msg) ? 'other' : 'model');
    if (c === 429) {
      if (/PerDay/i.test(quotaIds.join(' '))) return out('quotaDay');
      // 1分あたりの上限でも「quota・billing」という文が返るので、ここでは使い切り（残高・支出の上限）の言葉だけを見る
      if (/spend(ing)? cap|spend limit|prepay|credit balance|depleted/i.test(msg)) return out('quota');
      return out('rate', { retry: true, waitMs: retryAfter(r) });
    }
    if (c >= 500) return out('busy', { retry: true, waitMs: retryAfter(r) });
    return out('other');
  }

  /** 種類ごとのわかりやすい日本語のエラー */
  function toError(p, r, model) {
    var cls = r.cls || classify(p, r);
    var L = P(p).label;
    var detail = sanitize(cls.msg);
    var M = {
      key: [L + 'のAPIキーが正しくないか、使えなくなっています。管理者に「アプリの設定」→「AIのつなぎ先」で確認してもらってください。', 'AI_KEY'],
      leaked: [L + 'のAPIキーが外に漏れたとして止められています。管理者に新しいキーを作って登録し直してもらってください。', 'AI_KEY'],
      region: [L + 'をこの地域からは使えないようです。管理者に確認してもらってください。', 'AI_REGION'],
      model: ['設定されているAIのモデル（' + model + '）が使えません。管理者に「アプリの設定」→「機能ごとのモデル」で選び直してもらってください。', 'AI_MODEL'],
      paid: ['このモデル（' + model + '）は、今のAPIキーのプラン（無料枠など）では使えません。管理者に有料プランにするか、別のモデルを選んでもらってください。', 'AI_MODEL'],
      safety: ['AIが安全のため、この内容への返答を控えました。表現を変えるか、個人が特定できる内容を減らしてもう一度お試しください。', 'AI_SAFETY'],
      tooLong: ['送った内容が長すぎて、AIが一度に読めませんでした。参考資料を減らすか、短くしてもう一度お試しください。', 'AI_TOO_LONG'],
      quota: [L + 'の利用枠（残高・上限）が足りません。管理者に確認してもらってください。', 'AI_QUOTA'],
      quotaDay: [L + 'の今日の利用回数の上限に達しました。明日もう一度お試しいただくか、管理者に別のモデルやプランを相談してください。', 'AI_QUOTA'],
      rate: ['AIが混み合っています。少し待ってからもう一度お試しください。', 'AI_BUSY'],
      busy: [L + 'のサービスが一時的に使えません。少し待ってからもう一度お試しください。', 'AI_BUSY'],
      param: [L + 'がこのモデルへの指定を受け付けませんでした（' + r.code + '）。管理者に別のモデルを選んでもらってください。' + (detail ? '詳細：' + U.truncate(detail, 160) : ''), 'AI_ERROR'],
      other: [L + 'との通信でエラーが起きました（' + r.code + '）。' + (detail ? '詳細：' + U.truncate(detail, 160) : ''), 'AI_ERROR']
    };
    var m = M[cls.kind] || M.other;
    return err(m[0], m[1], { aiKind: cls.kind, httpCode: r.code });
  }

  /**
   * 通信（キーはヘッダーに入れる）。通信そのものの失敗は1回だけ呼び直し、
   * 混み合い・一時的な不調は待って最大3回まで。最後の1回のあとは待たない。
   */
  function request(p, url, o) {
    o = o || {};
    var k = requireKey(p);
    var headers = {};
    if (p === 'openai') headers.Authorization = 'Bearer ' + k;
    else headers['x-goog-api-key'] = k;
    Object.keys(o.headers || {}).forEach(function (h) { headers[h] = o.headers[h]; });
    var fo = { method: o.method || 'post', headers: headers, muteHttpExceptions: true };
    if (o.multipart) fo.payload = o.payload;
    else if (o.raw) { fo.payload = o.raw; fo.contentType = o.contentType || 'application/octet-stream'; }
    else if (o.payload !== undefined) { fo.contentType = 'application/json'; fo.payload = JSON.stringify(o.payload); }
    var tries = 0, netFails = 0;
    for (;;) {
      if (!canCall(0)) throw timeoutErr(p);
      var res, began = Date.now();
      // 送った回数（失敗した呼び出しでも、AIの会社に届いたかもしれないものは利用記録に残す）
      fetched++;
      try {
        res = UrlFetchApp.fetch(url, fo);
      } catch (e) {
        var took = Date.now() - began;
        var m = U.str(e && e.message);
        var slow = /timeout|timed out|deadline/i.test(m) || took >= SLOW_FAIL;
        // 時間切れ（長く待たされた失敗）は呼び直さない。もう一度待つと6分の上限を超えてしまうため
        if (slow) throw timeoutErr(p);
        if (netFails++ < 1 && canCall(took + 1000)) { Utilities.sleep(1000); continue; }
        throw err(P(p).label + 'につながりませんでした（通信が途切れました）。電波やネットワークを確かめて、少し待ってからもう一度お試しください。', 'AI_NETWORK', { aiKind: 'network', detail: sanitize(m) });
      }
      var dur = Date.now() - began;
      var r = { code: res.getResponseCode(), text: res.getContentText(), headers: lowerKeys(res.getHeaders ? res.getHeaders() : {}) };
      r.json = U.parseJson(r.text, null);
      if (r.code >= 200 && r.code < 300) return r;
      r.cls = classify(p, r);
      if (r.cls.retry && tries < 2) {
        var wait = Math.min(r.cls.waitMs || 2000 * Math.pow(2, tries), MAX_WAIT);
        // 待ってからもう一度呼ぶ時間が残っていなければ、呼び直さずにそのまま伝える
        if (canCall(wait + dur)) {
          Utilities.sleep(wait);
          tries++;
          continue;
        }
      }
      return r;
    }
  }

  /* ---------- 考える深さ ---------- */
  function pickEffort(list, level) {
    if (!list || !list.length) return '';
    if (level <= 0) return ['none', 'minimal', 'low'].filter(function (x) { return list.indexOf(x) >= 0; })[0] || list[0];
    var want = ['low', 'medium', 'high'][Math.min(level, 3) - 1];
    return list.indexOf(want) >= 0 ? want : list[Math.min(level, list.length - 1)];
  }
  function geminiThinking(fam, level) {
    if (!fam) return null;
    if (fam.budgets) return { thinkingBudget: fam.budgets[Math.max(0, Math.min(3, level))] };
    if (fam.levels) {
      var v = level <= 0 ? (fam.levels.indexOf('minimal') >= 0 ? 'minimal' : 'low') : ['low', 'medium', 'high'][Math.min(level, 3) - 1];
      if (fam.levels.indexOf(v) < 0) v = fam.levels[0];
      return { thinkingLevel: v };
    }
    return null;
  }

  /* ---------- メッセージの形 ---------- */
  /** 文章と、写真・PDF（data URL）をまとめた部品 */
  function contentWithFiles(text, files) {
    var parts = [{ type: 'text', text: text }];
    (files || []).forEach(function (f) {
      var d = U.dataUrl(f.dataUrl);
      if (!d) return;
      if (/^image\/(png|jpe?g|webp|gif|heic|heif)$/.test(d.mime) || d.mime === 'application/pdf') {
        parts.push({ type: 'file', mime: d.mime === 'image/jpg' ? 'image/jpeg' : d.mime, data: d.data, name: f.name || (d.mime === 'application/pdf' ? 'file.pdf' : 'image') });
      }
    });
    return parts;
  }

  function partsOf(content) {
    if (Array.isArray(content)) return content;
    return [{ type: 'text', text: U.str(content) }];
  }

  function toOpenAi(messages) {
    return messages.map(function (m) {
      if (!Array.isArray(m.content)) return { role: m.role, content: U.str(m.content) };
      return {
        role: m.role,
        content: m.content.map(function (x) {
          if (x.type === 'text') return { type: 'text', text: U.str(x.text) };
          if (x.type === 'file' && /^image\/hei[cf]$/.test(x.mime)) {
            throw err('この写真の形式（HEIC）は、GPT（OpenAI）では読めません。写真をJPEGで保存し直すか、スクリーンショットにしてからお試しください。', 'AI_FORMAT', { aiKind: 'format' });
          }
          if (x.type === 'file' && /^image\//.test(x.mime)) return { type: 'image_url', image_url: { url: 'data:' + x.mime + ';base64,' + x.data, detail: 'high' } };
          if (x.type === 'file' && x.mime === 'application/pdf') return { type: 'file', file: { filename: x.name || 'file.pdf', file_data: 'data:application/pdf;base64,' + x.data } };
          return null;
        }).filter(Boolean)
      };
    });
  }

  /** Gemini の形：system → systemInstruction、assistant → model、写真・PDF・音声は inlineData（文章より前に置く） */
  function toGemini(messages) {
    var sys = [], contents = [];
    messages.forEach(function (m) {
      if (m.role === 'system') { sys.push(partsOf(m.content).map(function (x) { return U.str(x.text); }).join('\n')); return; }
      var role = m.role === 'assistant' ? 'model' : 'user';
      var media = [], texts = [];
      partsOf(m.content).forEach(function (x) {
        if (x.type === 'text') { if (U.str(x.text)) texts.push({ text: U.str(x.text) }); }
        else if (x.type === 'file') media.push({ inlineData: { mimeType: x.mime, data: x.data } });
        else if (x.type === 'fileUri') media.push({ fileData: { mimeType: x.mime, fileUri: x.uri } });
      });
      var parts = media.concat(texts);
      if (!parts.length) return;
      var last = contents[contents.length - 1];
      if (last && last.role === role) last.parts = last.parts.concat(parts);
      else contents.push({ role: role, parts: parts });
    });
    if (contents.length && contents[0].role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '（続き）' }] });
    var body = { contents: contents };
    if (sys.length) body.systemInstruction = { parts: [{ text: sys.join('\n\n') }] };
    return body;
  }

  /* ---------- OpenAI ---------- */
  /** 対応していない指定を外す（外せたら true） */
  function dropOpenAiParam(body, cls) {
    var p = U.str(cls.param) + ' ' + cls.msg;
    if (cls.param === 'max_tokens_cap') {
      var f = body.max_completion_tokens ? 'max_completion_tokens' : 'max_tokens';
      if (cls.cap && body[f] && body[f] > cls.cap) { body[f] = cls.cap; return true; }
      return false;
    }
    if (/reasoning/.test(p) && body.reasoning_effort) {
      if (/unsupported_value|Unsupported value/i.test(cls.code + ' ' + cls.msg) && /^(none|minimal)$/.test(body.reasoning_effort)) body.reasoning_effort = 'low';
      else delete body.reasoning_effort;
      return true;
    }
    if (/temperature|top_p|logprobs/.test(p)) { delete body.temperature; delete body.top_p; delete body.logprobs; return true; }
    if (/max_completion_tokens/.test(p) && body.max_completion_tokens && !body._triedMaxTokens) {
      body.max_tokens = body.max_completion_tokens; delete body.max_completion_tokens; body._triedMaxTokens = true; return true;
    }
    if (/max_tokens/.test(p) && body.max_tokens) { delete body.max_tokens; return true; }
    if (/response_format/.test(p) && body.response_format) { delete body.response_format; return true; }
    if (/verbosity/.test(p) && body.verbosity) { delete body.verbosity; return true; }
    return false;
  }

  function openaiChat(rt, messages, opts) {
    var body = { model: rt.model, messages: toOpenAi(messages) };
    var effort = pickEffort((rt.family || {}).efforts, rt.level);
    if (effort) body.reasoning_effort = effort;
    body.max_completion_tokens = capOut(rt, opts.maxTokens || rt.maxTokens);
    if (opts.json) body.response_format = { type: 'json_object' };
    var r, fixes = 0;
    for (;;) {
      var send = {};
      Object.keys(body).forEach(function (k) { if (k.charAt(0) !== '_') send[k] = body[k]; });
      r = request('openai', OPENAI + '/chat/completions', { payload: send });
      if (r.code === 200) break;
      if (r.cls.kind === 'param' && fixes < 3 && dropOpenAiParam(body, r.cls)) { fixes++; continue; }
      throw toError('openai', r, rt.model);
    }
    var data = r.json || {};
    var ch = (data.choices || [])[0] || {};
    var msg = ch.message || {};
    if (msg.refusal || ch.finish_reason === 'content_filter') throw toError('openai', { code: 200, cls: { kind: 'safety', msg: '' } }, rt.model);
    var content = msg.content;
    if (Array.isArray(content)) content = content.map(function (c) { return c.text || ''; }).join('');
    return { text: U.str(content), truncated: ch.finish_reason === 'length', model: data.model || rt.model, tokens: (data.usage || {}).total_tokens || 0 };
  }

  /* ---------- Gemini ---------- */
  function dropGeminiParam(gc, cls) {
    var m = cls.msg;
    if (/thinking_?level/i.test(m) && gc.thinkingConfig && gc.thinkingConfig.thinkingLevel === 'minimal') { gc.thinkingConfig.thinkingLevel = 'low'; return true; }
    if (/thinking/i.test(m) && gc.thinkingConfig) { delete gc.thinkingConfig; return true; }
    if (/media_?resolution/i.test(m) && gc.mediaResolution) { delete gc.mediaResolution; return true; }
    if (/response_?mime_?type/i.test(m) && gc.responseMimeType) { delete gc.responseMimeType; return true; }
    return false;
  }

  var GEMINI_BLOCKED = /SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|RECITATION|IMAGE_SAFETY/;

  function geminiChat(rt, messages, opts) {
    var body = toGemini(messages);
    var gc = { maxOutputTokens: capOut(rt, opts.maxTokens || rt.maxTokens) };
    var th = geminiThinking(rt.family, rt.level);
    // 考える分の上限は、返答の上限より小さく（同じだと考えるだけで終わってしまう）
    if (th && th.thinkingBudget && th.thinkingBudget >= gc.maxOutputTokens / 2) th.thinkingBudget = Math.floor(gc.maxOutputTokens / 2);
    if (th) gc.thinkingConfig = th;
    if (opts.json) gc.responseMimeType = 'application/json';
    if (opts.media) gc.mediaResolution = 'MEDIA_RESOLUTION_HIGH';
    body.generationConfig = gc;
    var url = GEMINI + '/models/' + encodeURIComponent(rt.model) + ':generateContent';
    var r, fixes = 0;
    for (;;) {
      r = request('gemini', url, { payload: body });
      if (r.code === 200) break;
      if (r.cls.kind === 'param' && fixes < 3 && dropGeminiParam(gc, r.cls)) { fixes++; continue; }
      throw toError('gemini', r, rt.model);
    }
    var data = r.json || {};
    var cand = (data.candidates || [])[0];
    var safetyErr = function () { return toError('gemini', { code: 200, cls: { kind: 'safety', msg: '' } }, rt.model); };
    if (!cand) {
      if (data.promptFeedback && data.promptFeedback.blockReason) throw safetyErr();
      return { text: '', truncated: false, model: data.modelVersion || rt.model, tokens: 0 };
    }
    var fr = U.str(cand.finishReason) || 'STOP';
    if (GEMINI_BLOCKED.test(fr)) throw safetyErr();
    var text = ((cand.content && cand.content.parts) || [])
      .filter(function (x) { return x && x.thought !== true && typeof x.text === 'string'; })
      .map(function (x) { return x.text; }).join('');
    if (fr !== 'STOP' && fr !== 'MAX_TOKENS' && fr !== 'FINISH_REASON_UNSPECIFIED' && !text) {
      throw err('AIがうまく答えられませんでした（理由：' + fr + '）。もう一度お試しください。', 'AI_EMPTY', { aiKind: 'other' });
    }
    var u = data.usageMetadata || {};
    return { text: text, truncated: fr === 'MAX_TOKENS', model: data.modelVersion || rt.model, tokens: u.totalTokenCount || 0 };
  }

  /* ---------- 呼び出しの共通部分 ---------- */
  /** 返答の上限を、モデルが出せる上限（maxOut）までにする */
  function capOut(rt, n) {
    var max = (rt.def && rt.def.maxOut) || (rt.family && rt.family.maxOut) || 0;
    return max ? Math.min(n, max) : n;
  }

  /** 返答が途中で切れたら（考える分で上限を使い切ったときなど）、上限を増やして1回だけ呼び直す */
  function once(rt, messages, opts) {
    var fn = rt.provider === 'openai' ? openaiChat : geminiChat;
    var res = fn(rt, messages, opts);
    var tokens = res.tokens;
    var cut = function (x) { return x.truncated && (!x.text.trim() || opts.json); };
    if (cut(res) && !canCall(0)) throw timeoutErr(rt.provider);
    if (cut(res)) {
      var more = {};
      Object.keys(opts).forEach(function (k) { more[k] = opts[k]; });
      more.maxTokens = capOut(rt, Math.min((opts.maxTokens || rt.maxTokens) * 2, 64000));
      var rt2 = {};
      Object.keys(rt).forEach(function (k) { rt2[k] = rt[k]; });
      rt2.level = Math.max(0, rt.level - 1);
      res = fn(rt2, messages, more);
      tokens += res.tokens;
      if (cut(res)) throw err('AIの返答が長くなりすぎて途中で止まりました。入力を短くするか、管理者に「考える深さ」を浅くしてもらってもう一度お試しください。', 'AI_LENGTH', { aiKind: 'length' });
    }
    if (res.truncated) res.text += '\n\n（AIの返答が長くなりすぎたため、ここまでで止まりました）';
    if (!U.str(res.text).trim()) throw err('AIから返答がありませんでした。もう一度お試しください。', 'AI_EMPTY', { aiKind: 'empty' });
    res.tokens = tokens;
    return res;
  }

  /** 選んだモデルが使えなければ、同じ会社のおすすめで1回だけ呼び直す */
  function withFallback(rt, opts, call) {
    try {
      var res = call(rt);
      res.provider = rt.provider;
      res.feature = rt.feature.key;
      if (!opts.model && !rt.switched) Models.clearIssue(rt.feature.key, rt.provider, rt.model);
      return res;
    } catch (e) {
      if (e && e.code === 'AI_MODEL' && !opts.model && !opts.noFallback && canCall(0)) {
        var alt = Models.fallback(rt.feature.key, rt.provider, rt.model);
        if (alt) {
          var rt2 = Models.route(rt.feature.key, rt.provider + ':' + alt);
          rt2.level = rt.level;
          try {
            var res2 = call(rt2);
            res2.provider = rt2.provider;
            res2.feature = rt.feature.key;
            res2.fallbackFrom = rt.model;
            if (!rt.switched) Models.flagIssue(rt.feature.key, rt.provider, rt.model, alt, e.message);
            return res2;
          } catch (e2) {
            if (!rt.switched) Models.flagIssue(rt.feature.key, rt.provider, rt.model, '', e.message);
            e2.aiProvider = rt2.provider; e2.aiModel = rt2.model; e2.aiFeature = rt.feature.key;
            throw e2;
          }
        }
        if (!rt.switched) Models.flagIssue(rt.feature.key, rt.provider, rt.model, '', e.message);
      }
      if (e) { e.aiProvider = rt.provider; e.aiModel = rt.model; e.aiFeature = rt.feature.key; }
      throw e;
    }
  }

  /* ---------- 送るものの宣言（spec 1.3） ----------
   * AIの会社に何かを送るのは Ai.chat と Ai.transcribe だけです。呼ぶ側は、何を送るかを opts.send で必ず書きます：
   *   send: { mask, facilityIds, files?: 'consented', audio?: 'consented', unmasked?: 'roster' | 'connection-test' }
   * ・mask：Mask.build(facilityIds) で1回だけ作ったもの。置き換え（Mask.apply）と戻し（Mask.restore）は、この中だけで行う
   * ・文はすべて置き換える。置き換えないのは Ai.trusted(文) で包んだ部分（決まった指示・書類の説明・項目の名前・書き方）だけ
   * ・写真・PDF は files:'consented'（使う人がその場で選んだ）と、法人の設定 aiFiles が ask のときだけ
   * ・録音は audio:'consented' と useAudioAI。名簿（unmasked:'roster'）は aiRoster。接続テストは決まった文だけ
   * send がない呼び出しは AI_SEND_UNDECLARED（アプリの作りのまちがい。静的な確かめでも見つける）
   */
  /** 利用記録の「送る前の確かめ」（consent）の言葉 */
  var CONSENT_LABELS = {
    'masked-text': '文章（登録した名前は記号に置き換え）',
    'ai-file': '写真・PDFをそのまま（使う人がその場で選んだ）',
    audio: '録音をそのまま（使う人がその場で選んだ）',
    roster: '名簿をそのまま（名前の置き換えなし・使う人がその場で選んだ）',
    test: '接続テスト（決まった文だけ）'
  };
  function consentLabel(k) { return CONSENT_LABELS[k] || ''; }

  /** 「AIの利用ルール」の文（設定 aiPolicy、空なら AI_POLICY_DEFAULT）。名前の置き換えをしない設定のときは、最初にそのことを書く */
  function policyText() {
    var t = U.str(Settings.get('aiPolicy')).trim() || AI_POLICY_DEFAULT;
    return Settings.bool('maskNames') ? t : AI_MASK_OFF_POLICY + '\n' + t;
  }

  function undeclared() { return new AppError(ERROR_TEXT.AI_SEND_UNDECLARED, 'AI_SEND_UNDECLARED'); }
  function needsConsent(kind) { return new AppError(ERROR_TEXT.NEEDS_CONSENT, 'NEEDS_CONSENT', { kind: kind }); }

  /** 写真・PDFを「AIで読む」を使えるか（法人の設定 aiFiles が ask のときだけ。drive・空欄・ほかの値は「ドライブで読むだけ」） */
  function filesAllowed() { return /^ask$/i.test(U.str(Settings.get('aiFiles')).trim()); }

  /** send を確かめる（足りない・知らない書き方は、送る前に止める） */
  function checkSend(send, feature) {
    if (!send || typeof send !== 'object' || Array.isArray(send)) throw undeclared();
    if (send.unmasked !== undefined && send.unmasked !== 'roster' && send.unmasked !== 'connection-test') throw undeclared();
    // 置き換えをしない送り方は、決まった機能だけ（名簿の読み取り・接続テスト）
    if (send.unmasked === 'roster' && feature !== 'import') throw undeclared();
    if (send.unmasked === 'connection-test' && feature !== 'test') throw undeclared();
    return send;
  }

  /* ---------- 置き換えない部分の印（Ai.trusted） ---------- */
  var T_OPEN = '\uE000', T_MID = '\uE001', T_CLOSE = '\uE002', T_END = '\uE003';
  var T_ANY = /[\uE000-\uE003]/g;
  function nonce() {
    if (!NONCE) NONCE = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    return NONCE;
  }
  /**
   * 名前の置き換えをしない部分（決まった指示・書類の説明・項目の名前・書き方）の印。spec 1.3。
   * 印は実行ごとの合言葉つきなので、入力した文に同じ印を入れても「置き換えない部分」にはならない（印の文字は送る前に消す）。
   * 文をつなげても印は残るので、プロンプトを組み立てるときに部分ごとに包めます
   */
  function trusted(text) {
    var n = nonce();
    return T_OPEN + n + T_MID + U.str(text).replace(T_ANY, '') + T_CLOSE + n + T_END;
  }
  /**
   * 利用記録の sent に、そのままは残さない「アプリの決まった文」の長さ（これより長い Ai.trusted の部分は印にする）。
   * 決まった指示（BASE_RULES・書類の書き方のポイント・出力の形）は、どの呼び出しでも同じで、名前も記録の内容も入っていないので、
   * 利用記録には〔アプリの決まった指示 N字・指紋 …〕だけを残す（1行が何千字にもなり、月のシートがふくらまないように。WS-C の見直し）。
   * 項目の名前などの短い決まった文は、読みやすいようにそのまま残す
   */
  var LOG_FIXED_MIN = 120;
  function fixedMark(seg) {
    return '〔アプリの決まった指示 ' + seg.length + '字・指紋 ' + U.sha256Hex(seg).slice(0, 12) + '〕';
  }
  /**
   * 印の外の部分だけを置き換え（unmasked なら置き換えない）、印を外した文にする。
   * log（配列）を渡すと、利用記録に残す形を1つ足す：となり合う決まった文（あいだが空白・改行だけ）をひとまとまりにして、
   * 見出しの行（# ではじまる行）で区切ったまとまりのうち LOG_FIXED_MIN 字より長いものは〔アプリの決まった指示 N字・指紋 …〕にする
   * （指紋はそのまとまりの SHA-256 のはじめ 12 字。送った文の中の同じ位置の文とくらべられる）。
   * 決まった文でない部分（使う人の文・参考の記録・独自の書式の言葉など）と見出しはそのまま
   */
  function maskText(text, mask, unmasked, log) {
    text = U.str(text);
    var n = nonce();
    var re = new RegExp(T_OPEN + n + T_MID + '([\\s\\S]*?)' + T_CLOSE + n + T_END, 'g');
    var plain = function (s) {
      s = s.replace(T_ANY, '');
      return unmasked ? s : Mask.apply(s, mask);
    };
    var parts = [], last = 0, m;
    while ((m = re.exec(text))) {
      parts.push({ fixed: false, s: plain(text.slice(last, m.index)) });
      parts.push({ fixed: true, s: m[1] });
      last = re.lastIndex;
    }
    parts.push({ fixed: false, s: plain(text.slice(last)) });
    var out = parts.map(function (x) { return x.s; }).join('');
    if (log) {
      // 決まった文と、そのあいだの空白だけの部分をまとめる
      // 見出しの行（「# 保育者が話した・書いた内容」など）は、何の文かがわかるように印にしない。見出しのあいだのまとまりごとに見る
      var lout = '', run = null;
      var block = function (b) {
        var lead = /^\s*/.exec(b)[0], trail = /\s*$/.exec(b.slice(lead.length))[0];
        var core = b.slice(lead.length, b.length - trail.length);
        return core.length >= LOG_FIXED_MIN ? lead + fixedMark(core) + trail : b;
      };
      var flush = function () {
        if (!run) return;
        var lines = run.join('').split(/(?=\n)/), cur = '';
        lines.forEach(function (ln) {
          if (/^\n?#{1,3} /.test(ln)) { lout += block(cur) + ln; cur = ''; }
          else cur += ln;
        });
        lout += block(cur);
        run = null;
      };
      parts.forEach(function (x) {
        if (x.fixed || (run && !/\S/.test(x.s))) { (run = run || []).push(x.s); return; }
        flush();
        lout += x.s;
      });
      flush();
      log.push(lout);
    }
    return out;
  }

  /* ---------- 送るもの（置き換えたあとの文・ファイルの指紋） ---------- */
  function kindOfMime(mime) {
    mime = U.str(mime);
    if (/^image\//.test(mime)) return 'image';
    if (mime === 'application/pdf') return 'pdf';
    if (/^audio\//.test(mime)) return 'audio';
    return 'file';
  }
  function sha256Bytes(bytes) {
    return bytes && bytes.length ? U.hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)) : '';
  }
  /** 利用記録に残すファイルの情報（ファイルそのものは残さない） */
  function fileInfo(mime, name, bytes) {
    return { kind: kindOfMime(mime), name: U.truncate(U.str(name), 120), mime: U.str(mime), bytes: bytes ? bytes.length : 0, sha256: sha256Bytes(bytes) };
  }

  /**
   * 送る形にする：文は置き換え（印の部分はそのまま）、ファイルは名前を「image」「file.pdf」にする（ファイル名に名前が入っていることがあるため）。
   * 呼んだ側の messages は変えない
   */
  function prepare(messages, send, mask) {
    var unmasked = !!send.unmasked;
    var texts = [], logs = [], files = [];
    var out = (messages || []).map(function (m) {
      var c = m && m.content;
      if (!Array.isArray(c)) {
        var t = maskText(c, mask, unmasked, logs);
        texts.push(t);
        return { role: m.role, content: t };
      }
      return {
        role: m.role,
        content: c.map(function (x) {
          if (!x) return x;
          if (x.type === 'text') { var s = maskText(x.text, mask, unmasked, logs); texts.push(s); return { type: 'text', text: s }; }
          if (x.type === 'file') {
            var bytes = [];
            try { bytes = Utilities.base64Decode(U.str(x.data)); } catch (e) { bytes = []; }
            files.push(fileInfo(x.mime, x.name, bytes));
            return { type: 'file', mime: x.mime, data: x.data, name: kindOfMime(x.mime) === 'pdf' ? 'file.pdf' : 'image' };
          }
          return x;
        })
      };
    });
    return { messages: out, text: texts.join('\n\n'), logText: logs.join('\n\n'), files: files };
  }

  /** 送り方（利用記録の consent） */
  function consentOf(send, files, audio) {
    if (send.unmasked === 'connection-test') return 'test';
    if (send.unmasked === 'roster') return 'roster';
    if (audio) return 'audio';
    if (files.length) return 'ai-file';
    return 'masked-text';
  }

  /**
   * AIの会社に送ったもの（利用記録に残す。Logs.ai が res.sent・err.aiSent から入れる）
   * { text（置き換えたあとの文）, logText（利用記録に残す形：長いアプリの決まった指示を印にしたもの）, chars（送った文字数）,
   *   files: [{ kind, name, mime, bytes, sha256 }], consent, maskOn, masked, facilityIds }
   */
  function sentInfo(text, files, send, mask, audio, logText) {
    return {
      text: text, logText: logText === undefined ? text : logText, chars: text.length, files: files, consent: consentOf(send, files, audio),
      maskOn: !!(mask && mask.enabled), masked: mask ? mask.count : 0,
      facilityIds: [].concat(send.facilityIds || (mask && mask.facilityIds) || [])
    };
  }

  /**
   * 文章の生成
   * opts: { feature: 'draft' | 'refine' | 'consult' | 'vision' | 'template' | 'import' | 'summary' | 'analyze' | 'test',
   *         send: 上の「送るものの宣言」（必ず）,
   *         json: bool, maxTokens, model: '会社:モデル'（接続テスト用）, level: 0〜3（接続テスト用） }
   * 返り値：{ text（名前を戻した文。json のときは JSON の文字として戻す）, model, provider, feature, tokens, fallbackFrom?, sent }
   * 失敗したときも、AIの会社に向けて送っていたら err.aiSent に送ったものを入れる
   */
  function chat(messages, opts) {
    opts = opts || {};
    var send = checkSend(opts.send, opts.feature);
    var hasFiles = (messages || []).some(function (m) {
      return m && Array.isArray(m.content) && m.content.some(function (x) { return x && (x.type === 'file' || x.type === 'fileUri'); });
    });
    if (send.unmasked === 'roster' && !Settings.bool('aiRoster')) throw new AppError(ERROR_TEXT.ROSTER_AI_OFF, 'ROSTER_AI_OFF');
    if (hasFiles) {
      if (send.unmasked !== 'roster' && !filesAllowed()) throw new AppError(ERROR_TEXT.FILE_AI_OFF, 'FILE_AI_OFF');
      if (send.files !== 'consented' || send.unmasked === 'connection-test') throw needsConsent(send.unmasked === 'roster' ? 'roster' : 'file');
    }
    // 置き換えは、呼んだ側が作った1つの mask で（なければここで作る。名前が外に出ないほうに倒す）
    var mask = send.unmasked ? null : (send.mask || Mask.build(send.facilityIds || []));
    var prep = prepare(messages, send, mask);
    var sent = sentInfo(prep.text, prep.files, send, mask, false, prep.logText);
    var fk = opts.feature === 'test' ? 'refine' : (opts.feature || 'draft');
    var rt = Models.route(fk, opts.model);
    if (opts.level !== undefined) rt.level = opts.level;
    var o = { json: !!opts.json, maxTokens: opts.maxTokens || 0, media: fk === 'vision' || fk === 'template' || fk === 'import', model: opts.model, noFallback: opts.noFallback };
    var before = fetched, res;
    try {
      res = withFallback(rt, o, function (r) { return once(r, prep.messages, o); });
    } catch (e) {
      if (e && typeof e === 'object' && fetched > before) e.aiSent = sent;
      throw e;
    }
    if (mask) res.text = Mask.restore(res.text, mask, { json: !!opts.json });
    res.sent = sent;
    return res;
  }

  /* ---------- 音声の文字起こし ---------- */
  function audioMime(mime, name) {
    mime = U.str(mime).split(';')[0].trim().toLowerCase();
    if (/m4a|x-m4a|mp4|aac/.test(mime) || /\.(m4a|mp4|aac)$/i.test(name)) return 'audio/mp4';
    if (/mpeg|mp3/.test(mime) || /\.mp3$/i.test(name)) return 'audio/mpeg';
    if (/wav/.test(mime) || /\.wav$/i.test(name)) return 'audio/wav';
    if (/ogg/.test(mime) || /\.ogg$/i.test(name)) return 'audio/ogg';
    if (/flac/.test(mime)) return 'audio/flac';
    return 'audio/webm';
  }

  /** audio: { blob, bytes, size, base64 }（Ai.transcribe が1回だけ作る。getBytes() を何度も呼ばない） */
  function openaiTranscribe(rt, audio) {
    var blob = audio.blob, size = audio.size;
    if (size > OPENAI_AUDIO_MAX) throw err('録音が大きすぎます（GPT（OpenAI）の文字起こしは25MBまで）。録音を分けるか、短くしてからお試しください。', 'AI_TOO_LONG', { aiKind: 'tooLong' });
    var fam = rt.family || {};
    var payload = { file: blob, model: rt.model, prompt: VOCAB, response_format: 'json' };
    if (fam.languagesField === 'languages[]') payload['languages[]'] = 'ja';
    else payload.language = 'ja';
    var r, fixes = 0;
    for (;;) {
      r = request('openai', OPENAI + '/audio/transcriptions', { payload: payload, multipart: true });
      if (r.code === 200) break;
      if (r.cls.kind === 'param' && fixes < 2) {
        var p = U.str(r.cls.param) + ' ' + r.cls.msg;
        if (/language/.test(p) && (payload['languages[]'] || payload.language)) { delete payload['languages[]']; delete payload.language; fixes++; continue; }
        if (/prompt/.test(p) && payload.prompt) { delete payload.prompt; fixes++; continue; }
      }
      throw toError('openai', r, rt.model);
    }
    var data = r.json || {};
    var u = data.usage || {};
    var text = U.str(data.text);
    if (!text.trim()) throw err('録音から文字を読み取れませんでした。声が小さいか、無音だったかもしれません。', 'AI_EMPTY', { aiKind: 'empty' });
    return { text: text, model: rt.model, tokens: u.total_tokens || 0, seconds: u.seconds || 0 };
  }

  /** Gemini の Files API に音声を上げる（大きい録音用）。使い終わったら消す */
  function geminiUpload(audio, mime) {
    var bytes = audio.bytes;
    var start = request('gemini', GEMINI_UPLOAD, {
      payload: { file: { display_name: audio.blob.getName() || 'recording' } },
      headers: { 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(audio.size), 'X-Goog-Upload-Header-Content-Type': mime }
    });
    if (start.code !== 200) throw toError('gemini', start, '');
    var upUrl = start.headers['x-goog-upload-url'];
    if (!upUrl) throw err('録音をGemini（Google）に送れませんでした。もう一度お試しください。', 'AI_ERROR', { aiKind: 'other' });
    var up = request('gemini', upUrl, { raw: bytes, contentType: mime, headers: { 'X-Goog-Upload-Command': 'upload, finalize', 'X-Goog-Upload-Offset': '0' } });
    if (up.code !== 200) throw toError('gemini', up, '');
    var file = (up.json || {}).file || {};
    for (var i = 0; i < 30 && file.state === 'PROCESSING'; i++) {
      Utilities.sleep(2000);
      var g = request('gemini', GEMINI + '/' + file.name, { method: 'get' });
      if (g.code !== 200) throw toError('gemini', g, '');
      file = g.json || {};
    }
    if (file.state && file.state !== 'ACTIVE') throw err('録音の準備ができませんでした（' + file.state + '）。もう一度お試しください。', 'AI_ERROR', { aiKind: 'other' });
    return file;
  }

  function geminiTranscribe(rt, audio) {
    var blob = audio.blob, size = audio.size;
    if (size > GEMINI_FILE_MAX) throw err('録音が大きすぎます（45MBまで）。録音を分けるか、短くしてからお試しください。', 'AI_TOO_LONG', { aiKind: 'tooLong' });
    var mime = audioMime(blob.getContentType(), blob.getName());
    var prompt = '次の音声を、日本語で一字一句正確に文字起こししてください。話す人が変わったら改行してください。文字起こしした本文だけを返してください（説明や見出しは不要です）。\n' + VOCAB;
    var file = null, part;
    if (size > GEMINI_INLINE_MAX) {
      file = geminiUpload(audio, mime);
      part = { type: 'fileUri', mime: file.mimeType || mime, uri: file.uri };
    } else {
      part = { type: 'file', mime: mime, data: audio.base64 || Utilities.base64Encode(audio.bytes) };
    }
    try {
      var res = once(rt, [{ role: 'user', content: [part, { type: 'text', text: prompt }] }], { maxTokens: rt.maxTokens });
      return { text: res.text, model: res.model, tokens: res.tokens };
    } finally {
      if (file && file.name) { try { request('gemini', GEMINI + '/' + file.name, { method: 'delete' }); } catch (e) { /* 48時間で自動で消える */ } }
    }
  }

  /**
   * 音声の文字起こし。opts.send = { audio: 'consented', facilityIds }（spec 1.3）。
   * 録音はそのまま送るので（名前の置き換えはできない）、使う人がその場で選んだこと（audio:'consented'）と、法人の設定 useAudioAI が要ります。
   * opts.bytes・opts.base64：呼んだ側がもう持っている録音の中身（blob と同じもの）。本物の Apps Script では getBytes() のたびに大きな配列ができるので、
   * 20MB 近い録音でも中身の配列は1つだけにする（なければここで1回だけ読む）
   * 返り値：{ text, model, provider, tokens, sent }（sent.files に録音の種類・大きさ・指紋。録音そのものは残さない）
   */
  function transcribe(blob, opts) {
    opts = opts || {};
    var send = checkSend(opts.send, 'transcribe');
    if (!Settings.bool('useAudioAI')) throw new AppError(ERROR_TEXT.AUDIO_OFF, 'AUDIO_OFF');
    if (send.audio !== 'consented' || send.unmasked) throw needsConsent('audio');
    var bytes = opts.bytes || blob.getBytes();
    var audio = { blob: blob, bytes: bytes, size: bytes.length, base64: U.str(opts.base64) };
    var sent = sentInfo('', [fileInfo(blob.getContentType(), blob.getName(), bytes)], send, null, true);
    var rt = Models.route('transcribe', opts.model);
    var before = fetched, res;
    try {
      res = withFallback(rt, opts, function (r) { return r.provider === 'openai' ? openaiTranscribe(r, audio) : geminiTranscribe(r, audio); });
    } catch (e) {
      if (e && typeof e === 'object' && fetched > before) e.aiSent = sent;
      throw e;
    }
    res.sent = sent;
    return res;
  }

  /* ---------- モデルの確認・一覧 ---------- */
  /** そのモデルがキーで使えるか（お金のかからない確認） */
  function checkModel(p, id) {
    var url = p === 'openai' ? OPENAI + '/models/' + encodeURIComponent(id) : GEMINI + '/models/' + encodeURIComponent(id);
    var r = request(p, url, { method: 'get' });
    if (r.code === 200) return { ok: true };
    throw toError(p, r, id);
  }

  var OPENAI_SKIP = /transcribe|tts|realtime|live|audio|image|search|embedding|moderation|whisper|dall-e|sora|codex|deep-research|cyber|daybreak|-instruct|-pro\b|-pro-|-\d{4}-\d{2}-\d{2}$/;
  var GEMINI_SKIP = /embedding|embed|aqa|imagen|veo|image|tts|native-audio|live|lyria|omni|robotics|computer-use|learnlm|gemma/i;

  /** 各社の「モデルの一覧」を取得して、文章・文字起こしに使えるものだけ残す */
  function listModels(p) {
    var today = U.today();
    var ids = [];
    if (p === 'openai') {
      var r = request('openai', OPENAI + '/models', { method: 'get' });
      if (r.code !== 200) throw toError('openai', r, '');
      ((r.json || {}).data || []).forEach(function (m) {
        var id = U.str(m.id);
        if (m.shutdown_date && U.str(m.shutdown_date) <= today) return;
        var chat = /^(gpt-[4-9]|o[1-9])/.test(id) && !OPENAI_SKIP.test(id);
        var tr = /transcribe|^whisper-1$/.test(id) && !/live|realtime|diarize/.test(id);
        if (chat || tr) ids.push(id);
      });
    } else {
      var token = '', pages = 0;
      do {
        var g = request('gemini', GEMINI + '/models?pageSize=1000' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { method: 'get' });
        if (g.code !== 200) throw toError('gemini', g, '');
        var d = g.json || {};
        (d.models || []).forEach(function (m) {
          var id = U.str(m.baseModelId || m.name).replace(/^models\//, '');
          var methods = m.supportedGenerationMethods || [];
          if (methods.indexOf('generateContent') < 0) return;
          if (GEMINI_SKIP.test(id)) return;
          if (m.outputTokenLimit && m.outputTokenLimit < 8192) return;
          if (/-\d{3}$|-\d{2}-\d{4}$|-\d{4}-\d{2}-\d{2}$/.test(id)) return;
          if (!/^gemini-\d+(\.\d+)?-[a-z]+(-[a-z]+)?(-preview)?$/.test(id) && !/^gemini-[a-z-]+-latest$/.test(id)) return;
          if (ids.indexOf(id) < 0) ids.push(id);
        });
        token = d.nextPageToken || '';
      } while (token && ++pages < 5);
    }
    var hidden = AI_HIDDEN_IDS[p] || [];
    var extra = ids.filter(function (id) { return !Models.find(p, id) && hidden.indexOf(id) < 0; });
    return { ids: ids.slice(0, 150), extra: extra.slice(0, 60) };
  }

  return {
    chat: chat, transcribe: transcribe, trusted: trusted, hasKey: hasKey, contentWithFiles: contentWithFiles, checkModel: checkModel, listModels: listModels,
    sanitize: sanitize, audioMime: audioMime, reset: reset, filesAllowed: filesAllowed, consentLabel: consentLabel, policyText: policyText,
    _classify: classify, _pickEffort: pickEffort, _geminiThinking: geminiThinking
  };
})();

/**
 * 名前の置き換え
 * AIに送る前に、登録された園児・職員の名前を [子ども1] [職員1] のような記号に置き換え、
 * 返ってきた文章で元の名前に戻します。置き換えと戻しは Ai.chat の中だけで行います（spec 1.3。呼ぶ側は Mask.build で作って渡すだけ）。
 *
 * 置き換える名前（spec 1.3「Wider mask」）：
 *  ・その園の子ども（在籍していない子・削除した子も。前の記録や参考資料に名前が残るため）
 *  ・その園の職員（止めた人・削除した人も）と、前にその園にいた職員（pastFacilityIds）
 *  ・本部・管理者（園に関係なく、いつも）
 * 置き換えない名前（Mask.stoplist）：法人の園とクラスの名前。子どもが「さくら」でも「さくら保育園」「さくら組」はそのまま
 */
var Mask = (function () {
  // 名字・名前だけ（短い名前）は、あとに呼び名・役職がつくときだけ置き換える（「美香先生」「美香主任」「田中園長」「山田くん」）
  var HONORIFICS = ['ちゃん', 'くん', '君', 'さん', '様', 'ちゃ', 'たん', '先生', '主任', '副園長', '園長'];

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function uniq(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (x) { x = U.str(x).trim(); if (x && !seen[x]) { seen[x] = true; out.push(x); } });
    return out;
  }

  /**
   * 1つの記録に結びつかない呼び出し（相談・文章を整える・書式の文・法人の資料など）の置き換えの範囲：
   * その人が扱える園（ctx.facilities）。空なら利用中のすべての園（置き換えは名前を隠すだけで、見られる範囲は広げない）。
   * first を渡すと、その園を先にする（記号の番号がその園の子どもから始まる）
   */
  function scope(ctx, first) {
    var ids = uniq([first].concat((ctx && ctx.facilities) || []));
    return ids.length ? ids : Auth.activeFacilityIds();
  }

  /**
   * 置き換える名前の一覧を作る（1回の呼び出しで1つ。Ai.chat が使う）。
   * facilityIds が空なら、利用中のすべての園。opts.stoplist：ほかに置き換えない言葉（なくてよい）
   * → { list, map, count, enabled, facilityIds }
   */
  function build(facilityIds, opts) {
    opts = opts || {};
    var ids = uniq(facilityIds);
    if (!ids.length) ids = Auth.activeFacilityIds();
    var m = { list: [], map: {}, count: 0, enabled: Settings.bool('maskNames'), facilityIds: ids };
    if (!m.enabled) return m;
    var fset = {};
    ids.forEach(function (f) { fset[f] = true; });
    var n = 0;
    Db.all('children').forEach(function (c) {
      // 在籍していない子・削除した子も置き換える（前の年度の記録・参考資料に名前が残る）
      if (!fset[c.facilityId] || !U.str(c.name).trim()) return;
      n++;
      var token = '[子ども' + n + ']';
      // 名字だけ・カタカナ書きは、それぞれ別の記号にする（戻すときは記号ごとに、はじめに当たった書き方に戻すので、
      // 同じ記号にすると「山田さん」が「山田 はなさん」、「ハナ」が「はな」に戻ってしまうため）
      var own = {};
      variantsOf(c.name, c.kana, c.nickname).forEach(function (v) {
        var tk = token;
        if (v.own) { if (!own[v.s]) { n++; own[v.s] = '[子ども' + n + ']'; } tk = own[v.s]; }
        m.list.push({ s: v.s, any: v.any, token: tk });
      });
    });
    var k = 0;
    Db.all('users').forEach(function (u) {
      var name = U.str(u.name).trim();
      if (!name) return;
      var role = Auth.roleKey(u.role);
      var past = U.list(u.pastFacilityIds).some(function (f) { return fset[f]; });
      // 止めた人・削除した人も。本部・管理者は、どの園の文でも
      if (!fset[u.facilityId] && !past && role !== 'hq' && role !== 'admin') return;
      k++;
      var token = '[職員' + k + ']';
      m.list.push({ s: name.replace(/[\s　]+/g, ''), any: true, token: token });
      if (/[\s　]/.test(name)) {
        m.list.push({ s: name, any: true, token: token });
        var parts = name.split(/[\s　]+/);
        // 「田中先生」「田中さん」「美香先生」のように、名字・名前だけに呼び名がつくとき
        if (parts[0].length >= 2) m.list.push({ s: parts[0], any: false, token: token });
        if (parts[parts.length - 1].length >= 2) m.list.push({ s: parts[parts.length - 1], any: false, token: token });
      }
    });
    m.list = m.list.filter(function (v) { return v.s && v.s.length >= 2; });
    // 置き換えない言葉。人の呼び方とまったく同じ言葉は外す（名前が外に出ないほうに倒す。置き換えても戻すので文は変わらない）
    var names = {};
    m.list.forEach(function (v) { names[v.s] = true; });
    stoplist(ids).concat(U.list(opts.stoplist)).forEach(function (s) {
      if (s.length >= 2 && !names[s]) m.list.push({ s: s, stop: true });
    });
    // 長い順（同じ長さなら置き換えない言葉が先）。正規表現は左から順に試すので、その位置でいちばん長いものに当たる
    m.list.sort(function (a, b) { return b.s.length - a.s.length || (b.stop ? 1 : 0) - (a.stop ? 1 : 0); });
    return m;
  }

  /** ひらがなをカタカナに（「はな」→「ハナ」。名前をカタカナで書いたときも置き換える） */
  function kata(s) {
    return U.str(s).replace(/[\u3041-\u3096]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); });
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
        // 名字だけ（「山田くん」「山田さん（はなちゃんのお母さん）」）：呼び名がつくときだけ
        if (parts.length > 1 && parts[0]) out.push({ s: parts[0], any: false, own: true });
      }
    });
    U.list(nickname).forEach(function (nk) {
      nk = nk.replace(/(ちゃん|くん|君|さん)$/, '');
      if (nk) out.push({ s: nk, any: nk.length >= 3 });
    });
    // ひらがなの名前・呼び名のカタカナ書き（「ハナちゃん」「ヤマダハナ」）
    out.slice().forEach(function (v) {
      if (/[\u3041-\u3096]/.test(v.s)) out.push({ s: kata(v.s), any: v.any, own: true });
    });
    return out;
  }

  /**
   * 文の先頭から順に、その位置で一番長い名前を記号に置き換える（「山田はなちゃん」→「[子ども1]ちゃん」）。
   * 置き換えない言葉（園・クラスの名前）に当たったら、そのまま残して先へ進む（「さくら保育園」の「さくら」は置き換えない）
   */
  function apply(text, m) {
    text = U.str(text);
    if (!m || !m.enabled || !m.list.length || !text) return text;
    if (!m.by) index(m);
    // 文の先頭から1文字ずつ、その文字で始まる名前（長い順）だけをくらべる（名前が何万あっても、文の長さ×その文字の名前の数。
    // 1つの大きな正規表現にすると、法人ぜんたいの分析で何十秒もかかったため。決まりは前と同じ：その位置でいちばん長いもの）
    var out = '', last = 0, i = 0, n = text.length;
    while (i < n) {
      var list = m.by[text.charAt(i)];
      var hit = null;
      if (list) {
        for (var k = 0; k < list.length; k++) {
          var v = list[k];
          if (text.substr(i, v.s.length) === v.s && after(text, i + v.s.length, v)) { hit = v; break; }
        }
      }
      if (!hit) { i++; continue; }
      var token = m.lookup[hit.s];
      if (token) {
        out += text.slice(last, i) + token;
        m.count++;
        if (!m.map[token]) m.map[token] = hit.s;
        last = i + hit.s.length;
      }
      i += hit.s.length;
    }
    return last ? out + text.slice(last) : text;
  }

  /** 名前の一覧を、はじめの文字ごとに分ける（同じ名前の2つ目からは除く。記号は、その名前のいちばんはじめのもの） */
  function index(m) {
    m.lookup = {};
    m.by = {};
    var seen = {};
    m.list.forEach(function (v) {
      if (!(v.s in m.lookup)) m.lookup[v.s] = v.stop ? '' : v.token;
      // 同じ言葉で同じ条件のものは1つだけ（呼び名がなくても置き換える any があれば、呼び名がつくときだけのものは要らない）
      var key = v.s + '\u0000' + (v.stop ? 's' : v.any ? 'a' : (v.onlyBefore || 'h'));
      if (seen[key] || (!v.stop && seen[v.s + '\u0000a'])) return;
      seen[key] = true;
      var c = v.s.charAt(0);
      (m.by[c] || (m.by[c] = [])).push(v);
    });
  }

  /** 名前のあとの決まり（呼び名・役職がつくときだけ、など）を満たすか */
  function after(text, j, v) {
    if (v.stop || v.any) return true;
    if (v.onlyBefore) return new RegExp('^(?:' + v.onlyBefore + ')').test(text.slice(j, j + 20));
    for (var h = 0; h < HONORIFICS.length; h++) if (text.substr(j, HONORIFICS[h].length) === HONORIFICS[h]) return true;
    return false;
  }

  /**
   * 記号を元の名前に戻す。opts.json：JSON の文字の中に戻す（名前に「"」などがあっても JSON がこわれないように）
   * 知らない記号（AIが作った [子ども9] など）はそのまま
   */
  function restore(text, m, opts) {
    text = U.str(text);
    if (!m || !m.enabled) return text;
    var json = !!(opts && opts.json);
    return text.replace(/[\[［](子ども|職員)(\d+)[\]］]/g, function (all, kind, num) {
      var name = m.map['[' + kind + num + ']'];
      if (!name) return all;
      return json ? JSON.stringify(name).slice(1, -1) : name;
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

  /**
   * 置き換えない名前：法人の園とクラスの名前（削除したものも。前の記録に残るため）。
   * 子どもの名前が「さくら」でも「さくら保育園」「さくら組」を記号にしないため（spec 1.3）。
   * ほかの園の名前が文に出ることもあるので、facilityIds の園だけでなく法人のすべての園・クラスを守る（facilityIds の園を先に並べる）。
   * 「さくら保育園」は「さくら園」も守る
   */
  function stoplist(facilityIds) {
    var first = {};
    (facilityIds || []).forEach(function (f) { first[f] = true; });
    var out = [], seen = {};
    var add = function (s) {
      s = U.str(s).trim();
      [s, s.replace(/[\s　]+/g, '')].forEach(function (x) {
        if (x.length >= 2 && !seen[x]) { seen[x] = true; out.push(x); }
      });
      var short = /^(.+?)(保育園|保育所|こども園|子ども園|幼稚園|保育室)$/.exec(s);
      if (short && short[1].length >= 1 && !seen[short[1] + '園']) { seen[short[1] + '園'] = true; out.push(short[1] + '園'); }
    };
    var facs = Db.all('facilities');
    var classes = Db.all('classes');
    [true, false].forEach(function (mine) {
      facs.forEach(function (f) { if (!!first[f.id] === mine) add(f.name); });
      classes.forEach(function (c) { if (!!first[c.facilityId] === mine) add(c.name); });
    });
    return out;
  }

  return { build: build, scope: scope, stoplist: stoplist, apply: apply, restore: restore, restoreDeep: restoreDeep };
})();

var GS_V_Ai = '6.0.0';
