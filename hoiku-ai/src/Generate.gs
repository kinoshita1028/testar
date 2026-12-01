/**
 * ほいくAI — AIで書類の下書きを作る・文章を整える・音声や資料を文字にする
 */
var Generate = (function () {

  var BASE_RULES = [
    'あなたは、日本の保育園・認定こども園で働く人の書類作成を手伝う、経験豊富なアシスタントです。',
    '保育所保育指針・幼保連携型認定こども園教育・保育要領の考え方をふまえます。',
    '守ること：',
    '・保育者が話した・書いた内容と参考資料にある事実だけを使う。人数・時刻・出来事・子どもの発言など、入力にない事実を作らない。',
    '・足りない情報は空欄にするか「（要確認：○○）」と書き、missing に挙げる。',
    '・子どもを肯定的にとらえ、具体的に書く。診断のような表現や決めつけはしない。',
    '・[子ども1] [職員1] のような記号は名前の置き換えです。記号はそのまま使い、勝手に名前を作らない。',
    '・話し言葉の「えーと」「あの」などは取り除き、書き言葉に整える。'
  ].join('\n');

  function facilityInfo(facilityId) {
    var f = Db.get('facilities', facilityId) || {};
    return f;
  }

  function classInfo(classId) {
    if (!classId) return null;
    return Db.all('classes').filter(function (c) { return c.id === classId; })[0] || null;
  }

  /** 印刷枠の大きさから、入る文字数の目安を出す */
  function capacity(tpl, key) {
    var boxes = (tpl.print && tpl.print.boxes || []).filter(function (b) { return b.field === key && (b.row === null || b.row === undefined); });
    if (!boxes.length) return 0;
    var b = boxes[0];
    var pt = 9 * 0.3528; // 9ポイント相当のmm
    var perLine = Math.floor(b.w / pt);
    var lines = Math.floor(b.h / (pt * 1.4));
    return Math.max(10, Math.floor(perLine * lines * 0.85));
  }

  /**
   * 「振り返りで書く項目・列」（stage: 'review'）の書き方。計画の段階で、実際にあったことを作らないように（spec 1.1-11）。
   * 段階（計画／振り返り）に合わせて項目を外すのは WS-C（記録の stage を見る）。F0 は、入力にないときは空欄にするよう伝えるだけ
   * （前の版と同じく、週の終わりに入力があれば評価・反省も下書きできる）
   */
  var REVIEW_HINT = '振り返りで書く（実際にあったこと）。入力に情報がなければ空欄';

  function describeFields(tpl) {
    return tpl.fields.map(function (f) {
      var s = '- key: "' + f.key + '" ／ 名前: ' + f.label;
      if (f.type === 'table') {
        s += ' ／ 形式: 表（配列）。各行は {' + (f.rows ? '"row": 行の見出し, ' : '') + f.columns.map(function (c) {
          return '"' + c.key + '": ' + c.label + (c.stage === 'review' ? '（' + REVIEW_HINT + '）' : '');
        }).join(', ') + '}';
        if (f.rows) s += ' ／ 行は「' + f.rows.join('・') + '」の順で ' + f.rows.length + '行';
      } else if (f.type === 'select') {
        s += ' ／ 形式: 次のどれか1つ（' + f.options.join('、') + '）';
      } else if (f.type === 'date') {
        s += ' ／ 形式: 日付 YYYY-MM-DD';
      } else if (f.type === 'datetime') {
        s += ' ／ 形式: 日時 YYYY-MM-DDTHH:MM';
      } else if (f.type === 'month') {
        s += ' ／ 形式: 年月 YYYY-MM';
      } else if (f.type === 'text') {
        s += ' ／ 形式: 1行の短い文字';
      } else {
        s += ' ／ 形式: 文章（改行可）';
      }
      var cap = capacity(tpl, f.key);
      if (cap) s += ' ／ 目安: ' + cap + '字以内（印刷枠に入る量）';
      if (f.required) s += ' ／ 必須';
      if (f.stage === 'review') s += ' ／ ' + REVIEW_HINT;
      if (f.hint) s += ' ／ 補足: ' + f.hint;
      if (f.aiHint) s += ' ／ 書き方: ' + f.aiHint;
      return s;
    }).join('\n');
  }

  function resolveRefs(refs, ctx) {
    var texts = [];
    var total = 0;
    (refs || []).forEach(function (r) {
      if (total > 24000) return;
      var t = '';
      if (r.kind === 'record') {
        var ids = (r.ids || (r.id ? [r.id] : [])).slice(0, 40);
        t = Records.asText(ctx, ids, ids.length > 10 ? 700 : 3000).text;
      } else if (r.kind === 'material') {
        (r.ids || [r.id]).forEach(function (id) {
          var m = Db.get('materials', id);
          if (m && !m.deleted && (m.facilityId === 'ALL' || ctx.facilities.indexOf(m.facilityId) >= 0)) {
            t += '【資料】' + m.title + '\n' + U.truncate(m.text || m.summary, 6000) + '\n';
          }
        });
      } else if (r.kind === 'text') {
        t = (r.title ? '【' + r.title + '】\n' : '') + U.truncate(r.text, 12000);
      }
      if (t) {
        texts.push({ title: r.label || r.title || '参考資料', text: t });
        total += t.length;
      }
    });
    return texts;
  }

  /**
   * 書類の下書き
   * p: { docType, templateId, facilityId, classId, date, input, instruction, refs, current, fillMode }
   */
  function draft(p, ctx) {
    var facilityId = p.facilityId || ctx.facilityId;
    Auth.assertFacility(ctx, facilityId);
    var dt = DOC_TYPES[p.docType];
    if (!dt) throw new AppError('書類の種類が正しくありません。');
    var tpl = Templates.resolve(p.docType, facilityId, p.templateId, ctx);
    var fac = facilityInfo(facilityId);
    var cls = classInfo(p.classId);
    var refs = resolveRefs(p.refs, ctx);
    var mask = Mask.build([facilityId]);

    var input = U.str(p.input).trim();
    if (!input && !refs.length && !U.str(p.instruction).trim()) {
      throw new AppError('話した内容やメモ、参考にする資料のどれかを入れてください。');
    }
    var current = p.current && Object.keys(p.current).some(function (k) { return U.norm(p.current[k]).replace(/[\[\]{}",:]|row/g, '').trim(); }) ? p.current : null;

    var lines = [];
    lines.push('# 作る書類');
    lines.push(dt.label + '（書式：' + tpl.name + '）');
    lines.push('');
    lines.push('# 書き方のポイント');
    lines.push(dt.guide);
    lines.push('');
    lines.push('# 園・クラスの情報');
    lines.push('園：' + (fac.name || '') + (fac.kind ? '（' + fac.kind + '）' : ''));
    if (fac.policy) lines.push('保育方針：' + U.truncate(fac.policy, 600));
    if (cls) lines.push('クラス：' + cls.name + (cls.age ? '（' + cls.age + '）' : '') + (cls.count ? '・' + cls.count + '名' : ''));
    if (p.date) lines.push('日付：' + U.dateJa(p.date) + '（' + p.date + '）');
    lines.push('');
    lines.push('# 項目（この key で返す）');
    lines.push(describeFields(tpl));
    if (refs.length) {
      lines.push('');
      lines.push('# 参考資料');
      refs.forEach(function (r) { lines.push('## ' + r.title); lines.push(Mask.apply(r.text, mask)); });
    }
    if (current) {
      lines.push('');
      lines.push('# いま書かれている内容');
      lines.push(Mask.apply(JSON.stringify(current), mask));
      lines.push(p.fillMode === 'all'
        ? '（新しい入力をふまえて、全体を書き直してください）'
        : '（すでに書かれている項目はそのまま返し、空いている項目と、新しい入力で追記すべき項目だけを書いてください）');
    }
    lines.push('');
    lines.push('# 保育者が話した・書いた内容');
    lines.push(input ? Mask.apply(input, mask) : '（なし。参考資料から作ってください）');
    if (U.str(p.instruction).trim()) {
      lines.push('');
      lines.push('# 追加の指示');
      lines.push(Mask.apply(p.instruction, mask));
    }
    lines.push('');
    lines.push('# 出力');
    lines.push('JSONオブジェクトだけを返してください。形式：{"fields": {各key: 値}, "title": "書類の短いタイトル（不要なら空）", "missing": ["確認が必要なこと"], "note": "保育者へのひとこと（任意・50字以内）"}');

    var messages = [
      { role: 'system', content: BASE_RULES },
      { role: 'user', content: lines.join('\n') }
    ];
    var res;
    try {
      res = Ai.chat(messages, { feature: 'draft', json: true });
    } catch (e) {
      Logs.ai(ctx, { feature: dt.label + 'の下書き', facilityId: facilityId, instruction: U.str(p.instruction), input: input, err: e, refId: p.recordId || '' });
      throw e;
    }
    var data;
    try {
      data = U.extractJson(res.text);
    } catch (e2) {
      Logs.ai(ctx, { feature: dt.label + 'の下書き', facilityId: facilityId, instruction: U.str(p.instruction), input: input, output: res.text, res: res, err: e2, refId: p.recordId || '' });
      throw e2;
    }
    data = Mask.restoreDeep(data, mask);
    var fields = data.fields || {};
    var out = {};
    tpl.fields.forEach(function (f) {
      var v = fields[f.key];
      if (v === undefined || v === null) return;
      if (f.type === 'table') {
        if (!Array.isArray(v)) return;
        out[f.key] = v.map(function (row, i) {
          var o = {};
          if (f.rows) o.row = f.rows[i];
          f.columns.forEach(function (c) { o[c.key] = U.str(row && (row[c.key] !== undefined ? row[c.key] : row[c.label])); });
          return o;
        });
      } else if (f.type === 'select') {
        var sv = U.str(v);
        out[f.key] = f.options.indexOf(sv) >= 0 ? sv : (f.options.filter(function (o) { return sv && (o.indexOf(sv) >= 0 || sv.indexOf(o) >= 0); })[0] || (sv ? 'その他' : ''));
        if (f.options.indexOf(out[f.key]) < 0) out[f.key] = '';
      } else {
        out[f.key] = U.str(v);
      }
    });
    if (tpl.fields.some(function (f) { return f.key === dt.dateKey; }) && !out[dt.dateKey] && p.date) {
      out[dt.dateKey] = dt.fields.filter(function (f) { return f.key === dt.dateKey; })[0].type === 'month' ? p.date.slice(0, 7) : p.date;
    }
    Logs.ai(ctx, {
      feature: dt.label + 'の下書き', facilityId: facilityId,
      instruction: 'AIで' + dt.label + 'の下書きを作る' + (p.instruction ? '／指示：' + p.instruction : '') + (refs.length ? '／参考：' + refs.map(function (r) { return r.title; }).join('、') : ''),
      input: input, output: JSON.stringify({ fields: out, missing: data.missing }, null, 1),
      res: res, masked: mask.count, refId: p.recordId || ''
    });
    return {
      fields: out, title: U.str(data.title), missing: (data.missing || []).map(String).slice(0, 10),
      note: U.str(data.note), masked: mask.count
    };
  }

  var REFINE = {
    polish: '誤字脱字や言い回しを直し、読みやすく整えてください。内容（事実）は変えないでください。',
    shorten: '大事な点を残して、短くまとめてください。',
    expand: '入力にない事実は加えずに、表現を具体的にし、保育者の意図や子どもの育ちの視点を補ってください。',
    soften: '保護者が受け取りやすい、やわらかく温かい表現にしてください。',
    formal: '失礼のない、ていねいな表現にしてください（かたくなりすぎないように）。',
    easy: '日本語が得意でない保護者にも伝わる「やさしい日本語」にしてください。一文を短く、むずかしい言葉は言いかえ、漢字にはひらがなで読みがなを（ ）で添えてください。日時・持ち物は箇条書きに。',
    translate: '次の言語に翻訳してください：{lang}。日付・時刻・持ち物・金額は正確に。園の名前や行事名は意味が伝わるように。',
    fit: '{n}字以内に収まるように要約してください。大事な事実は残してください。',
    positive: '子どもの姿を肯定的にとらえた表現に言いかえてください。事実は変えないでください。'
  };

  /** 文章を整える */
  function refine(p, ctx) {
    var text = U.str(p.text);
    if (!text.trim()) throw new AppError('整える文章がありません。');
    var facilityId = p.facilityId || ctx.facilityId;
    var how = REFINE[p.action] || REFINE.polish;
    how = how.replace('{lang}', p.lang || '英語').replace('{n}', p.maxChars || 200);
    if (p.action === 'shorten' && p.maxChars) how += '（' + p.maxChars + '字以内）';
    var mask = Mask.build(ctx.facilities.indexOf(facilityId) >= 0 ? [facilityId] : []);
    var label = (DOC_TYPES[p.docType] || {}).label || '';
    var prompt = [
      (label ? '「' + label + '」の' : '') + (p.fieldLabel ? '「' + p.fieldLabel + '」の欄の' : '') + '文章です。',
      how,
      '整えた文章だけを返してください。説明や前置きは不要です。',
      '',
      '---',
      Mask.apply(text, mask)
    ].join('\n');
    var res;
    try {
      res = Ai.chat([{ role: 'system', content: BASE_RULES }, { role: 'user', content: prompt }], { feature: 'refine' });
    } catch (e) {
      Logs.ai(ctx, { feature: '文章を整える', facilityId: facilityId, instruction: how, input: text, err: e, refId: p.recordId || '' });
      throw e;
    }
    var out = Mask.restore(res.text.trim().replace(/^---\s*/, ''), mask);
    Logs.ai(ctx, {
      feature: '文章を整える', facilityId: facilityId, instruction: how + (p.fieldLabel ? '（' + p.fieldLabel + '）' : ''),
      input: text, output: out, res: res, masked: mask.count, refId: p.recordId || ''
    });
    return { text: out };
  }

  /** 録音した音声を文字にする */
  function transcribe(p, ctx) {
    if (!Settings.bool('useAudioAI')) throw new AppError(ERROR_TEXT.AUDIO_OFF, 'AUDIO_OFF');
    // ブラウザの録音は 'data:audio/webm;codecs=opus;base64,…' のように付け足しがつくので、それも読めるようにする
    var d = U.dataUrl(p.dataUrl);
    if (!d || !d.data) throw new AppError('音声を読み取れませんでした。もう一度録音してください。');
    var mime = Ai.audioMime(d.mime, p.name);
    var ext = { 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/webm': 'webm' }[mime] || 'webm';
    var bytes = Utilities.base64Decode(d.data);
    var kb = Math.round(bytes.length / 1024);
    if (bytes.length < 200) throw new AppError('音声が短すぎました。もう一度お試しください。');
    var blob = Utilities.newBlob(bytes, mime, 'voice.' + ext);
    var label = '音声 ' + (p.seconds ? Math.round(p.seconds) + '秒' : '') + '（' + kb + 'KB・' + mime + '）';
    var res;
    try {
      res = Ai.transcribe(blob);
    } catch (e) {
      Logs.ai(ctx, { feature: '音声の文字起こし', facilityId: p.facilityId, instruction: '録音を文字にする', input: label, err: e });
      throw e;
    }
    Logs.ai(ctx, { feature: '音声の文字起こし', facilityId: p.facilityId, instruction: '録音を文字にする', input: label, output: res.text, res: res });
    return { text: res.text };
  }

  /** ファイル・写真から文字を取り出す */
  function extract(p, ctx) {
    var d = U.dataUrl(p.dataUrl);
    if (!d) throw new AppError('ファイルを読み取れませんでした。');
    var mime = d.mime;
    var name = p.name || 'file';
    var bytes = Utilities.base64Decode(d.data);
    var blob = Utilities.newBlob(bytes, mime, name);
    var text = '', method = '';
    if (/^text\/|json|csv/.test(mime) || /\.(txt|csv|md|tsv)$/i.test(name)) {
      text = blob.getDataAsString('UTF-8');
      if (/�/.test(text)) text = blob.getDataAsString('Shift_JIS');
      method = 'テキスト';
    } else if (/^image\//.test(mime)) {
      text = visionText(p.dataUrl, name, p.purpose, ctx);
      method = 'AIで写真を読み取り';
    } else if (/pdf/.test(mime)) {
      try { text = Files.convertToText(blob, 'application/vnd.google-apps.document'); method = 'ドライブで読み取り'; } catch (e) { text = ''; }
      if (!text.trim()) { text = visionText(p.dataUrl, name, p.purpose, ctx); method = 'AIでPDFを読み取り'; }
    } else if (/word|officedocument\.wordprocessing|msword|rtf|opendocument\.text/.test(mime) || /\.(docx?|rtf|odt)$/i.test(name)) {
      text = Files.convertToText(blob, 'application/vnd.google-apps.document'); method = 'ドライブで変換';
    } else if (/sheet|excel|spreadsheet/.test(mime) || /\.(xlsx?|ods)$/i.test(name)) {
      text = Files.convertToText(blob, 'application/vnd.google-apps.spreadsheet'); method = 'ドライブで変換';
    } else if (/presentation|powerpoint/.test(mime) || /\.(pptx?|odp)$/i.test(name)) {
      text = Files.convertToText(blob, 'application/vnd.google-apps.presentation'); method = 'ドライブで変換';
    } else {
      throw new AppError('このファイルの形式は読み込めません。写真・PDF・Word・Excel・テキストのファイルをお使いください。');
    }
    Logs.op(ctx, 'ファイルを読み込み', name, method + '（' + U.str(text).length + '字）', p.facilityId);
    return { text: U.str(text).trim(), method: method, name: name };
  }

  function visionText(dataUrl, name, purpose, ctx) {
    var prompt = '画像（またはPDF）に書かれている文字を、できるだけそのまま書き起こしてください。表は「項目：内容」の形にしてください。手書きで読めない部分は「（判読不可）」と書いてください。' +
      (purpose ? '\n用途：' + purpose : '') + '\n書き起こした文章だけを返してください。';
    var res;
    try {
      res = Ai.chat([{ role: 'user', content: Ai.contentWithFiles(prompt, [{ dataUrl: dataUrl, name: name }]) }], { feature: 'vision' });
    } catch (e) {
      Logs.ai(ctx, { feature: '資料の読み取り', instruction: '写真・PDFの文字を書き起こす', input: name, err: e });
      throw e;
    }
    Logs.ai(ctx, { feature: '資料の読み取り', instruction: '写真・PDFの文字を書き起こす', input: name, output: res.text, res: res });
    return res.text;
  }

  return { draft: draft, refine: refine, transcribe: transcribe, extract: extract, capacity: capacity, BASE_RULES: BASE_RULES };
})();

/** ドライブの変換機能でファイルを文字にする */
var Files = {
  convertToText: function (blob, googleMime) {
    if (typeof Drive === 'undefined' || !Drive.Files) throw new AppError('ドライブの高度なサービスが有効になっていません。');
    var folder = Folders.get(['作業用']);
    var file = Drive.Files.create({ name: 'tmp_' + blob.getName(), mimeType: googleMime, parents: [folder.getId()] }, blob, { ocrLanguage: 'ja' });
    try {
      var exportMime = googleMime === 'application/vnd.google-apps.spreadsheet' ? 'text/csv' : 'text/plain';
      var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + file.id + '/export?mimeType=' + encodeURIComponent(exportMime), {
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
      });
      if (res.getResponseCode() !== 200) throw new AppError('ファイルを文字に変換できませんでした。');
      return res.getContentText('UTF-8');
    } finally {
      try { DriveApp.getFileById(file.id).setTrashed(true); } catch (e) { /* 片づけ失敗は無視 */ }
    }
  }
};

var GS_V_Generate = '6.0.0';
