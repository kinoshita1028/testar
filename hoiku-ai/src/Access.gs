/**
 * ほいくAI — だれがどの記録を見られるか・直せるか（決まりはこのファイルに1つだけ）
 *
 * 記録を読むところは、すべて Access.canView / assertView / filter を通します。
 * 見られない記録は「ない」のと同じに扱い、IDを指定されても NOT_FOUND を返します（あるかどうかを探られないように）。
 *
 * F0 の中身は今までと同じ「同じ園なら見られる」です。担当クラス・前に担当したクラス・進級・本部の書類などの
 * 細かい決まりは WS-B が入れます（spec 1.2）。
 */
var Access = {
  /** 記録を見られるか */
  canView: function (ctx, rec) {
    // WS-B fills this in（担当クラス・staffView・前のクラス・進級・別保存の元・本部の書類）
    return !!rec && Access.readFacilities(ctx).indexOf(rec.facilityId) >= 0;
  },

  /** 見られなければ「見つからない」と同じエラーにする（ないときも同じ） */
  assertView: function (ctx, rec) {
    if (!rec || !Access.canView(ctx, rec)) throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
    return rec;
  },

  /** 一覧から、見られる記録だけを残す */
  filter: function (ctx, rows) {
    return (rows || []).filter(function (r) { return Access.canView(ctx, r); });
  },

  /** 記録を書き換えられるか */
  canEdit: function (ctx, rec) {
    // WS-B fills this in（hqEdit・担当クラス・共有アカウント）
    if (!Access.canView(ctx, rec)) return false;
    if (rec.createdBy === ctx.email) return true;
    if (ctx.can.editOthers) return true;
    if (rec.classId && ctx.classIds.indexOf(rec.classId) >= 0) return true;
    return false;
  },

  /** 新しく作れるか（園・書類の種類・クラス） */
  canCreate: function (ctx, facilityId, docType, classId) {
    // WS-B fills this in（CLASS_NOT_MINE・hqEdit・本部の書類）。いまは今までと同じく「担当する園なら作れる」
    return !!facilityId && ctx.facilities.indexOf(facilityId) >= 0;
  },

  /** 書類の見られる範囲（class＝担当クラスの書類 / facility＝園全体の書類） */
  typeView: function (docType, template) {
    // WS-B fills this in（独自の書式の view）
    if (template && (template.view === 'class' || template.view === 'facility')) return template.view;
    return (DOC_TYPES[docType] || {}).view || 'facility';
  },

  /** 記録を読める園 */
  readFacilities: function (ctx) {
    return (ctx && (ctx.readFacilities || ctx.facilities)) || [];
  },

  /**
   * v6 への更新：職員1人分（spec 2.7-3）。Setup.migrateV6 がロックの中で1行ずつ呼ぶ（Setup.rowStep の説明を見てください）。
   * → 職員の行に書く patch か null。お知らせの印は tx.banner(key, value)
   */
  migrate: function (user, tx) {
    // WS-B fills this in（担当範囲が空欄の管理者 → *・主任と保育者の auditor を外す（操作記録とお知らせ））
    return null;
  },

  /** 「この人に見える範囲」（access.preview） */
  preview: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  }
};

var GS_V_Access = '6.0.0';
