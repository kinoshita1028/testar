/**
 * ほいくAI — 園の資料（方針・年間計画・マニュアル・過去のおたよりなど）
 *
 * v6 で Master.gs から移しました（中身は今までと同じ）。AIで要約するかどうかを選べるようにするのは WS-C です（spec 1.3）。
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

  function save(p, ctx) {
    var m = p.item || {};
    var facilityId = m.facilityId || ctx.facilityId;
    if (facilityId === 'ALL') Auth.assert(ctx.can.manageCorp, '法人共通の資料を登録できるのは本部・管理者です。');
    else Auth.assertFacility(ctx, facilityId);
    if (!U.str(m.title).trim()) throw new AppError('タイトルを入れてください。');
    if (!U.str(m.text).trim()) throw new AppError('資料の内容を入れてください（文章の貼り付けか、ファイルの読み込み）。');
    var summary = U.str(m.summary);
    if (!summary && Ai.hasKey()) {
      try {
        var res = Ai.chat([{ role: 'user', content: '次の資料を、保育園の職員が後で探しやすいように120字以内で要約してください。要約だけを返してください。\n---\n' + U.truncate(m.text, 8000) }], { feature: 'summary' });
        summary = U.truncate(res.text.trim(), 200);
        Logs.ai(ctx, { feature: '資料の要約', facilityId: facilityId, instruction: '資料を要約', input: m.title, output: summary, res: res });
      } catch (e) {
        // 要約できなくても資料の保存は続ける（失敗は記録に残す）
        Logs.ai(ctx, { feature: '資料の要約', facilityId: facilityId, instruction: '資料を要約', input: m.title, err: e });
        summary = U.truncate(m.text, 120);
      }
    }
    var item = {
      facilityId: facilityId, category: CATEGORIES.indexOf(m.category) >= 0 ? m.category : 'その他', title: U.str(m.title).trim(),
      text: U.str(m.text), summary: summary || U.truncate(m.text, 120), tags: U.str(m.tags), fileUrl: U.str(m.fileUrl),
      updatedBy: ctx.email, updatedAt: U.now()
    };
    var before = m.id ? Db.get('materials', m.id) : null;
    if (before) {
      Auth.assert(canEdit(ctx, before), 'この資料を変えられるのは登録した人か、主任・園長です。');
      Db.update('materials', m.id, item);
      var b = {}, a = {};
      ['facilityId', 'category', 'title', 'text', 'summary', 'tags'].forEach(function (k) { b[k] = before[k]; a[k] = item[k]; });
      var changed = History.diff(b, a);
      if (changed.length) History.add(ctx, 'materials', m.id, facilityId, '更新', b, a, changed);
      Logs.op(ctx, '資料を更新', m.id, item.title, facilityId);
      return get({ id: m.id }, ctx);
    }
    item.id = U.id('D');
    item.createdBy = ctx.email;
    item.createdAt = U.now();
    item.deleted = false;
    Db.insert('materials', item);
    History.add(ctx, 'materials', item.id, facilityId, '作成', {}, { title: item.title, category: item.category }, ['title', 'category']);
    Logs.op(ctx, '資料を登録', item.id, item.title, facilityId);
    return get({ id: item.id }, ctx);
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
