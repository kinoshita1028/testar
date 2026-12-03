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
   * 記録する園（サーバーで決める。spec 1.3）：画面から来た園は、その人が扱える園のときだけ使う（Auth.assertFacility）。
   * '本部' はそのまま（いくつもの園にまたがる仕事・法人の資料）。ほかは、その人の園（なければ本部）
   */
  function aiFacility(ctx, fid) {
    fid = U.str(fid);
    if (fid === '本部') return fid;
    if (!ctx) return fid || '本部';
    if (fid) {
      try { Auth.assertFacility(ctx, fid); return fid; } catch (x) { /* 扱えない園の名前では残さない */ }
    }
    return ctx.facilityId || '本部';
  }

  /** 参考にした記録・資料（利用記録に残す形）：{ records, materials, texts, dropped }（dropped＝見られないため外した数） */
  function refsOf(r) {
    if (!r || typeof r !== 'object') return undefined;
    var ids = function (v) { return (Array.isArray(v) ? v : []).slice(0, 100).map(U.str); };
    return { records: ids(r.records), materials: ids(r.materials), texts: Number(r.texts) || 0, dropped: Number(r.dropped) || 0 };
  }

  /**
   * AIの利用記録。entry.res（Ai.chat の返り値）や entry.err（失敗したときのエラー）を渡すと、
   * 会社・モデル・トークン数・エラーを自動で入れます。失敗も必ず記録します。
   * v6（spec 1.3・2.4）：実際にAIの会社へ送ったもの（res.sent、失敗したときは err.aiSent）を、呼ぶ側にまかせずここで入れます。
   *  sent（名前を置き換えたあとの文。長いときはドライブに全文）・sentHash（SHA-256）・sentChars・files（種類・名前・形式・大きさ・指紋。ファイルそのものは残さない）・
   *  consent（送り方）・maskOn（名前を置き換えたか）・refs（entry.refs）・facilityIds
   * input・instruction は今までどおり、使う人が書いたままの文（指名された人が確かめるため）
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
      var sent = entry.sent || (res && res.sent) || (e && e.aiSent) || null;
      var row = {
        id: U.id('AI'), at: U.now(),
        email: ctx ? ctx.email : Auth.email(), name: ctx ? ctx.name : '', role: ctx ? ctx.roleLabel : '',
        facilityId: aiFacility(ctx, entry.facilityId),
        feature: entry.feature || '', instruction: fit(entry.instruction, 'instruction'),
        input: fit(entry.input, 'input'), output: fit(entry.output, 'output'),
        model: model, tokens: entry.tokens || (res && res.tokens) || 0, masked: entry.masked || (sent && sent.masked) || 0,
        refId: entry.refId || '', ok: entry.ok !== false,
        provider: provider ? (AI_PROVIDERS[provider] ? AI_PROVIDERS[provider].label : provider) : '',
        error: fit(entry.error || note, 'error')
      };
      if (sent) {
        // 残すのは、名前を置き換えたあとの文のうち、使う人の文・参考にした記録・書式の文など（指名された人が確かめるもの）。
        // 長いアプリの決まった指示は〔アプリの決まった指示 N字・指紋 …〕の印にする（Ai の logText。1行を小さくして、月のシートと
        // 利用記録の確認を軽くする。WS-C の見直し）。sentHash・sentChars は、残したこの文の指紋と字数（シートの文とくらべられる）。
        // 長いときはドライブに全文（Logs.fit）
        var text = U.str(sent.logText !== undefined ? sent.logText : sent.text);
        row.sent = fit(text, 'sent');
        row.sentHash = text ? U.sha256Hex(text) : '';
        row.sentChars = text.length;
        row.files = (sent.files || []).slice(0, 20).map(function (f) {
          return { kind: U.str(f.kind), name: U.truncate(U.str(f.name), 120), mime: U.str(f.mime), bytes: Number(f.bytes) || 0, sha256: U.str(f.sha256) };
        });
        row.consent = U.str(sent.consent);
        row.maskOn = !!sent.maskOn;
      }
      var refs = refsOf(entry.refs);
      if (refs) row.refs = refs;
      // 関係する園：呼んだ側が書いたもの（いくつもの園の分析など）。なければ記録する園（本部のときは、名前を置き換えた園の範囲）
      var fids = entry.facilityIds || (row.facilityId !== '本部' ? [row.facilityId] : (sent && sent.facilityIds) || []);
      row.facilityIds = (Array.isArray(fids) ? fids : U.list(fids)).slice(0, 50).join(',');
      Db.insert('aiLog', row);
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
  /** 変更前・変更後の1つのセルの上限（JSON の文字数。Db.CELL_LIMIT より小さく）と、切ったときの印（WS-E。spec 5.7） */
  var BUDGET = 45000;
  var SHRINK_MARK = '…（長いため一部だけ記録）';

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
  function addStatus(ctx, rec, action, fromStatus, toStatus, extra, id) {
    var after = { status: toStatus };
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] !== undefined) after[k] = extra[k]; });
    var entry = {
      // id：決まった ID にしたいとき（v6への更新：途中で切れてやり直しても二重に足さない）。省くと新しい ID
      id: id || U.id('H'), at: U.now(), email: ctx.email, name: ctx.name, entity: 'records', entityId: rec.id,
      facilityId: rec.facilityId || '', action: action, fields: 'status', before: { status: fromStatus }, after: shrink(after)
    };
    Db.insert('history', entry);
    return entry;
  }

  /**
   * 変更前・変更後を1つのセルに入る大きさにする（WS-E。spec 5.7）。JSON が budget（省くと BUDGET＝4万5千字）をこえるあいだ、
   * いちばん長い値から順に切って「…（長いため一部だけ記録）」を付ける。こえなければ obj をそのまま返す。
   * 記録の内容そのものは切らない（RecordSave.sizeCheck が書く前に確かめる）。切れるのは変更の記録だけ
   */
  function shrink(obj, budget) {
    budget = Number(budget) || BUDGET;
    if (!obj || typeof obj !== 'object') return obj;
    if (JSON.stringify(obj).length <= budget) return obj;
    var o = {}, done = {};
    Object.keys(obj).forEach(function (k) { o[k] = obj[k]; });
    for (var guard = 0; guard < 100; guard++) {
      var total = JSON.stringify(o).length;
      if (total <= budget) break;
      var big = null, bigLen = -1;
      Object.keys(o).forEach(function (k) {
        var n = JSON.stringify(o[k] === undefined ? null : o[k]).length;
        if (!done[k] && n > bigLen) { big = k; bigLen = n; }
      });
      if (big === null) break;
      var text = U.norm(o[big]);
      if (isShrunk(text)) text = text.slice(0, text.length - SHRINK_MARK.length);
      // JSON にすると長くなる文字（改行・" など）もあるので、こえた分を JSON の長さとの割合で見積もり、少し多めに切る
      var cut = Math.ceil((total - budget) * text.length / Math.max(1, bigLen)) + SHRINK_MARK.length + 20;
      var keep = text.length - cut;
      if (keep <= 0) { keep = 0; done[big] = true; }
      o[big] = text.slice(0, keep) + SHRINK_MARK;
    }
    return o;
  }

  /** shrink で切った値か（元に戻すとき、切れた値で上書きしないように使う） */
  function isShrunk(v) {
    var s = U.norm(v);
    return s.length >= SHRINK_MARK.length && s.slice(s.length - SHRINK_MARK.length) === SHRINK_MARK;
  }

  /**
   * 元に戻す前の確かめ（Restore.apply）：選んだ項目の「変更前」が shrink で切った値なら HISTORY_SHRUNK
   * （切れた値で上書きすると、表の項目がこわれたり、長い文が短くなったりするため。WS-E。spec 5.7）
   */
  function assertRestorable(entry, keys) {
    var cut = (keys || []).filter(function (k) { return isShrunk(((entry && entry.before) || {})[k]); });
    if (!cut.length) return;
    var more = cut.length < (keys || []).length ? 'ほかの項目は、この項目を外すと元に戻せます。' : '';
    throw new AppError(ERROR_TEXT.HISTORY_SHRUNK + more, 'HISTORY_SHRUNK', { keys: cut });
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

  return {
    diff: diff, add: add, addStatus: addStatus, listFor: listFor, getEntry: getEntry, LABELS: ENTITY_LABELS,
    shrink: shrink, isShrunk: isShrunk, assertRestorable: assertRestorable, BUDGET: BUDGET, SHRINK_MARK: SHRINK_MARK
  };
})();

