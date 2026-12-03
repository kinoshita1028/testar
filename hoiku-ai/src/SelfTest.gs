/**
 * ほいくAI — 動作の点検（本番の前に、ステージングと本番で動かして確かめる。spec 1.6）
 *
 * SelfTest.run() は、共通の点検（指紋・封印の計算が既知の値と合うか、シートに書いて読み戻しても文字が変わらないか、
 * メールの残り、ロックを取るまでの時間）のあと、各ファイルの selfCheck を呼ばれたときに順に呼びます。
 * ファイルが欠けていたり、点検でエラーになったりしても止めずに「だめ」として返します。
 * 結果は操作記録と、スクリプトのプロパティ SELFTEST_LAST（設定の画面の「動作の点検（最後の結果）」）に残します。
 * エディタから動かす入口は Code.gs の selfTest_（と、エディタの一覧に出る selfTest）です。
 *
 * 1つの結果の形：{ key, label, ok, warn, detail }。ok:false は「だめ」、ok:true で warn:true は「注意」（止める理由にはしない）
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

  /** すべて点検して、結果を残す → { at, ok, warn（注意の数）, version, items: [{ key, label, ok, warn, detail }] } */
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
    var res = {
      at: U.now(), version: APP_VERSION,
      ok: items.every(function (x) { return x.ok; }),
      warn: items.filter(function (x) { return x.ok && x.warn; }).length,
      items: items
    };
    SelfTest.save(res);
    return res;
  },

  /** 共通の点検 */
  core: function () {
    var items = SelfTest.vectors();
    items.push(SelfTest.roundTrip());
    items.push(SelfTest.mail());
    items.push(SelfTest.lock());
    items.push(SelfTest.folder());
    return items;
  },

  /** アプリのフォルダ（FOLDER_ID）を開けるか。開けなくても作り直さない（2つ目のフォルダができないように。見直し1・G4） */
  folder: function () {
    var label = 'アプリのフォルダ（ドライブ）';
    var r = Folders.check();
    if (r.ok) return { key: 'folder', label: label, ok: true, detail: '開けます' };
    if (!r.id) return { key: 'folder', label: label, ok: true, warn: true, detail: 'まだありません（はじめて書類を保管するときに作ります）' };
    return { key: 'folder', label: label, ok: false, detail: 'スクリプトのプロパティ FOLDER_ID のフォルダを開けませんでした（' + r.message + '）。' +
      'ほかのアカウントで点検したときは、アプリの持ち主のアカウントで、もう一度点検してください。持ち主でも開けないときは、フォルダがゴミ箱にないか確かめてください' };
  },

  /** SHA-256・HMAC-SHA-256 が既知の値と合うか（日本語・全角・絵文字・= で始まる文字も） */
  vectors: function () {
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
  },

  /** シートに書いて読み戻す文字と、その SHA-256（Node の crypto で計算した既知の値） */
  PROBES: [
    { text: 'はなちゃん🌸ＡＢＣ１２３=SUM(A1)', sha: 'f9aabc6870de0bc14676b09b0423d781dd681b38eba66cf53026fb036617d6b2' },
    { text: '=SUM(A1)', sha: '1475d91240c5d5051dd15dd9d757714fef724e33437a7e6affdaaba41b3197b0' },
    { text: '+81 90-0000-0000', sha: 'adf1831381650ca847bad6b20b198041de5a0142beab717e99ff6d65dc10e778' },
    { text: '@担任', sha: '123710d03a6226fa24b665b813f1194606bbf2b466e711d1556f7a4e5173df53' },
    { text: '-（要確認）', sha: 'fd8853883a85a92b46846cfec697d7bb9efa4b38b73bd73cd6ae69bd85c7ca14' },
    { text: 'ｶﾀｶﾅと全角　スペース\n2行目', sha: 'bf0310e6fbae7a9ed7d9981e45ef3020a66d47e4f96a491e9b87f323516b8658' }
  ],
  /** 読み戻した文字を並べかえた JSON（{ nfc: 'か＋゛', probes }）の HMAC（鍵 '鍵-key'）。NFC にそろえるので「が」と同じになる */
  PROBES_HMAC: '628bb949e22a19ac8d144459a459dc3a565b0a521608535faa3d50228ab66d6f',

  /** シート（Db と同じ書き方）に書いて読み戻しても文字が変わらず、指紋・封印が既知の値と合うか */
  roundTrip: function () {
    var label = '指紋・封印（シートに書いて読み戻した文字）';
    try {
      var texts = SelfTest.PROBES.map(function (p) { return p.text; });
      var back = Db.roundTrip(texts.concat(['が']));
      var bad = [];
      SelfTest.PROBES.forEach(function (p, i) {
        var name = '「' + U.truncate(p.text.replace(/\n/g, '⏎'), 12) + '」';
        if (back[i] !== p.text) bad.push(name + 'が変わりました（' + U.truncate(U.str(back[i]).replace(/\n/g, '⏎'), 20) + '）');
        else if (U.sha256Hex(back[i]) !== p.sha) bad.push(name + 'の指紋がちがいます');
      });
      var h = U.hmacHex(U.canonicalJson({ nfc: back[texts.length], probes: back.slice(0, texts.length) }), '鍵-key');
      if (h !== SelfTest.PROBES_HMAC) bad.push('並べかえた JSON の封印がちがいます');
      return { key: 'roundTrip', label: label, ok: !bad.length, detail: bad.length ? bad.join('・') : texts.length + 'つの文字（日本語・全角・絵文字・=+@- で始まる文字・改行）が変わらず、指紋も合いました' };
    } catch (e) {
      return { key: 'roundTrip', label: label, ok: false, detail: '点検できませんでした（' + U.str(e && e.message || e) + '）' };
    }
  },

  /** メールの今日の残り（少ないときは注意） */
  mail: function () {
    var label = 'メールの残り（今日）';
    try {
      var q = MailApp.getRemainingDailyQuota();
      var low = q < 20;
      return { key: 'mail', label: label, ok: true, warn: low, detail: '今日あと ' + q + ' 通送れます' + (low ? '（少なくなっています。お知らせのメールが届かないことがあります）' : '') };
    } catch (e) {
      return { key: 'mail', label: label, ok: false, detail: 'メールの残りを読めませんでした（' + U.str(e && e.message || e) + '）。authorize を実行して権限を許可してください' };
    }
  },

  /** ロックを取るまでの時間（同時に保存したときの待ち時間の目安） */
  lock: function () {
    var label = 'ロック（同時に保存したとき）';
    var t0 = Date.now(), got = false, lock = null;
    try {
      lock = LockService.getScriptLock();
      got = lock.tryLock(10000);
    } catch (e) {
      return { key: 'lock', label: label, ok: false, detail: 'ロックを使えませんでした（' + U.str(e && e.message || e) + '）' };
    }
    var ms = Date.now() - t0;
    if (got) { try { lock.releaseLock(); } catch (e2) { /* なし */ } }
    if (!got) return { key: 'lock', label: label, ok: false, detail: '10秒待ってもロックが取れませんでした（ほかの処理が長く使っています）' };
    return { key: 'lock', label: label, ok: true, warn: ms > 3000, detail: 'ロックを取るまで ' + ms + ' ミリ秒' + (ms > 3000 ? '（混んでいます）' : '') };
  },

  /** 結果をスクリプトのプロパティ SELFTEST_LAST（9KB まで）と操作記録に残す */
  save: function (res) {
    var keep = {
      at: res.at, version: res.version, ok: res.ok, warn: res.warn,
      items: res.items.slice(0, 40).map(function (x) {
        return { key: U.str(x.key), label: U.truncate(x.label, 40), ok: !!x.ok, warn: !!x.warn, detail: U.truncate(x.detail, 100) };
      })
    };
    var bytes = function (s) { return encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, 'x').length; };
    var text = JSON.stringify(keep);
    while (bytes(text) > 8500 && keep.items.length) { keep.items.pop(); keep.cut = true; text = JSON.stringify(keep); }
    try { Props.set('SELFTEST_LAST', text); } catch (e) { console.warn('点検の結果を残せませんでした: ' + e); }
    var bad = res.items.filter(function (x) { return !x.ok; }), warn = res.items.filter(function (x) { return x.ok && x.warn; });
    var me = '';
    try { me = Session.getEffectiveUser().getEmail(); } catch (e2) { me = ''; }
    Logs.op({ email: U.str(me).toLowerCase(), name: '動作の点検', facilityId: '本部' }, '動作の点検', '点検',
      (res.ok ? 'よい' : 'だめ ' + bad.length + '件') + '・注意 ' + warn.length + '件・全部 ' + res.items.length + '件' +
      (bad.length ? '：' + bad.map(function (x) { return x.label; }).join('、') : ''));
  },

  /** 最後の結果（SELFTEST_LAST）。なければ null */
  last: function () {
    var r = U.parseJson(Props.get('SELFTEST_LAST'), null);
    return r && typeof r === 'object' ? r : null;
  },

  /** 結果を文にする（メニュー・エディタの実行ログ用） */
  text: function (res) {
    var head = res.ok ? (res.warn ? '動作の点検：だいじょうぶです（注意 ' + res.warn + '件）' : '動作の点検：すべてよい') : '動作の点検：だめなところがあります';
    return head + '\n\n' + res.items.map(function (x) {
      return (x.ok ? (x.warn ? '△ ' : '○ ') : '× ') + x.label + (x.detail ? '：' + x.detail : '');
    }).join('\n');
  }
};

var GS_V_SelfTest = '6.0.0';
