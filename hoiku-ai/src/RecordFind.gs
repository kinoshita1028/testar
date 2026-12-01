/**
 * ほいくAI — 記録を探す（同じ日・同じクラスの書類がもうあるか）と、自分の書類の件数
 *
 * v6 で新しく分けたファイルです。「もう同じ書類がありますよ」の案内（records.find）は WS-D が入れます（spec N3）。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordFind = (function () {

  /** 同じ書類（種類・クラス・日付）の元の記録を探す → { match? }。見つからないときは {} */
  function find(p, ctx) {
    // WS-D fills this in（見られる元の記録だけ・slotKey）
    return {};
  }

  /** ホームの件数のうち、自分の書類のもの（下書き・差し戻し・今月提出した数） */
  function mineCounts(ctx, rows) {
    var month = U.month();
    // 今月、自分が提出した記録の数（ホームの「がんばりシール」用。自分の分だけで、ほかの人とは比べない）
    var res = { drafts: 0, returned: 0, mySubmittedThisMonth: 0 };
    rows.forEach(function (r) {
      var waiting = STATUS_WAITING.indexOf(r.status) >= 0;
      if (r.createdBy === ctx.email && (waiting || r.status === 'approved') &&
        String(r.submittedAt || (waiting ? r.updatedAt : '') || '').slice(0, 7) === month) res.mySubmittedThisMonth++;
      if (r.createdBy === ctx.email && r.status === 'draft') res.drafts++;
      if (r.createdBy === ctx.email && r.status === 'returned') res.returned++;
    });
    return res;
  }

  return { find: find, mineCounts: mineCounts };
})();

var GS_V_RecordFind = '6.0.0';