/**
 * ドライブのフォルダ。
 * アプリのフォルダ（FOLDER_ID）は、開けないことがあっても、すぐには作り直さない（見直し1・G4）：
 *  - ドライブは、ときどき一時的なエラーを返す → 少し待ってもう一度。それでもだめなら、わけを伝えて断る（FOLDER_ID は変えない）
 *  - 持ち主でないアカウント（スプレッドシートのメニューを押したほかの管理者）は開けない → 作らずに断る（その人のドライブに2つ目ができないように）
 *  - 作り直すのは、持ち主のアカウントで、2回とも「見つからない」と言われたとき（ほんとうに消されたフォルダ）だけ。操作記録に残す
 */
var Folders = (function () {
  /** 一時的なエラーらしいか（サーバーのエラー・時間切れ・回数の上限） */
  function transient(e) {
    return /server error|try again|timed? ?out|rate limit|too many|service|internal|backend|しばらく|サーバー|時間|上限/i.test(U.str(e && e.message || e));
  }
  /** いま動いているアカウントがアプリの持ち主か（持ち主がまだ決まっていない初めての初期設定は、持ち主として扱う） */
  function runByOwner() {
    var owner = U.str(Props.get('OWNER_EMAIL')).trim().toLowerCase();
    if (!owner) return true;
    var me = '';
    try { me = U.str(Session.getEffectiveUser().getEmail()).trim().toLowerCase(); } catch (e) { me = ''; }
    return !!me && me === owner;
  }
  function create(reason) {
    var f = DriveApp.createFolder(APP_NAME + 'のファイル');
    Props.set('FOLDER_ID', f.getId());
    if (reason) { try { Logs.op(Shares.sysCtx(), 'アプリのフォルダを作り直した', f.getId(), reason); } catch (e) { /* 記録できなくても続ける */ } }
    return f;
  }
  function root() {
    var id = Props.get('FOLDER_ID');
    if (!id) {
      if (!runByOwner()) throw new AppError(ERROR_TEXT.FOLDER_OPEN, 'FOLDER_OPEN', { reason: 'notOwner' });
      return create('');
    }
    var err = null;
    for (var i = 0; i < 2; i++) {
      try { return DriveApp.getFolderById(id); } catch (e) { err = e; }
      if (i === 0) { try { Utilities.sleep(800); } catch (e2) { /* 待てない */ } }
    }
    if (!runByOwner() || transient(err)) throw new AppError(ERROR_TEXT.FOLDER_OPEN, 'FOLDER_OPEN', { reason: runByOwner() ? 'transient' : 'notOwner' });
    return create('前のフォルダ（' + id + '）が見つからなかったため：' + U.truncate(U.str(err && err.message || err), 80));
  }
  /** 動作の点検：アプリのフォルダを開けるか（作り直さない）→ { ok, id, message } */
  function check() {
    var id = Props.get('FOLDER_ID');
    if (!id) return { ok: false, id: '', message: 'アプリのフォルダがまだありません' };
    try { DriveApp.getFolderById(id); return { ok: true, id: id, message: '' }; }
    catch (e) { return { ok: false, id: id, message: U.truncate(U.str(e && e.message || e), 120) }; }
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
  return { root: root, get: get, check: check };
})();

var GS_V_Log = '6.0.0';
