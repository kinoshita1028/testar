/**
 * ほいくAI — ドライブの共有（だれに・どのファイルを・いつまで）
 *
 * ドライブのファイルを人に共有するときは、かならず Shares.grant を通します。
 * F0 の grant は、今までの Export.gs の share と同じ動き（通知メールなし・すでに編集できる人には閲覧を付けない）です。
 * 台帳（「ドライブの共有」シート）・期限・外す処理・毎晩の見直しは WS-B が入れます（spec 1.4）。
 */
var Shares = {
  /** このアプリを動かしているアカウント（ファイルの持ち主） */
  ownerEmail: function () {
    try { return U.str(Session.getEffectiveUser().getEmail()).toLowerCase(); } catch (e) { return ''; }
  },

  /**
   * ファイルを1人に共有（reader＝閲覧 / writer＝編集）。通知メールは送らない
   * meta：{ kind: 'open'|'doc'|'archive'|'temp'|'audit'|…, recordId, facilityId, reason }（台帳に書く情報。WS-B が使う）
   */
  grant: function (fileId, email, role, meta) {
    // WS-B fills this in（台帳・期限・ユーザーだけ・編集者の再共有なし）
    if (!email || U.str(email).toLowerCase() === Shares.ownerEmail()) return;
    role = role === 'reader' ? 'reader' : 'writer';
    // すでに編集できる人に「閲覧」を付けると、Drive では編集の権限が閲覧に下がってしまうことがあるので、先に確かめる
    if (Shares.hasEditAccess(fileId, email)) return;
    try {
      if (typeof Drive !== 'undefined' && Drive && Drive.Permissions) {
        Drive.Permissions.create({ role: role, type: 'user', emailAddress: email }, fileId, { sendNotificationEmail: false, supportsAllDrives: true });
        return;
      }
    } catch (e) { /* 次の方法で */ }
    try {
      var f = DriveApp.getFileById(fileId);
      if (role === 'reader') f.addViewer(email); else f.addEditor(email);
    } catch (e2) { console.error('共有できませんでした: ' + e2); }
  },

  /** その人がすでにファイルを編集できるか（わからないときは false） */
  hasEditAccess: function (fileId, email) {
    var em = U.str(email).toLowerCase();
    try {
      var eds = DriveApp.getFileById(fileId).getEditors();
      for (var i = 0; i < eds.length; i++) {
        if (U.str(eds[i].getEmail()).toLowerCase() === em) return true;
      }
    } catch (e) { /* 確かめられないときは、そのまま共有する */ }
    return false;
  },

  /** 共有を外す（画面の shares.revoke） */
  revoke: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** その人の共有が、いまも必要かを見直す（異動・停止・役割の変更など） */
  revalidate: function (email, reason) {
    // WS-B fills this in
    return { done: 0, remaining: 0 };
  },

  /** 記録を削除したときに、その記録のファイルの共有を外す */
  revokeForRecord: function (recordId, reason, ctx) {
    // WS-B fills this in
    return { done: 0, remaining: 0 };
  },

  /** 残っている共有外しを少しずつ進める（画面の shares.step） */
  step: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 期限の切れた共有を外す（毎晩の自動処理） */
  sweep: function (budgetMs) {
    // WS-B fills this in
    return { done: 0, remaining: 0 };
  },

  /** 今までの共有を調べる（画面の shares.scan） */
  scan: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 共有の一覧（画面の shares.list） */
  list: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 動作の点検（SelfTest.run から呼ぶ） */
  selfCheck: function () {
    // WS-B fills this in（一時ファイルで共有・期限・外す・ゴミ箱）
    return [{ key: 'shares', label: 'ドライブの共有', ok: true, detail: 'まだ点検する項目はありません' }];
  }
};
