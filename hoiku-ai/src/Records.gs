/**
 * ほいくAI — 書類・記録（日誌、週案、連絡文、園だより、行事、ヒヤリハット、会議録…）の入口
 *
 * 一覧用の情報は「記録」シート、内容は「記録の内容」シートに分けて保存します。
 * 保存のたびに変わった項目を「変更履歴」に残し、項目を選んで元に戻せます。
 *
 * このファイルは入口だけです。中身は次のファイルにあります（v6 で分けました）。
 *  RecordLife.gs … 保存・提出・確認・削除・元に戻す（WS-A）
 *  RecordRead.gs … 一覧・1件・参考資料の候補・件数のもと（WS-B）
 *  RecordSave.gs … 内容を整える・タイトル・新しい記録を作る（WS-E）
 *  RecordFind.gs … 同じ書類を探す・自分の書類の件数（WS-D）
 * どの関数も、呼ばれたときに中身のファイルを参照します（ファイルを読み込む順番に関係しないように）。
 * 各ストリームは、自分のブロックの中にだけ行を足します（行の終わりはいつもカンマ）。
 */
var Records = {
  // ==== F0 ====
  /** ホームに出す件数（記録のシートは1回だけ読む） */
  counts: function (ctx) {
    var rows = RecordRead.countRows(ctx);
    var out = {};
    [RecordRead.countsBase(ctx, rows), RecordLife.countsApproval(ctx, rows), RecordFind.mineCounts(ctx, rows)].forEach(function (part) {
      Object.keys(part).forEach(function (k) { out[k] = part[k]; });
    });
    return out;
  },

  // ==== WS-A ====
  mutate: function (id, ctx, fn) { return RecordLife.mutate(id, ctx, fn); },
  save: function (p, ctx) { return RecordLife.save(p, ctx); },
  setStatus: function (p, ctx) { return RecordLife.setStatus(p, ctx); },
  reopen: function (p, ctx) { return RecordLife.reopen(p, ctx); },
  remove: function (p, ctx) { return RecordLife.remove(p, ctx); },
  undelete: function (p, ctx) { return RecordLife.undelete(p, ctx); },
  restoreFields: function (entry, keys, ctx) { return RecordLife.restoreFields(entry, keys, ctx); },
  applyCopy: function (p, ctx) { return RecordLife.applyCopy(p, ctx); },
  review: function (p, ctx) { return RecordLife.review(p, ctx); },
  check: function (p, ctx) { return RecordLife.check(p, ctx); },
  alert: function (p, ctx) { return RecordLife.alert(p, ctx); },
  version: function (p, ctx) { return RecordLife.version(p, ctx); },
  missingRequired: function (fields, content) { return RecordLife.missingRequired(fields, content); },

  // ==== WS-B ====
  list: function (p, ctx) { return RecordRead.list(p, ctx); },
  get: function (p, ctx) { return RecordRead.get(p, ctx); },
  suggestRefs: function (p, ctx) { return RecordRead.suggestRefs(p, ctx); },
  asText: function (ctx, refs, maxEach) { return RecordRead.asText(ctx, refs, maxEach); },
  handover: function (p, ctx) { return RecordRead.handover(p, ctx); },
  handoverAdd: function (p, ctx) { return RecordRead.handoverAdd(p, ctx); },
  handoverDelete: function (p, ctx) { return RecordRead.handoverDelete(p, ctx); },
  slim: function (r) { return RecordRead.slim(r); },
  className: function (id) { return RecordRead.className(id); },
  facilityOf: function (id) { return RecordRead.facilityOf(id); },

  // ==== WS-C ====

  // ==== WS-D ====
  find: function (p, ctx) { return RecordFind.find(p, ctx); },

  // ==== WS-E ====
  labelOf: function (k, tpl) { return RecordSave.labelOf(k, tpl); },
};

var GS_V_Records = '6.0.0';
