/**
 * ほいくAI — 利用記録（AIへの指示・相談の内容、操作）と変更履歴
 *
 * ・AI利用記録：誰が・いつ・どの機能で・どんな指示と内容をAIに渡し、何が返ったか
 * ・操作記録：保存・提出・確認・削除・復元・利用記録の閲覧など
 * ・変更履歴：記録や書式の「変更前／変更後」を項目ごとに保存し、選んだ項目だけ元に戻せるようにする
 * 記録は月（変更履歴は年）ごとのシートに分けて保存します。
 */
var Logs = (function () {
  var LIMIT = 45000;

  /** 長すぎる内容はドライブに全文を保存し、シートには先頭とリンクを残す */
  function fit(text, label) {
    text = U.str(text);
    if (text.length <= LIMIT) return text;
    var url = '';
    try {
      var folder = Folders.get(['利用記録の全文', U.month()]);
      var f = folder.createFile(Utilities.newBlob(text, 'text/plain', label + '_' + U.now() + '.txt'));
      url = f.getUrl();
    } catch (e) { url = '(保存できませんでした)'; }
    return text.slice(0, LIMIT - 200) + '\n…（長いため省略。全文：' + url + '）';
  }

  /**
   * AIの利用記録。entry.res（Ai.chat の返り値）や entry.err（失敗したときのエラー）を渡すと、
   * 会社・モデル・トークン数・エラーを自動で入れます。失敗も必ず記録します。
   */
  function ai(ctx, entry) {
    try {
      var res = entry.res || null, e = entry.err || null;
      if (e) {
        entry.ok = false;
        entry.error = entry.error || U.str(e.message || e);
        if (entry.output === undefined) entry.output = entry.error;
      }
      var provider = entry.provider || (res && res.provider) || (e && e.aiProvider) || '';
      var model = entry.model || (res && res.model) || (e && e.aiModel) || '';
      var note = res && res.fallbackFrom ? '選んだモデル（' + res.fallbackFrom + '）が使えなかったため、' + model + ' で作りました' : '';
      Db.insert('aiLog', {
        id: U.id('AI'), at: U.now(),
        email: ctx ? ctx.email : Auth.email(), name: ctx ? ctx.name : '', role: ctx ? ctx.roleLabel : '',
        facilityId: entry.facilityId || (ctx ? ctx.facilityId : '') || '本部',
        feature: entry.feature || '', instruction: fit(entry.instruction, 'instruction'),
        input: fit(entry.input, 'input'), output: fit(entry.output, 'output'),
        model: model, tokens: entry.tokens || (res && res.tokens) || 0, masked: entry.masked || 0,
        refId: entry.refId || '', ok: entry.ok !== false,
        provider: provider ? (AI_PROVIDERS[provider] ? AI_PROVIDERS[provider].label : provider) : '',
        error: fit(entry.error || note, 'error')
      });
    } catch (e) {
      console.error('AIログを保存できませんでした: ' + e);
    }
  }

  function op(ctx, action, target, detail, facilityId) {
    try {
      Db.insert('opLog', {
        id: U.id('OP'), at: U.now(), email: ctx ? ctx.email : Auth.email(), name: ctx ? ctx.name : '',
        facilityId: facilityId || (ctx ? ctx.facilityId : '') || '本部',
        action: action, target: target || '', detail: fit(typeof detail === 'string' ? detail : JSON.stringify(detail || ''), 'detail')
      });
    } catch (e) {
      console.error('操作ログを保存できませんでした: ' + e);
    }
  }

  return { ai: ai, op: op, fit: fit };
})();

