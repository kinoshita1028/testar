/**
 * ほいくAI — 毎晩の自動処理（共有の期限切れ・一時ファイルの片づけ・退職日の停止・メモの片づけ など）
 *
 * F0 では入れ物だけです。中身・トリガーの登録・状態の表示は WS-B が入れます（spec 1.4）。
 */
var Jobs = {
  /** 毎晩の自動処理を始める（jobs.install） */
  install: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 毎晩の自動処理を止める（jobs.uninstall） */
  uninstall: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 毎晩の自動処理の状態（jobs.status） */
  status: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 毎晩の自動処理の本体（トリガーから呼ぶ入口は WS-B が作る）。F0 では何もしない */
  nightly_: function () {
    // WS-B fills this in
  },

  /** 動作の点検（SelfTest.run から呼ぶ） */
  selfCheck: function () {
    // WS-B fills this in（トリガーを作って消せるか）
    return [{ key: 'jobs', label: '毎晩の自動処理', ok: true, detail: 'まだ点検する項目はありません' }];
  }
};
