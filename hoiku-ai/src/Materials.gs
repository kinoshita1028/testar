/**
 * ほいくAI — 園の資料（方針・年間計画・マニュアル・過去のおたよりなど）
 *
 * v6 で Master.gs から移しました。spec 1.3（I2）：
 *  ・「保存する」は AI を呼ばない。要約は、書いた要約か、本文のはじめ（120字）
 *  ・「AIで要約して保存」（aiSummary:true のときだけ）は、本文の名前を記号に置き換えてから AI の会社に送る。
 *    要約できなくても資料は保存し、summaryNote で知らせる。書いてあった要約（手で書いた・前の AI の要約）は消さない（なければ本文のはじめ）
 *  ・前の版の画面（aiSummary を送らない）からの保存は、AI を呼ばない
 *  ・summaryBy（要約の作り方）：ai＝AIで要約 / user＝手で書いた / text＝本文のはじめ
 */
/** 園の資料（方針・年間計画・マニュアル・過去のおたよりなど） */
var Materials = (function () {
  var CATEGORIES = ['保育方針・理念', '年間計画・行事予定', 'マニュアル・手順', '過去のおたより・文書', '研修資料', 'その他'];

  function visible(ctx) {
    return Db.all('materials').filter(function (m) { return m.facilityId === 'ALL' || ctx.facilities.indexOf(m.facilityId) >= 0; });
  }

  function list(p, ctx) {
    var rows = visible(ctx).filter(function (m) { return p.deleted ? m.deleted : !m.deleted; });
    if (p.category) rows = rows.filter(function (m) { return m.category === p.category; });
    if (p.q) {
      var q = U.str(p.q).toLowerCase();
      rows = rows.filter(function (m) { return (m.title + ' ' + m.summary + ' ' + m.tags + ' ' + m.text).toLowerCase().indexOf(q) >= 0; });
    }
    rows.sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : -1; });
    return rows.map(function (m) {
      return { id: m.id, facilityId: m.facilityId, category: m.category, title: m.title, summary: m.summary, tags: m.tags, updatedAt: m.updatedAt, createdBy: m.createdBy, length: U.str(m.text).length, deleted: m.deleted };
    });
  }

  function get(p, ctx) {
    var m = Db.get('materials', p.id);
    if (!m || (m.facilityId !== 'ALL' && ctx.facilities.indexOf(m.facilityId) < 0)) throw new AppError('資料が見つかりません。', 'NOT_FOUND');
    var o = {};
    Object.keys(m).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = m[k]; });
    o.canEdit = canEdit(ctx, m);
    return o;
  }

  function canEdit(ctx, m) {
    if (m.facilityId === 'ALL') return ctx.can.manageCorp;
    return ctx.facilities.indexOf(m.facilityId) >= 0 && (m.createdBy === ctx.email || ctx.can.editOthers);
  }

  /** AIで要約できなかったときの知らせ。[本文のはじめにしたとき, 書いてあった要約を残したとき] */
  var SUMMARY_NOTES = {
    fail: ['AIの要約ができなかったため、本文のはじめを要約にしました。', 'AIの要約ができなかったため、要約は書いてあったものを残しました。'],
    off: ['AIで要約することは、法人の設定で止められています。本文のはじめを要約にしました。', 'AIで要約することは、法人の設定で止められています。要約は書いてあったものを残しました。'],
    nokey: ['AIの設定がまだ終わっていないため、本文のはじめを要約にしました。', 'AIの設定がまだ終わっていないため、要約は書いてあったものを残しました。']
  };

  /** 本文をAIで要約する（名前は記号に置き換えて送る）→ { summary, tokensLeft }。できなければ null */
  function aiSummary(text, title, facilityId, ctx) {
    var T = Ai.trusted;
    // 法人共通の資料は、その人が扱えるすべての園（なければ利用中のすべての園）の名前を置き換える
    var scope = facilityId === 'ALL' ? Mask.scope(ctx) : Mask.scope(ctx, facilityId);
    var logFacility = facilityId === 'ALL' ? '本部' : facilityId;
    var prompt = T('次の資料を、保育園の職員が後で探しやすいように120字以内で要約してください。要約だけを返してください。\n---\n') + U.truncate(text, 8000);
    try {
      var res = Ai.chat([{ role: 'user', content: prompt }], { feature: 'summary', send: { mask: Mask.build(scope), facilityIds: scope } });
      var summary = U.truncate(res.text.trim(), 200);
      Logs.ai(ctx, { feature: '資料の要約', facilityId: logFacility, instruction: '資料を要約（「AIで要約して保存」）', input: title, output: summary, res: res });
      return summary ? { summary: summary, tokensLeft: !!res.tokensLeft } : null;
    } catch (e) {
      // 要約できなくても資料の保存は続ける（失敗は記録に残す）
      Logs.ai(ctx, { feature: '資料の要約', facilityId: logFacility, instruction: '資料を要約（「AIで要約して保存」）', input: title, err: e });
      return null;
    }
  }

  /**
   * 資料を保存する。p: { item: { id?, facilityId, category, title, text, summary, tags, fileUrl }, aiSummary?: true }
   * AIを呼ぶのは aiSummary === true のときだけ（前の版の画面・「保存する」は呼ばない）→ 資料（＋ summaryNote）
   */
  function save(p, ctx) {
    // 前の版の画面は { item } で送る。{ title, text } だけの形も、資料として読む（どちらも aiSummary がなければ AI は呼ばない）
    var m = p.item && typeof p.item === 'object' ? p.item : p;
    var facilityId = m.facilityId || ctx.facilityId;
    if (facilityId === 'ALL') Auth.assert(ctx.can.manageCorp, '法人共通の資料を登録できるのは本部・管理者です。');
    else Auth.assertFacility(ctx, facilityId);
    if (!U.str(m.title).trim()) throw new AppError('タイトルを入れてください。');
    if (!U.str(m.text).trim()) throw new AppError('資料の内容を入れてください（文章の貼り付けか、ファイルの読み込み）。');
    var before0 = null;
    if (m.id) {
      // ほかの園の資料と、ない資料は同じ答え（get・remove と同じ。IDで探られないように）。知らない ID で新しい資料を作らない（見直し1・G2）
      before0 = Db.get('materials', m.id);
      if (!before0 || (before0.facilityId !== 'ALL' && ctx.facilities.indexOf(before0.facilityId) < 0)) throw new AppError('資料が見つかりません。', 'NOT_FOUND');
      Auth.assert(canEdit(ctx, before0), 'この資料を変えられるのは登録した人か、主任・園長です。');
    }
    var summary = U.str(m.summary).trim();
    var summaryBy = summary ? (before0 && summary === U.str(before0.summary).trim() && before0.summaryBy ? before0.summaryBy : 'user') : 'text';
    var note = '', tokensLeft = false;
    if (p.aiSummary === true) {
      var why = !Settings.bool('aiSummary') ? 'off' : (!Ai.hasKey() ? 'nokey' : '');
      if (!why) {
        var made = aiSummary(m.text, U.str(m.title).trim(), facilityId, ctx);
        if (made) { summary = made.summary; summaryBy = 'ai'; tokensLeft = made.tokensLeft; } else why = 'fail';
      }
      if (why) {
        // 要約できなかった：送られてきた要約（手で書いた・いまの AI の要約）は残す。空なら、前に保存した要約（本文のはじめから作ったものは除く）。
        // どちらもなければ本文のはじめ（下の item で作る）
        if (!summary && before0) {
          var prev = U.str(before0.summary).trim();
          var bodyStart = before0.summaryBy === 'text' || (!before0.summaryBy && prev === U.truncate(before0.text, 120).trim());
          if (prev && !bodyStart) { summary = prev; summaryBy = before0.summaryBy || 'user'; }
        }
        if (!summary) summaryBy = 'text';
        note = SUMMARY_NOTES[why][summary ? 1 : 0];
      }
    }
    var item = {
      facilityId: facilityId, category: CATEGORIES.indexOf(m.category) >= 0 ? m.category : 'その他', title: U.str(m.title).trim(),
      text: U.str(m.text), summary: summary || U.truncate(m.text, 120), summaryBy: summaryBy, tags: U.str(m.tags), fileUrl: U.str(m.fileUrl),
      updatedBy: ctx.email, updatedAt: U.now()
    };
    var withNote = function (o) { if (note) o.summaryNote = note; if (tokensLeft) o.tokensLeft = true; return o; };
    var before = before0;
    if (before) {
      Db.update('materials', m.id, item);
      var b = {}, a = {};
      ['facilityId', 'category', 'title', 'text', 'summary', 'tags'].forEach(function (k) { b[k] = before[k]; a[k] = item[k]; });
      var changed = History.diff(b, a);
      if (changed.length) History.add(ctx, 'materials', m.id, facilityId, '更新', b, a, changed);
      Logs.op(ctx, '資料を更新', m.id, item.title, facilityId);
      return withNote(get({ id: m.id }, ctx));
    }
    item.id = U.id('D');
    item.createdBy = ctx.email;
    item.createdAt = U.now();
    item.deleted = false;
    Db.insert('materials', item);
    History.add(ctx, 'materials', item.id, facilityId, '作成', {}, { title: item.title, category: item.category }, ['title', 'category']);
    Logs.op(ctx, '資料を登録', item.id, item.title, facilityId);
    return withNote(get({ id: item.id }, ctx));
  }

  function remove(p, ctx) {
    var m = Db.get('materials', p.id);
    // ほかの園の資料は、ないときと同じ答え方にする（IDで探られないように。WS-B）
    if (!m || (m.facilityId !== 'ALL' && ctx.facilities.indexOf(m.facilityId) < 0)) throw new AppError('資料が見つかりません。', 'NOT_FOUND');
    Auth.assert(canEdit(ctx, m));
    Db.update('materials', m.id, { deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'materials', m.id, m.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '資料を削除', m.id, m.title, m.facilityId);
    return true;
  }

  return { list: list, get: get, save: save, remove: remove, CATEGORIES: CATEGORIES, canEdit: canEdit };
})();

var GS_V_Materials = '6.0.0';