/** 変更履歴と復元 */
var History = (function () {
  var ENTITY_LABELS = {
    records: '記録', templates: '書式', materials: '資料', facilities: '園', classes: 'クラス',
    users: '職員', children: '園児', threads: '相談'
  };

  /** 2つの「平らなオブジェクト」の違い */
  function diff(before, after) {
    var keys = {};
    Object.keys(before || {}).forEach(function (k) { keys[k] = true; });
    Object.keys(after || {}).forEach(function (k) { keys[k] = true; });
    var changed = [];
    Object.keys(keys).forEach(function (k) {
      if (k.charAt(0) === '_') return;
      if (U.norm((before || {})[k]) !== U.norm((after || {})[k])) changed.push(k);
    });
    return changed;
  }

  function add(ctx, entity, entityId, facilityId, action, before, after, fields) {
    var b = {}, a = {};
    (fields || []).forEach(function (k) {
      if (before && before[k] !== undefined) b[k] = before[k];
      if (after && after[k] !== undefined) a[k] = after[k];
    });
    if (!fields) { b = before || {}; a = after || {}; }
    var entry = {
      id: U.id('H'), at: U.now(), email: ctx.email, name: ctx.name, entity: entity, entityId: entityId,
      facilityId: facilityId || '', action: action, fields: (fields || Object.keys(a)).join(','),
      before: shrink(b), after: shrink(a)
    };
    Db.insert('history', entry);
    return entry;
  }

  /**
   * 記録の状態の変わりめ（提出・確認・差し戻し・開き直し など）を残す（WS-A。spec 2.4）。
   * 画面の「変更の記録」には「状態」の1項目として出し、くわしいこと（版・提出の回・確認した人）は after に入れる。メールアドレスは入れない
   * extra.approval：{ type, roleLabel, title, name, at, comment, step, edited, reason }
   */
  function addStatus(ctx, rec, action, fromStatus, toStatus, extra) {
    var after = { status: toStatus };
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] !== undefined) after[k] = extra[k]; });
    var entry = {
      id: U.id('H'), at: U.now(), email: ctx.email, name: ctx.name, entity: 'records', entityId: rec.id,
      facilityId: rec.facilityId || '', action: action, fields: 'status', before: { status: fromStatus }, after: shrink(after)
    };
    Db.insert('history', entry);
    return entry;
  }

  function shrink(obj) {
    var s = JSON.stringify(obj || {});
    if (s.length < Db.CELL_LIMIT - 1000) return obj;
    var o = {};
    Object.keys(obj).forEach(function (k) {
      var v = U.norm(obj[k]);
      o[k] = v.length > 8000 ? v.slice(0, 8000) + '…（省略）' : obj[k];
    });
    return o;
  }

  /** ある対象の変更履歴（新しい順） */
  function listFor(entity, entityId) {
    var out = [];
    Db.parts('history').forEach(function (p) {
      var name = Db.partName('history', p);
      Db.whereEquals('history', 'entityId', entityId, name).forEach(function (h) {
        if (h.entity === entity) { h.part = p; out.push(h); }
      });
    });
    out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
    return out;
  }

  function getEntry(id, part) {
    var parts = part ? [part] : Db.parts('history');
    for (var i = 0; i < parts.length; i++) {
      var h = Db.get('history', id, Db.partName('history', parts[i]));
      if (h) { h.part = parts[i]; return h; }
    }
    return null;
  }

  return { diff: diff, add: add, addStatus: addStatus, listFor: listFor, getEntry: getEntry, LABELS: ENTITY_LABELS };
})();

/** ドライブのフォルダ */
var Folders = (function () {
  function root() {
    var id = Props.get('FOLDER_ID');
    if (id) {
      try { return DriveApp.getFolderById(id); } catch (e) { /* 作り直す */ }
    }
    var f = DriveApp.createFolder(APP_NAME + 'のファイル');
    Props.set('FOLDER_ID', f.getId());
    return f;
  }
  function child(parent, name) {
    var it = parent.getFoldersByName(name);
    return it.hasNext() ? it.next() : parent.createFolder(name);
  }
  function get(path) {
    var f = root();
    (path || []).forEach(function (n) { if (n) f = child(f, String(n)); });
    return f;
  }
  return { root: root, get: get };
})();

var GS_V_Log = '6.0.0';
