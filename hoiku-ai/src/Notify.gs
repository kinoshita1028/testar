/**
 * ほいくAI — メールでのお知らせ
 *
 * v6 で Export.gs から移しました（中身は今までと同じ）。メールが送れなくても、画面の操作（提出・確認など）は止めません。
 * 確認の流れに合わせた宛先・差し戻しのお知らせ・第一報・重ならない工夫は WS-A が入れます（spec 1.1-14）。
 */
/** メールでのお知らせ（設定で切り替え） */
var Notify = (function () {
  function approvers(facilityId) {
    return Db.all('users').filter(function (u) {
      var r = Auth.roleKey(u.role);
      return !u.deleted && Auth.statusKey(u.status) === 'active' && u.facilityId === facilityId && (r === 'leader' || r === 'director');
    }).map(function (u) { return u.email; });
  }

  function appUrl() {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  }

  function send(to, subject, body) {
    if (!to || !to.length) return;
    try {
      MailApp.sendEmail({ to: to.join(','), subject: '【' + APP_NAME + '】' + subject, body: body + '\n\n' + appUrl(), name: APP_NAME });
    } catch (e) { console.error('メールを送れませんでした: ' + e); }
  }

  function submitted(rec, ctx) {
    var isIncident = rec.docType === 'incident';
    if (isIncident ? !Settings.bool('notifyIncident') : !Settings.bool('notifySubmit')) return;
    var to = approvers(rec.facilityId).filter(function (e) { return e !== ctx.email; });
    send(to, (isIncident ? 'ヒヤリハット報告が提出されました：' : '書類が提出されました：') + rec.title,
      ctx.name + 'さんが「' + rec.title + '」を提出しました。アプリの「確認・承認」から内容を確認してください。');
  }

  function returned(rec, ctx, comment) {
    if (!Settings.bool('notifySubmit')) return;
    send([rec.createdBy], '書類が差し戻されました：' + rec.title, ctx.name + 'さんから「' + rec.title + '」が差し戻されました。\n理由：' + comment);
  }

  function request(user) {
    var to = Db.all('users').filter(function (u) {
      var r = Auth.roleKey(u.role);
      return !u.deleted && Auth.statusKey(u.status) === 'active' && (r === 'admin' || (r === 'director' && u.facilityId === user.facilityId));
    }).map(function (u) { return u.email; });
    send(to, '利用の申請がありました：' + user.name, user.name + '（' + user.email + '）さんから利用の申請がありました。アプリの「クラス・職員」→「職員」で承認してください。');
  }

  /* ---------- v6 で足すもの（WS-A fills these in。spec 1.1-14） ---------- */

  /** 確認する人が直して確認したとき、作った人に知らせる */
  function edited(rec, ctx) {
    // WS-A fills this in
  }

  /** 確認の段が1つ終わったとき、次の段の人に知らせる */
  function stepDone(rec, ctx) {
    // WS-A fills this in
  }

  /** ヒヤリハットの第一報（受診が必要なけがなど） */
  function firstReport(rec, ctx) {
    // WS-A fills this in
  }

  /** 動作の点検（SelfTest.run から呼ぶ） */
  function selfCheck() {
    // WS-A fills this in（メールの残り回数）
    return [{ key: 'notify', label: 'メールのお知らせ', ok: true, detail: 'まだ点検する項目はありません' }];
  }

  return {
    submitted: submitted, returned: returned, request: request,
    edited: edited, stepDone: stepDone, firstReport: firstReport, selfCheck: selfCheck,
    /**
     * 1通送る（最終の形）。kind・rec・dedupeKey は WS-A が「通知」シートに残すために使う。失敗しても例外を投げない
     */
    send: function (kind, rec, to, subject, body, dedupeKey) { return send(to, subject, body); }
  };
})();
