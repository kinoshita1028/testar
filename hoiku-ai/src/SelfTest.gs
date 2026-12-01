/**
 * ほいくAI — 動作の点検（本番の前に、ステージングと本番で動かして確かめる）
 *
 * SelfTest.run() は、共通の点検（指紋・封印の計算が既知の値と合うか）のあと、各ファイルの selfCheck を
 * 呼ばれたときに順に呼びます。ファイルが欠けていたり、点検でエラーになったりしても止めずに「だめ」として返します。
 * エディタから動かす入口（selfTest_）と、結果の保存・設定の画面への表示は、運用の手順（Ops）で入れます（spec 1.6）。
 */
var SelfTest = {
  /** 各ファイルの点検（名前と、呼び出し方）。呼ぶときに参照するので、読み込む順番に関係しない */
  modules: function () {
    return [
      { name: 'Approval', check: function () { return Approval.selfCheck(); } },
      { name: 'Shares', check: function () { return Shares.selfCheck(); } },
      { name: 'Jobs', check: function () { return Jobs.selfCheck(); } },
      { name: 'Notify', check: function () { return Notify.selfCheck(); } },
      { name: 'RecordSave', check: function () { return RecordSave.selfCheck(); } }
    ];
  },

  /** すべて点検する → { at, ok, items: [{ key, label, ok, detail }] } */
  run: function () {
    var items = SelfTest.core();
    SelfTest.modules().forEach(function (m) {
      try {
        var r = m.check();
        (Array.isArray(r) ? r : [r]).forEach(function (x) { if (x) items.push(x); });
      } catch (e) {
        items.push({ key: m.name, label: m.name + '.gs', ok: false, detail: '点検できませんでした（' + U.str(e && e.message || e) + '）' });
      }
    });
    return { at: U.now(), ok: items.every(function (x) { return x.ok; }), items: items };
  },

  /** 共通の点検：SHA-256・HMAC-SHA-256 が既知の値と合うか（日本語・全角・絵文字・= で始まる文字も） */
  core: function () {
    var cases = [
      { label: 'SHA-256（abc）', got: function () { return U.sha256Hex('abc'); }, want: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      { label: 'SHA-256（日本語・全角・絵文字・=）', got: function () { return U.sha256Hex('はなちゃん🌸ＡＢＣ１２３=SUM(A1)'); }, want: 'f9aabc6870de0bc14676b09b0423d781dd681b38eba66cf53026fb036617d6b2' },
      { label: 'HMAC-SHA-256', got: function () { return U.hmacHex('The quick brown fox jumps over the lazy dog', 'key'); }, want: 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8' },
      { label: 'HMAC-SHA-256（並べかえた JSON）', got: function () { return U.hmacHex(U.canonicalJson({ b: [1, '2'], a: 'が' }), '鍵-key'); }, want: 'cc660234c57adacdea400e249f0e6210344e9913009c6450c680c87ab1674380' }
    ];
    return cases.map(function (c) {
      var got = '';
      try { got = c.got(); } catch (e) { got = 'エラー：' + U.str(e && e.message || e); }
      return { key: 'crypto', label: c.label, ok: got === c.want, detail: got === c.want ? '' : '計算の結果がちがいます（' + U.truncate(got, 80) + '）' };
    });
  }
};
