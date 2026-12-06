/**
 * ほいくAI — ドライブの共有（だれに・どのファイルを・いつまで）。spec 1.4（V4・V5）
 *
 * アプリが入口で、ドライブの共有は「期限つきの通行証」です。
 *  - 共有はかならず Shares.grant を通す：1人ずつ（type user）だけ・お知らせのメールなし・共有のIDを残す・
 *    期限（expiresAt）をいつも台帳「ドライブの共有」に書く。ドライブの期限つき共有（expirationTime）も試し、
 *    ドライブが断ったら（エディション・共有ドライブ・編集の権限・1年より先）期限なしでもう一度。本当の期限は毎晩の自動処理が守る
 *  - 外すのも、ここだけ（revoke・revalidate・revokeForRecord・step・sweep・rotate）
 *  - ドライブを呼ぶのは、かならずロック（Db.withLock）の外。台帳は BATCH 行ずつ、短いロックでまとめて書く
 *  - 共有が残ってよいのは、まだ理由があるときだけ：利用中の人で、記録のファイルならその記録を今も見られる（Access.canView）、
 *    利用記録の書き出しなら利用記録を確認できる人、一時ファイルなら期限の前。設定「残す共有」（keepShares）の人は外さない
 *  - 今までの共有を調べる（scan）・毎晩の点検（inspect）：アプリのフォルダ「ほいくAIのファイル」と、その下のすべてのフォルダ・ファイル、
 *    データのスプレッドシートを見る。リンク・組織全体への共有は止めて報告。フォルダとデータのスプレッドシートの人への共有は報告だけ（外さない）
 *
 * 台帳の状態（state）：active（開ける）/ revoking（外す順番待ち）/ revoked（外した）/ expired（期限で外した）/ gone（ファイルがない）/
 *   error（外せなかった。ドライブに共有が残っている）/ reported（報告だけ：フォルダ・データのスプレッドシート）/ kept（残す共有。期限を過ぎてもドライブに残している）
 * 外すときにドライブが一時的なエラー（混んでいる・内部エラー）を返した共有は、revoking に戻して、shares.step・毎晩の自動処理がもう一度外す
 * （tries に回数。MAX_TRIES 回続けて外せなかったもの・外せないとわかっているエラーだけ error。見直し1・G2）
 * kept は「残す共有」に入っているあいだだけ。設定から消したら（Code.gs の設定の保存・毎晩の sweep）、理由のある共有は active に戻し、
 * ない共有（期限切れ・止めた人など）は外す。止めた人・一覧の札・管理者が外す操作も kept の行を見る（HELD）
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var Shares = {
  /** 台帳の種類：open（保管したファイルを開く）/ doc（編集用のドキュメント）/ archive（PDFで保管）/ temp（一時ファイル）/
   *  audit（利用記録の書き出し）/ legacy（台帳を作る前の共有）/ folder（フォルダ・データのスプレッドシート） */
  KINDS: ['open', 'doc', 'archive', 'temp', 'audit', 'legacy', 'folder'],
  KIND_LABELS: { open: '保管したファイルを開く', doc: '編集用のドキュメント', archive: 'PDFで保管', temp: 'ダウンロード用（一時）',
    audit: '利用記録の書き出し', legacy: '前からの共有', folder: 'フォルダ・データの共有' },
  STATE_LABELS: { active: '開ける', revoking: '外す順番待ち', revoked: '外した', expired: '期限で外した', gone: 'ファイルがない',
    error: '外せなかった', reported: '報告だけ', kept: '残す共有' },
  /** 外す前の状態（まだ開ける） */
  LIVE: ['active', 'revoking'],
  /**
   * ドライブに共有が残っている状態（LIVE と、残す共有 kept と、外せなかった error）。止めた人の共有・管理者が外す操作・記録の削除・
   * /shares の「止めた職員に残っている共有」は、これを見る（外せなかった共有を「残っていない」と数えないように。見直し1・G2）
   */
  HELD: ['active', 'revoking', 'kept', 'error'],
  /** 一時的なエラーで外せなかった共有を、もう一度外す回数（それをこえたら error にして /shares で知らせる） */
  MAX_TRIES: 5,
  /**
   * 外せなかった共有の知らせ（n件）。職員の手続き・shares.step・設定の保存の結果に付け（failedText）、
   * 画面はこの文があると、消える知らせではなくシートで出す（止めた人がファイルを開けるままかもしれないため。見直し1・2・G2）
   */
  FAILED_TEXT: 'ドライブの共有を外せなかったものが {n}件あります（このあと毎晩の自動処理がもう一度外します。外せないときは、アプリの設定の「ドライブの共有」に「外せなかった共有」として出ます）。',
  failedText: function (n) { return Number(n) > 0 ? Shares.FAILED_TEXT.replace('{n}', String(n)) : ''; },
  /**
   * 一度外せなかったまま、まだ開ける共有か（外せなかった error と、もう一度外す順番待ち revoking のうち tries のあるもの）。
   * 外せなかった共有は次の shares.step がもう一度外すので、画面は shares.step の failed を足さずに、最後の stuck を出す（見直し2・G2）
   */
  isStuck: function (r) { return r.state === 'error' || (r.state === 'revoking' && Number(r.tries) > 0); },
  /**
   * 1回のロックで台帳に書きかえる行の数（続いている行はまとめて書く）と、足す行の数（1回の setValues でまとめて書く。Db.insertMany）。
   * どちらもロックは3秒まで
   */
  BATCH: 40,
  ADD_BATCH: 100,
  /**
   * スクリプトのプロパティに分けて書く大きな文字の、いちばん多い数（1つ 8000 バイト）。プロパティはぜんぶで 500KB ほどまでなので、
   * 調べた結果の外す予定（管理者ごと。24時間で使わなくなり、ほかの管理者が調べるときに消す）は 6つ（48KB）、
   * 毎晩の点検の続き（SHARE_WALK）は 10（80KB）まで。入りきらないときは、外す予定は数をへらし（外さなかった分は次に調べたときに出る）、
   * 毎晩の点検は次の晩にはじめから
   */
  SCAN_SET_PARTS: 6,
  WALK_PARTS: 10,
  /** 画面の操作の中で外す時間（のこりは shares.step と毎晩の自動処理。spec 1.4） */
  STEP_MS: 20000,
  /** 一時ファイル（ダウンロード用）の日数（決まった値） */
  TEMP_DAYS: 14,
  FOLDER_MIME: 'application/vnd.google-apps.folder',
  DOC_MIME: 'application/vnd.google-apps.document',
  /** 利用記録の書き出しを置くフォルダ（Oversight.gs の Audit.exportSheet と同じ名前） */
  AUDIT_FOLDER: '利用記録の書き出し',
  /** アプリでは回収できないもの（画面に出す決まった文。spec 1.4） */
  LIMIT_TEXT: 'ダウンロードしたファイルや印刷した紙、ドキュメントの『コピーを作成』で作られたファイルは、アプリでは回収できません。',

  /* ---------- 小さな道具 ---------- */

  lower: function (e) { return U.str(e).trim().toLowerCase(); },
  isEmail: function (e) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(U.str(e)); },

  /** このアプリを動かしているアカウント（ファイルの持ち主） */
  ownerEmail: function () {
    try { return Shares.lower(Session.getEffectiveUser().getEmail()); } catch (e) { return ''; }
  },

  /** 設定「残す共有（バックアップの管理者など）」のメールアドレス（小文字） */
  keepList: function () {
    return U.list(U.str(Settings.get('keepShares')).toLowerCase()).filter(Shares.isEmail);
  },

  /** 種類ごとの日数（設定。一時ファイルは 14 日で決まり） */
  daysFor: function (kind) {
    var n = function (k, def) { var v = Number(Settings.get(k)); return v > 0 ? Math.min(365, v) : def; };
    if (kind === 'temp') return Shares.TEMP_DAYS;
    if (kind === 'doc') return n('docShareDays', 30);
    if (kind === 'audit') return n('auditExportDays', 30);
    return n('shareDays', 7);
  },

  /** ミリ秒 → 台帳に書く日時（U.now と同じ形。アプリの時間帯） */
  stamp: function (ms) {
    return Utilities.formatDate(new Date(ms), U.tz(), "yyyy-MM-dd'T'HH:mm:ss");
  },
  /** 台帳の日時（アプリの時間帯）→ ミリ秒（読めなければ NaN） */
  msOf: function (s) {
    s = U.str(s);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return NaN;
    var d = new Date();
    var off = Date.parse(Utilities.formatDate(d, U.tz(), "yyyy-MM-dd'T'HH:mm:ss") + 'Z') - Math.floor(d.getTime() / 1000) * 1000;
    return Date.parse(s + 'Z') - off;
  },

  /** ドライブのファイルの URL から ID を取り出す */
  fileIdOf: function (url) {
    var m = /\/d\/([A-Za-z0-9_\-]{6,})/.exec(U.str(url)) || /[?&]id=([A-Za-z0-9_\-]{6,})/.exec(U.str(url));
    return m ? m[1] : '';
  },

  /**
   * 大きな文字を、スクリプトのプロパティに分けて書く（1つ 8000 バイト・max 個まで。プロパティ1つは 9KB まで）。
   * 入りきらないときは書かずに false。prefix_N に数、prefix_0… に中身
   */
  putBig: function (prefix, text, max) {
    text = U.str(text);
    // UTF-8 で 8000 バイトずつに分ける（日本語は1字3バイト。サロゲートペアは分けない）
    var parts = [], start = 0, bytes = 0;
    for (var k = 0; k < text.length; k++) {
      var c = text.charCodeAt(k);
      var pair = c >= 0xD800 && c <= 0xDBFF && k + 1 < text.length;
      var b = pair ? 4 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
      if (bytes + b > 8000) { parts.push(text.slice(start, k)); start = k; bytes = 0; }
      bytes += b;
      if (pair) k++;
    }
    parts.push(text.slice(start));
    if (parts.length > (max || 20)) return false;
    var old = Number(Props.get(prefix + '_N')) || 0;
    for (var i = 0; i < parts.length; i++) Props.set(prefix + '_' + i, parts[i]);
    for (var j = parts.length; j < old; j++) Props.del(prefix + '_' + j);
    Props.set(prefix + '_N', String(parts.length));
    return true;
  },
  /** putBig で書いた文字（ない・欠けているときは ''） */
  getBig: function (prefix) {
    var n = Number(Props.get(prefix + '_N')) || 0;
    var parts = [];
    for (var i = 0; i < n; i++) {
      var v = Props.get(prefix + '_' + i);
      if (v === null || v === undefined) return '';
      parts.push(v);
    }
    return parts.join('');
  },
  delBig: function (prefix) {
    var n = Number(Props.get(prefix + '_N')) || 0;
    for (var i = 0; i < n; i++) Props.del(prefix + '_' + i);
    Props.del(prefix + '_N');
  },

  /** その人がすでにファイルを編集できるか（わからないときは false） */
  hasEditAccess: function (fileId, email) {
    var em = Shares.lower(email);
    try {
      var eds = DriveApp.getFileById(fileId).getEditors();
      for (var i = 0; i < eds.length; i++) {
        if (Shares.lower(eds[i].getEmail()) === em) return true;
      }
    } catch (e) { /* 確かめられないときは、そのまま共有する */ }
    return false;
  },

  /* ---------- 台帳を読む ---------- */

  /** そのファイル・その人の、ドライブに共有が残っている台帳の行（残す共有 kept もふくむ。なければ null） */
  liveRow: function (fileId, email) {
    var em = Shares.lower(email);
    var rows = Db.whereEquals('shares', 'fileId', fileId).filter(function (r) {
      return Shares.lower(r.email) === em && Shares.HELD.indexOf(r.state) >= 0;
    });
    return rows[0] || null;
  },

  /** その人の、ドライブに共有が残っている台帳の行（残す共有 kept もふくむ。「残す共有」の人かは unjustified が見る） */
  liveRowsFor: function (email) {
    var em = Shares.lower(email);
    if (!em) return [];
    return Db.whereEquals('shares', 'email', em).filter(function (r) { return Shares.HELD.indexOf(r.state) >= 0; });
  },

  /**
   * その人への、フォルダとデータのスプレッドシートの共有（報告だけの行 reported。アプリは外さない。spec 1.4）。
   * 職員の手続き（停止・退職・異動）の確かめの文と、/shares の「止めた職員のフォルダの共有」に使う
   */
  reportedFor: function (email) {
    var em = Shares.lower(email);
    if (!em) return [];
    return Db.whereEquals('shares', 'email', em).filter(function (r) { return r.state === 'reported'; });
  },

  /* ---------- 共有する ---------- */

  /**
   * ファイルを1人に共有（reader＝閲覧 / writer＝編集）。お知らせのメールは送らない。→ 台帳の行（共有しなかったときは null）
   * meta：{ kind: open|doc|archive|temp|audit|legacy, recordId, facilityId, reason, fileName, days, by, type }
   *  - type は user だけ（anyone・domain は断る）。持ち主・利用中でない人には共有しない
   *  - 同じ人に2回目（開き直し）は、同じ台帳の行の期限をのばす（編集の権限は閲覧に下げない）
   *  - すでに（フォルダなどで）編集できる人に閲覧を足すと、ドライブでは編集が閲覧に下がることがあるので、何もしない
   * かならずロックの外で呼ぶ（ドライブを呼ぶため）
   */
  grant: function (fileId, email, role, meta) {
    meta = meta || {};
    var type = U.str(meta.type || 'user');
    var em = Shares.lower(email);
    if (type !== 'user' || em === 'anyone' || em === 'domain') {
      throw new AppError('ドライブの共有は、1人ずつ（メールアドレスで）だけです。リンクを知っている人・組織の全員への共有はできません。', 'SHARE_TYPE');
    }
    if (!fileId || !em) return null;
    if (!Shares.isEmail(em)) throw new AppError('共有する相手のメールアドレスが正しくありません。', 'SHARE_TYPE');
    if (em === Shares.ownerEmail()) return null;
    // 利用中の職員にだけ共有する（止めた人・退職の日を過ぎた人・登録のない人には、記録を作った人であっても共有しない）
    var who = Db.get('users', em);
    if (!who || who.deleted || Auth.statusKey(who.status) !== 'active' || Auth.leftOver(who)) return null;
    role = role === 'writer' ? 'writer' : 'reader';
    var kind = Shares.KINDS.indexOf(meta.kind) >= 0 ? meta.kind : 'open';
    var days = Number(meta.days) > 0 ? Math.min(365, Number(meta.days)) : Shares.daysFor(kind);
    var untilMs = Date.now() + days * 86400000;
    var prev = Shares.liveRow(fileId, em);
    if (prev) {
      if (prev.role === 'writer') role = 'writer';                     // 編集の人を閲覧に下げない
      var pm = Shares.msOf(prev.expiresAt);
      if (pm > untilMs) untilMs = pm;                                  // 長いほうの期限
    } else if (role === 'reader' && Shares.hasEditAccess(fileId, em)) {
      return null;
    }
    var name = U.str(meta.fileName), mime = '';
    try { var f = DriveApp.getFileById(fileId); name = name || f.getName(); mime = U.str(f.getMimeType()); } catch (e0) { /* 名前がわからなくても共有はする */ }
    // 保管したPDFは、見る人がコピー・ダウンロード・印刷できないように（設定 shareNoCopy）
    if (role === 'reader' && mime === 'application/pdf' && Settings.bool('shareNoCopy')) Shares.noCopy(fileId);
    var res = null;
    try {
      // 開き直し：前からある共有は、ドライブの同じ共有の期限をのばす（作りなおすと、期限がのびないドライブがあるため）
      if (prev && prev.permissionId) res = Shares.extendPermission(fileId, prev, role, untilMs);
      if (!res) res = Shares.createPermission(fileId, em, role, untilMs);
    } catch (e) {
      console.error('共有できませんでした: ' + fileId + ' ' + (e && e.message || e));
      return null;
    }
    var expiresAt = Shares.stamp(untilMs);
    var by = Shares.lower(meta.by) || Auth.email();
    try {
      return Shares.write_(fileId, em, role, kind, name, meta, res, expiresAt, by);
    } catch (eL) {
      // 台帳に書けなかった（ほかの人が保存中で BUSY など）：台帳にない共有を残さないように、いま付けた共有を外してから断る。
      // 前から台帳にある共有（開き直し）は、台帳の前の期限で外れるので、そのままにする
      if (!prev) Shares.removeOne({ fileId: fileId, email: em, role: role, permissionId: res.permissionId });
      throw eL;
    }
  },

  /** grant の台帳を書く（短いロック。ドライブは呼ばない）→ 台帳の行 */
  write_: function (fileId, em, role, kind, name, meta, res, expiresAt, by) {
    return Db.withLock(function () {
      var cur = Shares.liveRow(fileId, em);   // ロックの中で読み直す（同時に2回開いても1行に）
      var at = U.now();
      if (cur) {
        var patch = { role: role, permissionId: res.permissionId || cur.permissionId, expiresAt: expiresAt, driveExpiry: res.driveExpiry,
          lastUsedAt: at, state: 'active', revokeReason: '', error: '', tries: 0 };   // 外せなかった回数も0から（見直し1・G2）
        Db.update('shares', cur.id, patch);
        Object.keys(patch).forEach(function (k) { cur[k] = patch[k]; });
        return cur;
      }
      var row = {
        id: U.id('SH'), fileId: fileId, fileName: U.truncate(name, 120), kind: kind, recordId: U.str(meta.recordId), facilityId: U.str(meta.facilityId),
        email: em, role: role, permissionId: res.permissionId, grantedAt: at, grantedBy: by, reason: U.truncate(meta.reason, 80),
        expiresAt: expiresAt, driveExpiry: res.driveExpiry, lastUsedAt: at, state: 'active', revokedAt: '', revokedBy: '', revokeReason: '', error: ''
      };
      Db.insert('shares', row);
      return row;
    }, ['shares']);
  },

  /**
   * ドライブに共有を作る。期限つき（expirationTime）を先に試し、断られたら期限なしでもう一度 → { permissionId, driveExpiry }。
   * どちらもだめなら断る（エラー）。DriveApp の addViewer・addEditor は共有のお知らせのメールを送ってしまうので使わない
   * （高度なサービス Drive は appsscript.json で有効にしてある）
   */
  createPermission: function (fileId, email, role, untilMs) {
    var opts = { sendNotificationEmail: false, supportsAllDrives: true, fields: 'id' };
    if (typeof Drive === 'undefined' || !Drive || !Drive.Permissions) {
      throw new Error('ドライブの高度なサービス（Drive）が使えません。appsscript.json と authorize を確かめてください');
    }
    try {
      var p = Drive.Permissions.create({ role: role, type: 'user', emailAddress: email, expirationTime: new Date(untilMs).toISOString() }, fileId, opts);
      return { permissionId: U.str(p && p.id), driveExpiry: true };
    } catch (e) {
      // 期限つき共有を使えないドライブ。期限は台帳に書き、毎晩の自動処理が外す
      var p2 = Drive.Permissions.create({ role: role, type: 'user', emailAddress: email }, fileId, opts);
      return { permissionId: U.str(p2 && p2.id), driveExpiry: false };
    }
  },

  /**
   * 開き直し：前からある共有（台帳の permissionId）の役割と期限を、ドライブの同じ共有で変える（Drive.Permissions.update）→ { permissionId, driveExpiry } / null。
   * 期限つきの共有なら期限をのばす。のばせない（期限つきを断られた）ときは、ドライブの期限を外して台帳の期限で外す。
   * 共有がもうない（ドライブの期限で外れた・手で外した）ときは null（呼ぶ側が createPermission で作りなおす）
   */
  extendPermission: function (fileId, prev, role, untilMs) {
    if (typeof Drive === 'undefined' || !Drive || !Drive.Permissions || !Drive.Permissions.update) return null;
    var pid = U.str(prev.permissionId);
    var opts = { supportsAllDrives: true, fields: 'id' };
    var hadExpiry = prev.driveExpiry === true || String(prev.driveExpiry).toUpperCase() === 'TRUE';
    try {
      if (hadExpiry) {
        try {
          Drive.Permissions.update({ role: role, expirationTime: new Date(untilMs).toISOString() }, fileId, pid, opts);
          return { permissionId: pid, driveExpiry: true };
        } catch (e1) {
          if (/not found/i.test(U.str(e1 && e1.message))) return null;
          Drive.Permissions.update({ role: role }, fileId, pid, { supportsAllDrives: true, fields: 'id', removeExpiration: true });
          return { permissionId: pid, driveExpiry: false };
        }
      }
      Drive.Permissions.update({ role: role }, fileId, pid, opts);
      return { permissionId: pid, driveExpiry: false };
    } catch (e) {
      if (!/not found/i.test(U.str(e && e.message))) console.warn('共有の期限をのばせませんでした（作りなおします）: ' + fileId + ' ' + (e && e.message || e));
      return null;
    }
  },

  /** 見る人がコピー・ダウンロード・印刷できないようにする（できなくても共有は続ける） */
  noCopy: function (fileId) {
    try { Drive.Files.update({ copyRequiresWriterPermission: true }, fileId, null, { supportsAllDrives: true }); }
    catch (e) { console.warn('コピーの制限を付けられませんでした: ' + (e && e.message || e)); }
  },

  /** その人の共有のID（ドライブにきく。なければ ''） */
  findPermissionId: function (fileId, email) {
    var em = Shares.lower(email);
    try {
      var list = Drive.Permissions.list(fileId, { fields: 'permissions(id,emailAddress,type)', supportsAllDrives: true }).permissions || [];
      for (var i = 0; i < list.length; i++) if (Shares.lower(list[i].emailAddress) === em) return U.str(list[i].id);
    } catch (e) { /* なし */ }
    return '';
  },

  /* ---------- 外す ---------- */

  /** 1つの共有をドライブで外す（ロックの外）→ { state: revoked|gone|error, error } */
  removeOne: function (r) {
    if (typeof Drive === 'undefined' || !Drive || !Drive.Permissions) {
      try {
        var f0 = DriveApp.getFileById(r.fileId);
        if (r.role === 'writer') f0.removeEditor(r.email); else f0.removeViewer(r.email);
        return { state: 'revoked' };
      } catch (e0) { return { state: 'error', error: U.truncate(U.str(e0 && e0.message || e0), 200) }; }
    }
    try {
      var pid = U.str(r.permissionId) || Shares.findPermissionId(r.fileId, r.email);
      if (!pid) return { state: 'revoked' };   // もう共有されていない（ドライブの期限で外れたなど）
      Drive.Permissions.remove(r.fileId, pid, { supportsAllDrives: true });
      return { state: 'revoked' };
    } catch (e) {
      var msg = U.str(e && e.message || e);
      if (/File not found/i.test(msg)) return { state: 'gone' };
      if (/Permission not found/i.test(msg)) return { state: 'revoked' };
      return { state: 'error', error: U.truncate(msg, 200) };
    }
  },

  /**
   * 外せないとわかっているエラーか（フォルダから受けついだ共有・アプリのアカウントに権限がない）。
   * それ以外（ドライブが混んでいる・内部エラー・時間切れなど）は一時的として、もう一度外す
   */
  permanent: function (msg) {
    return /inherit|cannotDeletePermission|insufficientFilePermissions|does not have sufficient permissions|cannot delete|受けつ/i.test(U.str(msg)) &&
      !/rate ?limit|internal|backend|try again|timed? ?out/i.test(U.str(msg));
  },

  /** ファイルを消す（一時ファイル・期限の切れた利用記録の書き出し。ゴミ箱に入れず、完全に消す）→ 消せた（もうない）か */
  removeFile: function (fileId) {
    try { Drive.Files.remove(fileId, { supportsAllDrives: true }); return true; }
    catch (e) {
      if (/File not found/i.test(U.str(e && e.message))) return true;
      try { DriveApp.getFileById(fileId).setTrashed(true); return true; } catch (e2) { return false; }
    }
  },

  /** 台帳の行に patch を書く（短いロック。1回に BATCH 行まで。ロックの中で行を読み直す）。items：[{ id, patch }] */
  writeLedger: function (items) {
    for (var i = 0; i < items.length; i += Shares.BATCH) {
      var part = items.slice(i, i + Shares.BATCH);
      Db.withLock(function () {
        var found = Db.rowsById('shares', part.map(function (x) { return x.id; }));
        var writes = [];
        part.forEach(function (x) {
          var it = found[String(x.id)];
          if (!it) return;
          var p = Db.diff('shares', it.obj, x.patch);
          if (p) writes.push({ row: it.row, raw: it.raw, patch: p });
        });
        Db.writeRows('shares', writes);
      }, ['shares']);
    }
  },

  /** 台帳に行を足す（短いロック。1回に ADD_BATCH 行まで、1回の setValues でまとめて書く） */
  addLedger: function (rows) {
    for (var i = 0; i < rows.length; i += Shares.ADD_BATCH) Db.insertMany('shares', rows.slice(i, i + Shares.ADD_BATCH));
  },

  /**
   * 台帳の行の共有を外す（ドライブはロックの外、台帳は BATCH 行ずつ短いロックで）。
   * opts：{ reason, by, budgetMs（既定 20 秒）, state（外したあとの状態。既定 revoked。期限は expired）, trash（ファイルも消す） }
   * 時間内に外せなかった行は「外す順番待ち」（revoking）にして、shares.step か毎晩の自動処理が続ける。
   * ドライブが一時的なエラーを返した行も revoking に戻す（tries を1つ足す。MAX_TRIES 回めと、外せないとわかっているエラーは error）。
   * failed は、この呼び出しで外せなかった数（revoking に戻したものも error にしたものも。画面の「外せなかった共有」）
   * → { done, remaining, failed, gone, total, errors（error にした数）}
   */
  revokeRows: function (rows, opts) {
    opts = opts || {};
    var started = Date.now();
    var budget = opts.budgetMs === undefined ? Shares.STEP_MS : Number(opts.budgetMs) || 0;
    var out = { done: 0, remaining: 0, failed: 0, gone: 0, total: rows.length, errors: 0 };
    var pending = [];
    var flush = function () { if (pending.length) { Shares.writeLedger(pending); pending = []; } };
    var i = 0;
    for (; i < rows.length; i++) {
      if (Date.now() - started >= budget) break;
      var r = rows[i];
      var res = Shares.removeOne(r);
      if (opts.trash && res.state !== 'error') Shares.removeFile(r.fileId);
      var st = res.state === 'revoked' ? (opts.state || 'revoked') : res.state;
      var tries = 0;
      if (st === 'error') {
        out.failed++;
        tries = (Number(r.tries) || 0) + 1;
        // 一時的なエラーは、外す順番待ちに戻す（次の shares.step・毎晩の自動処理がもう一度外す）
        if (tries < Shares.MAX_TRIES && !Shares.permanent(res.error)) st = 'revoking';
        else out.errors++;
      } else { out.done++; if (st === 'gone') out.gone++; }
      pending.push({ id: r.id, patch: {
        state: st, revokedAt: st === 'revoking' ? '' : U.now(), revokedBy: st === 'revoking' ? '' : Shares.lower(opts.by),
        revokeReason: U.truncate(r.state === 'revoking' && r.revokeReason ? r.revokeReason : U.str(opts.reason), 80), error: res.error || '', tries: tries
      } });
      if (pending.length >= Shares.BATCH) flush();
    }
    flush();
    var rest = rows.slice(i);
    out.remaining = rest.length;
    if (rest.length) {
      Shares.writeLedger(rest.filter(function (r) { return r.state !== 'revoking'; }).map(function (r) {
        return { id: r.id, patch: { state: 'revoking', revokeReason: U.truncate(U.str(opts.reason), 80) } };
      }));
    }
    return out;
  },

  /**
   * その共有が、もう理由をなくしているもの（外すもの）だけを返す。user は職員の行（変えたあとの形でもよい。なければ外す）
   *  - 「残す共有」の人：外さない
   *  - 利用中でない人・退職の日を過ぎた人：外す
   *  - 期限を過ぎた：外す
   *  - 一時ファイル：期限の前なら残す / 利用記録の書き出し：利用記録を確認できる人なら残す
   *  - 記録のファイル：その記録が削除されておらず、その人が今も見られる（Access の決まり）なら残す
   *  - 記録と結びつかない共有（台帳を作る前の、わからない共有）：外す
   *  - フォルダ・データのスプレッドシートの人への共有（kind folder）：外さない（報告だけ。spec 1.4。外すのは管理者が選んだときだけ）
   */
  unjustified: function (rows, user) {
    var keep = Shares.keepList();
    var today = U.today(), now = U.now();
    var active = !!user && !user.deleted && Auth.statusKey(user.status) === 'active' && !Auth.leftOver(user, today);
    var t = active ? Auth.build(user) : null;
    var ids = [];
    rows.forEach(function (r) { if (r.recordId && ids.indexOf(r.recordId) < 0) ids.push(r.recordId); });
    var recs = t && ids.length ? Db.getMany('records', ids) : {};
    var viewer = t ? Access.viewer(t, []) : null;
    return rows.filter(function (r) {
      if (r.kind === 'folder') return false;
      if (keep.indexOf(Shares.lower(r.email)) >= 0) return false;
      if (!t) return true;
      if (r.expiresAt && U.str(r.expiresAt) <= now) return true;
      if (r.kind === 'temp') return false;
      if (r.kind === 'audit') return !(t.auditor && (t.auditAll || (t.auditFacilities || []).length));
      if (r.recordId) {
        var rec = recs[r.recordId];
        return !rec || !!rec.deleted || !viewer.can(rec);
      }
      return true;
    });
  },

  /**
   * その人の共有が、いまも必要かを見直して、理由のなくなった共有を外す（spec 1.4：停止・異動・退職・役割・担当クラス・担当範囲の変更、
   * 利用記録の確認を外したとき）。opts：{ by, ctx, budgetMs, user（変えたあとの職員の行。なければ今の行） }
   * → { checked, revoked, remaining, failed }
   */
  revalidate: function (email, reason, opts) {
    opts = opts || {};
    var em = Shares.lower(email);
    var rows = Shares.liveRowsFor(em);
    if (!rows.length) return { checked: 0, revoked: 0, remaining: 0, failed: 0 };
    var user = opts.user || Db.get('users', em);
    var bad = Shares.unjustified(rows, user);
    var r = Shares.revokeRows(bad, { reason: reason, by: opts.by || (opts.ctx && opts.ctx.email) || Auth.email(), budgetMs: opts.budgetMs });
    if (bad.length) {
      Logs.op(opts.ctx || Shares.sysCtx(), 'ドライブの共有を外した（' + U.truncate(reason, 30) + '）', em,
        '外した ' + r.done + '件・のこり ' + r.remaining + '件' + (r.failed ? '・外せなかった ' + r.failed + '件' : ''), user && user.facilityId);
    }
    return { checked: rows.length, revoked: r.done, remaining: r.remaining, failed: r.failed };
  },

  /**
   * 台帳にない、その人へのファイルの共有（前の版で共有したもの・ドライブで手で足したもの）をさがして、外すものだけを返す
   * （職員の手続き・職員の情報の変更。spec 1.4・統合のときの見直し）。「今までの共有を調べる」の前でも、止める・退職・異動で
   * その人の前の版の共有が残らないように。ドライブの検索（'メール' in readers / writers）でその人に共有されているファイルを見て、
   * アプリのファイルだとわかるもの（記録のドキュメント・PDF、一時ファイル・利用記録の書き出しのフォルダのもの）だけを、
   * 今までの共有を調べるとき（classify）と同じ決まりで分ける。見ないもの：フォルダ・データのスプレッドシート（報告だけ）、
   * フォルダから受けついだ共有、台帳にある共有（revalidate が見る）、「残す共有」の人。user は変えたあとの職員の行。
   * ロックの外で呼ぶ。budgetMs（既定 8 秒）で調べきれないときは、見た分だけ返して partial。
   * → { items: [外す件（classify の形）], ok（ドライブで調べられた）, partial, error }
   */
  untrackedFor: function (email, user, budgetMs) {
    var em = Shares.lower(email);
    var out = { items: [], ok: true, partial: false, error: '' };
    if (!Shares.isEmail(em) || Shares.keepList().indexOf(em) >= 0) return out;
    var started = Date.now();
    var budget = budgetMs === undefined ? 8000 : Math.max(0, Number(budgetMs) || 0);
    var files = [];
    try {
      var qe = em.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      var q = "('" + qe + "' in readers or '" + qe + "' in writers) and trashed = false";
      var token = '', pages = 0;
      do {
        var o = { q: q, pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true,
          fields: 'nextPageToken,files(id,name,mimeType,createdTime,parents,permissions(id,type,role,emailAddress,permissionDetails(inherited)))' };
        if (token) o.pageToken = token;
        var res = Drive.Files.list(o);
        files = files.concat(res.files || []);
        token = res.nextPageToken || '';
        pages++;
      } while (token && pages < 50 && Date.now() - started < budget);
      if (token) out.partial = true;
    } catch (e) {
      out.ok = false;
      out.error = U.truncate(U.str(e && e.message || e), 120);
      return out;
    }
    if (!files.length) return out;
    var folders = Shares.appFolderIds();
    var dbId = U.str(Props.get('DB_ID'));
    var tracked = {};
    Db.whereEquals('shares', 'email', em).forEach(function (r) {
      if (Shares.HELD.indexOf(r.state) >= 0 || r.state === 'reported') tracked[r.fileId + '|' + em] = r.state;
    });
    // フォルダの共有（報告だけ）がある人は、そのフォルダの下のファイルにも共有が見える。どこから来た共有かがわからない（マイドライブでは
    // permissionDetails が返らない）ものは、ファイルの共有として外さない（フォルダの共有は管理者がドライブで外す。spec 1.4）
    var hasFolderShare = Shares.reportedFor(em).length > 0;
    var users = {};
    users[em] = user || null;
    var env = { users: users, tracked: tracked, keep: [], records: Shares.fileRecords(), viewers: {},
      tempFolder: Exporter.TEMP_FOLDER, auditFolder: Shares.AUDIT_FOLDER };
    files.forEach(function (f) {
      if (!f || f.mimeType === Shares.FOLDER_MIME || f.id === dbId) return;
      var top = '';
      (f.parents || []).forEach(function (pid) { if (folders[pid]) top = folders[pid]; });
      if (!env.records[f.id] && !top) return;   // アプリのファイルとわからないもの（持ち主のほかのファイルなど）は見ない
      var mine = (f.permissions || []).filter(function (p) { return p.type === 'user' && p.role !== 'owner' && Shares.lower(p.emailAddress) === em; });
      if (!mine.length) return;
      var details = mine[0].permissionDetails;
      var direct = Array.isArray(details) && details.length ? details.some(function (d) { return d && d.inherited === false; }) : !hasFolderShare;
      if (!direct) return;
      Shares.classify({ id: f.id, name: f.name, mimeType: f.mimeType, createdTime: f.createdTime, permissions: [mine[0]] }, { inh: [], top: top }, env)
        .forEach(function (x) { if (x.action === 'revoke') out.items.push(x); });
    });
    return out;
  },

  /** 一時ファイル・利用記録の書き出しのフォルダの ID → 名前（作らない。まだなければ入らない） */
  appFolderIds: function () {
    var out = {};
    try {
      var rid = Props.get('FOLDER_ID');
      if (!rid) return out;
      var root = DriveApp.getFolderById(rid);
      [Exporter.TEMP_FOLDER, Shares.AUDIT_FOLDER].forEach(function (n) {
        var it = root.getFoldersByName(n);
        if (it.hasNext()) out[it.next().getId()] = n;
      });
    } catch (e) { /* フォルダがない：記録のファイルだけを見る */ }
    return out;
  },

  /**
   * untrackedFor で見つけた共有を、台帳に「外す順番待ち」で足してから外す（時間内に外しきれない分は shares.step と毎晩の自動処理）。
   * → { done, remaining, failed }
   */
  revokeUntracked: function (items, reason, opts) {
    opts = opts || {};
    if (!items || !items.length) return { done: 0, remaining: 0, failed: 0 };
    var rows = items.map(function (x) {
      return { id: U.id('SH'), fileId: x.fileId, fileName: U.truncate(x.fileName, 120), kind: x.kind || 'legacy', recordId: U.str(x.recordId), facilityId: U.str(x.facilityId),
        email: Shares.lower(x.email), role: x.role || 'reader', permissionId: U.str(x.permissionId), grantedAt: '', grantedBy: '', reason: '台帳を作る前の共有',
        expiresAt: '', driveExpiry: false, lastUsedAt: '', state: 'revoking', revokedAt: '', revokedBy: '', revokeReason: U.truncate(reason, 80), error: '' };
    });
    Shares.addLedger(rows);
    var by = opts.by || (opts.ctx && opts.ctx.email) || Auth.email();
    var r = Shares.revokeRows(rows, { reason: reason, by: by, budgetMs: opts.budgetMs });
    Logs.op(opts.ctx || Shares.sysCtx(), 'ドライブの共有を外した（' + U.truncate(reason, 30) + '・台帳を作る前の共有）', rows[0].email,
      '外した ' + r.done + '件・のこり ' + r.remaining + '件' + (r.failed ? '・外せなかった ' + r.failed + '件' : ''), opts.user && opts.user.facilityId);
    return { done: r.done, remaining: r.remaining, failed: r.failed };
  },

  /**
   * 職員の見られる範囲が変わったとき（止める・退職・異動・役割・担当クラス・変更の記録から戻す）の共有の見直し：台帳の共有（revalidate）と、
   * 台帳にない前の版の共有（untrackedFor・revokeUntracked）をまとめて、合わせて budgetMs（既定 20 秒）まで外す。
   * opts：{ ctx, by, user（変えたあとの行。なければ今の行）, budgetMs, untracked（先に調べた untrackedFor の結果。なければここで調べる） }
   * → { checked, revoked, remaining, failed, untracked: { found, ok, partial } }
   */
  offboard: function (email, reason, opts) {
    opts = opts || {};
    var started = Date.now();
    var budget = opts.budgetMs === undefined ? Shares.STEP_MS : Math.max(0, Number(opts.budgetMs) || 0);
    var left = function () { return Math.max(0, budget - (Date.now() - started)); };
    var em = Shares.lower(email);
    var user = opts.user || Db.get('users', em);
    var un = opts.untracked || Shares.untrackedFor(em, user, Math.min(8000, left()));
    var r = Shares.revalidate(em, reason, { ctx: opts.ctx, by: opts.by, user: user, budgetMs: left() });
    var u = Shares.revokeUntracked(un.items, reason, { ctx: opts.ctx, by: opts.by, user: user, budgetMs: left() });
    return { checked: r.checked + un.items.length, revoked: r.revoked + u.done, remaining: r.remaining + u.remaining, failed: r.failed + u.failed,
      untracked: { found: un.items.length, ok: un.ok, partial: !!un.partial } };
  },

  /** すべての人の共有を見直す（設定 staffView を変えたとき）。時間内に終わらない分は順番待ちに → { checked, revoked, remaining, failed } */
  revalidateAll: function (reason, opts) {
    opts = opts || {};
    var live = Db.all('shares').filter(function (r) { return r.state === 'active' || r.state === 'kept'; });
    if (!live.length) return { checked: 0, revoked: 0, remaining: 0, failed: 0 };
    var users = {};
    Db.all('users').forEach(function (u) { users[Shares.lower(u.email)] = u; });
    var byEmail = {}, bad = [];
    live.forEach(function (r) { var k = Shares.lower(r.email); (byEmail[k] = byEmail[k] || []).push(r); });
    Object.keys(byEmail).forEach(function (k) { bad = bad.concat(Shares.unjustified(byEmail[k], users[k] || null)); });
    var res = Shares.revokeRows(bad, { reason: reason, by: opts.by || (opts.ctx && opts.ctx.email) || Auth.email(), budgetMs: opts.budgetMs });
    if (bad.length) Logs.op(opts.ctx || Shares.sysCtx(), 'ドライブの共有を外した（' + U.truncate(reason, 30) + '）', '全員', '外した ' + res.done + '件・のこり ' + res.remaining + '件');
    return { checked: live.length, revoked: res.done, remaining: res.remaining, failed: res.failed };
  },

  /**
   * 記録を削除したとき：その記録のファイルの、持ち主以外の共有をすべて外す（「残す共有」の人をのぞく）。
   * 台帳にない共有（台帳を作る前の共有）も、記録のドキュメント・PDF からさがして外す。ロックの外で呼ぶ
   */
  revokeForRecord: function (recordId, reason, ctx) {
    var rec = recordId ? Db.get('records', recordId) : null;
    if (!rec) return { revoked: 0, remaining: 0, failed: 0 };
    var keep = Shares.keepList();
    var owner = Shares.ownerEmail();
    var rows = Db.whereEquals('shares', 'recordId', recordId).filter(function (r) {
      return Shares.HELD.indexOf(r.state) >= 0 && keep.indexOf(Shares.lower(r.email)) < 0;
    });
    var seen = {};
    rows.forEach(function (r) { seen[r.fileId + '|' + Shares.lower(r.email)] = true; });
    var extra = [];
    [Shares.fileIdOf(rec.docUrl), Shares.fileIdOf(rec.pdfUrl)].forEach(function (fid) {
      if (!fid) return;
      var perms = [];
      try { perms = Drive.Permissions.list(fid, { fields: 'permissions(id,type,role,emailAddress)', supportsAllDrives: true }).permissions || []; } catch (e) { perms = []; }
      perms.forEach(function (pm) {
        var em = Shares.lower(pm.emailAddress);
        if (pm.type !== 'user' || pm.role === 'owner' || !em || em === owner || keep.indexOf(em) >= 0 || seen[fid + '|' + em]) return;
        seen[fid + '|' + em] = true;
        extra.push({ id: U.id('SH'), fileId: fid, fileName: '', kind: 'legacy', recordId: rec.id, facilityId: rec.facilityId, email: em,
          role: pm.role === 'reader' || pm.role === 'commenter' ? 'reader' : 'writer', permissionId: U.str(pm.id), grantedAt: '', grantedBy: '',
          reason: '台帳を作る前の共有', expiresAt: '', driveExpiry: false, lastUsedAt: '', state: 'revoking', revokedAt: '', revokedBy: '',
          revokeReason: U.truncate(reason, 80), error: '' });
      });
    });
    Shares.addLedger(extra);
    var all = rows.concat(extra);
    if (!all.length) return { revoked: 0, remaining: 0, failed: 0 };
    var r = Shares.revokeRows(all, { reason: reason, by: ctx && ctx.email, budgetMs: Shares.STEP_MS });
    Logs.op(ctx || Shares.sysCtx(), 'ドライブの共有を外した（' + U.truncate(reason, 30) + '）', recordId, '外した ' + r.done + '件・のこり ' + r.remaining + '件', rec.facilityId);
    return { revoked: r.done, remaining: r.remaining, failed: r.failed };
  },

  /** 自動処理のときの「だれが」 */
  sysCtx: function () {
    var owner = Shares.lower(Props.get('OWNER_EMAIL')) || Shares.ownerEmail();
    return { email: owner, name: 'ほいくAI（自動）', role: 'admin', roleLabel: '管理者', facilityId: '本部', facilities: [], classIds: [],
      recordScope: [], readFacilities: [], can: { manageUsers: true, settings: true } };
  },

  /* ---------- 画面の操作（shares.*） ---------- */

  /**
   * 外す順番待ちの共有を少しずつ外す（shares.step。異動・停止のあと、画面が「ドライブの共有を外しています（12件中 8件）」を出しながら呼ぶ）。
   * 管理者はだれの分でも。園長・本部は、自分の担当の職員（p.email）の分だけ（spec 3.3 の「管理者」をこの分だけ広げた）
   * → { done, remaining, failed, total }
   */
  step: function (p, ctx) {
    var em = Shares.lower(p.email);
    if (ctx.role !== 'admin') {
      Auth.assert(!!(ctx.can.manageUsers && em), '共有を外せるのは管理者です。');
      var u = Db.get('users', em);
      Auth.assert(!!u && !u.deleted && ctx.facilities.indexOf(u.facilityId) >= 0 && ['admin', 'hq'].indexOf(Auth.roleKey(u.role)) < 0, '共有を外せるのは管理者です。');
    }
    var rows = (em ? Shares.liveRowsFor(em) : Db.all('shares')).filter(function (r) { return r.state === 'revoking'; });
    var r = Shares.revokeRows(rows, { by: ctx.email, budgetMs: Shares.STEP_MS });
    // stuck：外したあとに、一度外せなかったまま残っている共有（その人の分。人を決めないときはすべて）。
    // 画面は、続けて呼んだ shares.step のどれかで外せなかったら、最後の stuck と failedText を出す（見直し2・G2）
    var stuck = (em ? Shares.liveRowsFor(em) : Db.all('shares')).filter(Shares.isStuck).length;
    return { done: r.done, remaining: r.remaining, failed: r.failed, total: rows.length, stuck: stuck, failedText: Shares.failedText(stuck) };
  },

  /**
   * 管理者が選んだ共有を外す（shares.revoke { ids } か、その人の共有をすべて { email }、外せなかった共有をすべて { errors: true }）
   * → { done, remaining, failed }。管理者が選んだときは、残す共有（kept）・外せなかった共有（error）も外す
   */
  revoke: function (p, ctx) {
    Auth.assert(ctx.can.settings, '共有を外せるのは管理者です。');
    var rows;
    if (p.errors === true) rows = Db.all('shares').filter(function (r) { return r.state === 'error'; });
    else if (p.email) rows = Shares.liveRowsFor(p.email);
    else {
      var ids = U.list(p.ids);
      if (!ids.length) throw new AppError('外す共有を選んでください。');
      var found = Db.rowsById('shares', ids);
      rows = ids.map(function (id) { return found[String(id)] ? found[String(id)].obj : null; })
        .filter(function (r) { return r && Shares.HELD.indexOf(r.state) >= 0; });
    }
    var r = Shares.revokeRows(rows, { reason: '管理者が外した', by: ctx.email, budgetMs: Shares.STEP_MS });
    Logs.op(ctx, 'ドライブの共有を外した（管理者）', p.errors === true ? '外せなかった共有' : p.email || U.list(p.ids).join(','),
      '外した ' + r.done + '件・のこり ' + r.remaining + '件' + (r.failed ? '・外せなかった ' + r.failed + '件' : ''));
    return { done: r.done, remaining: r.remaining, failed: r.failed };
  },

  /**
   * 共有の一覧（shares.list。管理者）。p：{ email, facilityId, state（live＝開けるもの）, kind }
   * → { items（新しい順に500件まで）, total, counts（画面の札）, lastCheck, scan, limitText }
   * 担当する園の外の記録のファイルは、名前と記録IDを出さない（IT担当の管理者など）
   */
  list: function (p, ctx) {
    Auth.assert(ctx.can.settings, '共有の一覧を見られるのは管理者です。');
    p = p || {};
    var all = Db.all('shares');
    var users = {};
    Db.all('users').forEach(function (u) { users[Shares.lower(u.email)] = u; });
    var facName = { ALL: '本部' };
    Db.all('facilities').forEach(function (f) { facName[f.id] = f.name; });
    var scope = Access.recordScope(ctx);
    var now = U.now(), today = U.today();
    var userOff = function (em) {
      var u = users[Shares.lower(em)];
      return !u || !!u.deleted || Auth.statusKey(u.status) !== 'active' || Auth.leftOver(u, today);
    };
    // stoppedReported：止めた職員への、フォルダ・データのスプレッドシートの共有（報告だけ。アプリは外さないので、管理者がドライブで外す）
    var counts = { active: 0, stoppedUsers: 0, waiting: 0, reported: 0, errors: 0, kept: 0, stoppedReported: 0 };
    // 共有が残っている止めた職員（一覧は新しい500件までなので、「止めた職員に残っている共有をすべて外す」はこちらを使う）
    var stoppedEmails = [];
    all.forEach(function (r) {
      var off = r.email && userOff(r.email);
      if (r.state === 'active') {
        counts.active++;
        if (U.str(r.expiresAt) && U.str(r.expiresAt) <= now) counts.waiting++;
      }
      if (r.state === 'revoking') counts.waiting++;
      if (r.state === 'kept') counts.kept++;
      // 止めた職員に、まだドライブの共有が残っている（残す共有 kept もふくむ。止めた人は「残す共有」に入っていても数える）
      if (off && Shares.HELD.indexOf(r.state) >= 0) {
        counts.stoppedUsers++;
        var se = Shares.lower(r.email);
        if (/@/.test(se) && stoppedEmails.indexOf(se) < 0) stoppedEmails.push(se);
      }
      if (r.state === 'reported') { counts.reported++; if (off) counts.stoppedReported++; }
      if (r.state === 'error') counts.errors++;
    });
    var em = Shares.lower(p.email);
    var items = all.filter(function (r) {
      if (em && Shares.lower(r.email) !== em) return false;
      if (p.facilityId && r.facilityId !== p.facilityId) return false;
      if (p.kind && r.kind !== p.kind) return false;
      if (p.state === 'live') return Shares.HELD.indexOf(r.state) >= 0;
      if (p.state && r.state !== p.state) return false;
      return true;
    }).sort(function (a, b) {
      var x = U.str(a.revokedAt || a.lastUsedAt || a.grantedAt), y = U.str(b.revokedAt || b.lastUsedAt || b.grantedAt);
      return x < y ? 1 : (x > y ? -1 : 0);
    });
    var total = items.length;
    items = items.slice(0, 500).map(function (r) {
      var hide = !!r.recordId && !!r.facilityId && scope.indexOf(r.facilityId) < 0;
      var u = users[Shares.lower(r.email)];
      return {
        id: r.id, fileName: hide ? '（担当する園の外の記録のファイル）' : U.str(r.fileName), kind: r.kind, kindLabel: Shares.KIND_LABELS[r.kind] || r.kind,
        recordId: hide ? '' : U.str(r.recordId), facilityId: U.str(r.facilityId), facilityName: facName[r.facilityId] || '',
        email: r.email, name: u ? U.str(u.name) : '', userOff: !!(r.email && userOff(r.email)), role: r.role, roleLabel: r.role === 'writer' ? '直す' : '見る',
        grantedAt: U.str(r.grantedAt), expiresAt: U.str(r.expiresAt), driveExpiry: !!r.driveExpiry, state: r.state,
        stateLabel: Shares.STATE_LABELS[r.state] || r.state, revokedAt: U.str(r.revokedAt), revokeReason: U.str(r.revokeReason), error: U.str(r.error),
        reason: U.str(r.reason)
      };
    });
    var job = Jobs.state();
    return {
      items: items, total: total, counts: counts, stoppedEmails: stoppedEmails,
      lastCheck: job.lastRun ? { at: job.lastRun, revoked: Number(job.revoked) || 0, failed: Number(job.failed) || 0, ok: !!job.ok } : null,
      scan: Shares.scanState(), limitText: Shares.LIMIT_TEXT
    };
  },

  /* ---------- 期限・順番の見直し（毎晩の自動処理） ---------- */

  /**
   * 期限の切れた共有と、外す順番待ちの共有を外す（毎晩の自動処理・止まっているときの20秒の片づけ）。
   * 利用記録の書き出しは、期限が来たらファイルも消す。「残す共有」の人は外さずに kept にする。
   * 「残す共有」から消された人の kept は、理由があれば active に戻し、なければ外す（Shares.release）
   * → { expired, revoked, remaining, failed, kept, released }
   */
  sweep: function (budgetMs, opts) {
    opts = opts || {};
    var started = Date.now();
    var budget = budgetMs === undefined ? Shares.STEP_MS : budgetMs;
    var now = U.now();
    var keep = Shares.keepList();
    var kept = [], expiredRows = [], auditRows = [], queued = [], released = [];
    Db.all('shares').forEach(function (r) {
      // 外せなかった共有（error）は、自動ではもう一度外さない（/shares の「外せなかった共有」から管理者が「もう一度外す」）
      if (Shares.HELD.indexOf(r.state) < 0 || r.state === 'error') return;
      var keepIt = keep.indexOf(Shares.lower(r.email)) >= 0;
      if (r.state === 'kept') { if (!keepIt) released.push(r); return; }
      var past = !!U.str(r.expiresAt) && U.str(r.expiresAt) <= now;
      if (keepIt) { if (past || r.state === 'revoking') kept.push(r); return; }
      if (past) (r.kind === 'audit' ? auditRows : expiredRows).push(r);
      else if (r.state === 'revoking') queued.push(r);
    });
    if (kept.length) Shares.writeLedger(kept.map(function (r) { return { id: r.id, patch: { state: 'kept', revokeReason: '残す共有' } }; }));
    var left = function () { return Math.max(0, budget - (Date.now() - started)); };
    var by = opts.by || Shares.sysCtx().email;
    var rel = Shares.release(released, { by: by, budgetMs: left() });
    var a = Shares.revokeRows(auditRows, { reason: '期限（利用記録の書き出し）', by: by, budgetMs: left(), state: 'expired', trash: true });
    var b = Shares.revokeRows(expiredRows, { reason: '期限', by: by, budgetMs: left(), state: 'expired' });
    var c = Shares.revokeRows(queued, { by: by, budgetMs: left() });
    return { expired: a.done + b.done, revoked: c.done + rel.revoked, remaining: a.remaining + b.remaining + c.remaining + rel.remaining,
      failed: a.failed + b.failed + c.failed + rel.failed, kept: kept.length, released: released.length };
  },

  /**
   * 「残す共有」から消された人の kept の行を見直す：理由のある共有（その記録を今も見られる・期限の前）は active に戻し（ふつうの期限と見直しで扱う）、
   * 理由のない共有（期限切れ・止めた人・見られない記録）は外す。
   * フォルダ・データのスプレッドシートの共有（kind folder）は外さずに「報告だけ」（reported）に戻す（spec 1.4。「残す共有」を消しただけ・打ちまちがいで、
   * バックアップの管理者がデータのスプレッドシートを開けなくならないように。外すのは管理者が一覧で選んだときかドライブで）。
   * opts：{ by, budgetMs, ctx } → { checked, restored, reported, revoked, remaining, failed }
   */
  release: function (rows, opts) {
    opts = opts || {};
    var out = { checked: rows.length, restored: 0, reported: 0, revoked: 0, remaining: 0, failed: 0 };
    if (!rows.length) return out;
    var keepNow = Shares.keepList();
    var folders = rows.filter(function (r) { return r.kind === 'folder' && keepNow.indexOf(Shares.lower(r.email)) < 0; });
    if (folders.length) {
      Shares.writeLedger(folders.map(function (r) { return { id: r.id, patch: { state: 'reported', revokeReason: '「残す共有」から外した（フォルダの共有は外しません）' } }; }));
      out.reported = folders.length;
      rows = rows.filter(function (r) { return folders.indexOf(r) < 0; });
      if (!rows.length) return out;
    }
    var users = {};
    Db.all('users').forEach(function (u) { users[Shares.lower(u.email)] = u; });
    var byEmail = {}, bad = [];
    rows.forEach(function (r) { var k = Shares.lower(r.email); (byEmail[k] = byEmail[k] || []).push(r); });
    Object.keys(byEmail).forEach(function (k) { bad = bad.concat(Shares.unjustified(byEmail[k], users[k] || null)); });
    var badId = {};
    bad.forEach(function (r) { badId[r.id] = true; });
    var back = rows.filter(function (r) { return !badId[r.id] && Shares.keepList().indexOf(Shares.lower(r.email)) < 0; });
    if (back.length) Shares.writeLedger(back.map(function (r) { return { id: r.id, patch: { state: 'active', revokeReason: '' } }; }));
    out.restored = back.length;
    if (bad.length) {
      var res = Shares.revokeRows(bad, { reason: '「残す共有」から外した', by: opts.by || Shares.sysCtx().email, budgetMs: opts.budgetMs });
      out.revoked = res.done; out.remaining = res.remaining; out.failed = res.failed;
      Logs.op(opts.ctx || Shares.sysCtx(), 'ドライブの共有を外した（「残す共有」から外した）', Object.keys(byEmail).join(','),
        '外した ' + res.done + '件・のこり ' + res.remaining + '件・開けるままにした ' + back.length + '件');
    }
    return out;
  },

  /** 設定「残す共有」を保存したあと（Code.gs）：もう入っていない人の kept をすぐ見直す（20秒まで。のこりは毎晩の自動処理）→ release の結果 */
  releaseKept: function (opts) {
    var keep = Shares.keepList();
    var rows = Db.all('shares').filter(function (r) { return r.state === 'kept' && keep.indexOf(Shares.lower(r.email)) < 0; });
    return Shares.release(rows, opts || {});
  },

  /**
   * 開ける共有を、毎晩少しずつ順番に見直す（理由のなくなった共有を外す。どこまで見たかは SHARE_ROTATE）
   * → { checked, revoked, remaining, failed }
   */
  rotate: function (budgetMs, max) {
    var keep = Shares.keepList();
    var live = Db.all('shares').filter(function (r) { return r.state === 'active' || (r.state === 'kept' && keep.indexOf(Shares.lower(r.email)) < 0); });
    if (!live.length) { Props.del('SHARE_ROTATE'); return { checked: 0, revoked: 0, remaining: 0, failed: 0 }; }
    var from = Number(Props.get('SHARE_ROTATE')) || 0;
    if (from >= live.length) from = 0;
    var part = live.slice(from, from + (max || 300));
    Props.set('SHARE_ROTATE', String(from + part.length >= live.length ? 0 : from + part.length));
    // 「残す共有」から消された人の kept は、release と同じ扱い（フォルダの共有は「報告だけ」に戻し、外さない）
    var released = part.filter(function (r) { return r.state === 'kept'; });
    var started = Date.now();
    var rel = Shares.release(released, { budgetMs: budgetMs });
    part = part.filter(function (r) { return r.state !== 'kept'; });
    if (budgetMs !== undefined) budgetMs = Math.max(0, budgetMs - (Date.now() - started));
    var users = {};
    Db.all('users').forEach(function (u) { users[Shares.lower(u.email)] = u; });
    var byEmail = {}, bad = [];
    part.forEach(function (r) { var k = Shares.lower(r.email); (byEmail[k] = byEmail[k] || []).push(r); });
    Object.keys(byEmail).forEach(function (k) { bad = bad.concat(Shares.unjustified(byEmail[k], users[k] || null)); });
    var r = Shares.revokeRows(bad, { reason: '毎晩の見直し（見られなくなった記録など）', by: Shares.sysCtx().email, budgetMs: budgetMs });
    return { checked: part.length + released.length, revoked: r.done + rel.revoked, remaining: r.remaining + rel.remaining, failed: r.failed + rel.failed };
  },

  /* ---------- フォルダを歩く（今までの共有を調べる・毎晩の点検） ---------- */

  /** 人への共有のメールアドレス（持ち主をのぞく） */
  userEmails: function (perms) {
    var owner = Shares.ownerEmail();
    return (perms || []).filter(function (p) { return p.type === 'user' && p.role !== 'owner' && p.emailAddress && Shares.lower(p.emailAddress) !== owner; })
      .map(function (p) { return Shares.lower(p.emailAddress); });
  },

  /** フォルダの中を順に読む。state：{ queue: [{ id, top, inh }], token }。budgetMs を過ぎたら止めて false（続きは state に） */
  walk: function (state, budgetMs, visit) {
    var started = Date.now();
    while (state.queue.length) {
      if (Date.now() - started >= budgetMs) return false;
      var cur = state.queue[0];
      var q = { q: "'" + cur.id + "' in parents and trashed = false", pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true,
        fields: 'nextPageToken,files(id,name,mimeType,createdTime,permissions(id,type,role,emailAddress,domain))' };
      if (state.token) q.pageToken = state.token;
      var res = Drive.Files.list(q);
      (res.files || []).forEach(function (f) {
        visit(f, cur);
        if (f.mimeType === Shares.FOLDER_MIME) {
          var inh = cur.inh.concat(Shares.userEmails(f.permissions)).filter(function (e, i, a) { return a.indexOf(e) === i; }).slice(0, 60);
          state.queue.push({ id: f.id, top: cur.top || f.name, inh: inh });
        }
      });
      if (res.nextPageToken) state.token = res.nextPageToken;
      else { state.queue.shift(); state.token = ''; }
    }
    return true;
  },

  /** 歩き始め：アプリのフォルダ（ほいくAIのファイル）とデータのスプレッドシート → { state, first: [ファイルの形] } */
  walkStart: function () {
    var root = Folders.root();
    var perms = [];
    try { perms = Drive.Permissions.list(root.getId(), { fields: 'permissions(id,type,role,emailAddress,domain)', supportsAllDrives: true }).permissions || []; } catch (e) { perms = []; }
    var first = [{ id: root.getId(), name: root.getName(), mimeType: Shares.FOLDER_MIME, permissions: perms }];
    var db = Shares.dbPerms();
    if (db.id) {
      first.push({ id: db.id, name: db.name, isDb: true, mimeType: 'application/vnd.google-apps.spreadsheet',
        permissions: db.users.map(function (u) { return { id: u.id, type: 'user', role: u.role, emailAddress: u.email }; })
          .concat(db.link.map(function (l) { return { id: l.id, type: l.type, role: 'reader', domain: l.domain }; })) });
    }
    return { first: first, state: { queue: [{ id: root.getId(), top: '', inh: Shares.userEmails(perms) }], token: '' } };
  },

  /** データのスプレッドシートの共有（持ち主以外の人・リンク）→ { id, name, users: [{ email, role, id }], link: [{ id, type, domain }] } */
  dbPerms: function () {
    var id = Props.get('DB_ID');
    var out = { id: U.str(id), name: 'データのスプレッドシート', users: [], link: [] };
    if (!id) return out;
    try {
      var perms = Drive.Permissions.list(id, { fields: 'permissions(id,type,role,emailAddress,domain)', supportsAllDrives: true }).permissions || [];
      var owner = Shares.ownerEmail();
      perms.forEach(function (p) {
        if (p.type === 'anyone' || p.type === 'domain') out.link.push({ id: U.str(p.id), type: p.type, domain: U.str(p.domain) });
        else if (p.type === 'user' && p.role !== 'owner' && Shares.lower(p.emailAddress) !== owner) out.users.push({ email: Shares.lower(p.emailAddress), role: p.role, id: U.str(p.id) });
      });
    } catch (e) { out.error = U.truncate(U.str(e && e.message || e), 120); }
    return out;
  },

  /** データのスプレッドシートが持ち主以外に共有されていないか（設定の進み具合。10分覚えておく）→ { ok, users, link } */
  dbSharing: function () {
    var cache = null, key = 'db-sharing';
    try { cache = CacheService.getScriptCache(); var c = cache.get(key); if (c) return JSON.parse(c); } catch (e) { cache = null; }
    var d = Shares.dbPerms();
    var keep = Shares.keepList();
    var users = d.users.map(function (u) { return u.email; }).filter(function (e) { return keep.indexOf(e) < 0; });
    var res = { ok: !d.error && !users.length && !d.link.length, users: users.length, link: d.link.length > 0 };
    try { if (cache) cache.put(key, JSON.stringify(res), 600); } catch (e2) { /* なし */ }
    return res;
  },

  /** リンク・組織全体への共有を止める（ファイルもフォルダも）→ true / false */
  resetLink: function (id, isFolder) {
    try {
      var f = isFolder ? DriveApp.getFolderById(id) : DriveApp.getFileById(id);
      f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      return true;
    } catch (e) {
      console.warn('リンクの共有を止められませんでした: ' + id + ' ' + (e && e.message || e));
      return false;
    }
  },

  /** アプリの記録のファイル（ドキュメント・PDF）→ 記録（今までの共有を調べるとき。見せるためではなく、共有を残してよいかを決めるため） */
  fileRecords: function () {
    var map = {};
    Db.all('records').forEach(function (r) {
      [Shares.fileIdOf(r.docUrl), Shares.fileIdOf(r.pdfUrl)].forEach(function (fid) { if (fid) map[fid] = r; });
    });
    return map;
  },

  /** 分ける決まりに使うもの（1回の呼び出しで1回だけ読む） */
  env: function () {
    var users = {};
    Db.all('users').forEach(function (u) { users[Shares.lower(u.email)] = u; });
    var tracked = {};
    Db.all('shares').forEach(function (r) {
      if (Shares.HELD.indexOf(r.state) >= 0 || r.state === 'reported') tracked[r.fileId + '|' + Shares.lower(r.email)] = r.state;
    });
    return { users: users, tracked: tracked, keep: Shares.keepList(), records: Shares.fileRecords(), viewers: {},
      tempFolder: Exporter.TEMP_FOLDER, auditFolder: Shares.AUDIT_FOLDER };
  },

  /**
   * 1つのファイル・フォルダの共有を分ける（今までの共有を調べる・毎晩の点検で同じ決まり）
   * → [{ action: revoke|keep|report|reset|kept, fileId, fileName, email, role, permissionId, kind, recordId, facilityId, why, expiresAt, folder }]
   */
  classify: function (f, cur, env) {
    var out = [];
    var folder = f.mimeType === Shares.FOLDER_MIME;
    var owner = Shares.ownerEmail();
    (f.permissions || []).forEach(function (p) {
      var base = { fileId: f.id, fileName: U.str(f.name), folder: folder, permissionId: U.str(p.id) };
      if (p.type === 'anyone' || p.type === 'domain') {
        out.push(Object.assign(base, { action: 'reset', kind: folder || f.isDb ? 'folder' : 'legacy', role: p.role === 'writer' ? 'writer' : 'reader',
          email: p.type === 'anyone' ? '（リンクを知っている人）' : '（' + (p.domain || '組織') + 'の全員）', why: 'リンク・組織全体への共有は止めます' }));
        return;
      }
      if (p.type !== 'user' || p.role === 'owner') return;
      var em = Shares.lower(p.emailAddress);
      if (!em || em === owner) return;
      if ((cur.inh || []).indexOf(em) >= 0) return;   // 上のフォルダから受けついだ共有（上のフォルダの方で報告する）
      var role = p.role === 'reader' || p.role === 'commenter' ? 'reader' : 'writer';
      Object.assign(base, { email: em, role: role });
      if (env.keep.indexOf(em) >= 0) { out.push(Object.assign(base, { action: 'kept', kind: folder || f.isDb ? 'folder' : 'legacy', why: '残す共有' })); return; }
      if (folder || f.isDb) {
        out.push(Object.assign(base, { action: 'report', kind: 'folder', why: f.isDb ? 'データのスプレッドシートの共有（外しません）' : 'フォルダの共有（外しません）' }));
        return;
      }
      if (env.tracked[f.id + '|' + em]) return;        // 台帳にある共有（期限と見直しで扱う）
      var user = env.users[em];
      var t = null;
      if (user && !user.deleted && Auth.statusKey(user.status) === 'active') {
        if (!env.viewers[em]) { var b = Auth.build(user); env.viewers[em] = { t: b, v: Access.viewer(b, []) }; }
        t = env.viewers[em];
      }
      var created = Date.parse(U.str(f.createdTime));
      if (isNaN(created)) created = Date.now();
      var ageDays = (Date.now() - created) / 86400000;
      if (cur.top === env.tempFolder) {
        if (t && ageDays < Shares.TEMP_DAYS) out.push(Object.assign(base, { action: 'keep', kind: 'temp', why: '一時ファイル（' + Shares.TEMP_DAYS + '日で消えます）', expiresAt: Shares.stamp(created + Shares.TEMP_DAYS * 86400000) }));
        else out.push(Object.assign(base, { action: 'revoke', kind: 'temp', why: t ? '古い一時ファイル' : '利用中でない人' }));
        return;
      }
      if (cur.top === env.auditFolder) {
        var days = Shares.daysFor('audit');
        if (t && t.t.auditor && ageDays < days) out.push(Object.assign(base, { action: 'keep', kind: 'audit', why: '利用記録を確認できる人', expiresAt: Shares.stamp(created + days * 86400000) }));
        else out.push(Object.assign(base, { action: 'revoke', kind: 'audit', why: !t ? '利用中でない人' : (t.t.auditor ? '期限を過ぎた書き出し' : '利用記録を確認できない人') }));
        return;
      }
      var rec = env.records[f.id];
      if (rec) {
        Object.assign(base, { kind: 'legacy', recordId: rec.id, facilityId: rec.facilityId });
        // 前の版の編集用のドキュメント（Google ドキュメント）は、ドキュメントの共有の日数（docShareDays）で
        var keepDays = f.mimeType === Shares.DOC_MIME ? Shares.daysFor('doc') : Shares.daysFor('open');
        if (t && !rec.deleted && t.v.can(rec)) out.push(Object.assign(base, { action: 'keep', why: 'その記録を今も見られる人', expiresAt: Shares.stamp(Date.now() + keepDays * 86400000) }));
        else out.push(Object.assign(base, { action: 'revoke', why: !t ? '利用中でない人' : (rec.deleted ? '削除した記録' : 'その記録を見られない人') }));
        return;
      }
      out.push(Object.assign(base, { action: 'revoke', kind: 'legacy', why: 'アプリの記録と結びつかない共有' }));
    });
    return out;
  },

  /**
   * 分けた結果を、台帳とドライブに当てる（ロックの外でドライブ、台帳は短いロックで）。
   * 1件ずつ、リンクの共有を止め（ドライブ）、台帳の行は ADD_BATCH 行ずつまとめて足す。budgetMs（既定 20 秒）を過ぎたら、のこりの件は当てずに
   * left に返す（呼んだ側が次の呼び出しに回す。少なくとも1件は当てる）。外す共有は「外す順番待ち」の行を足してから、のこりの時間で外す
   * （外しきれなかった分は shares.step と毎晩の自動処理）。
   * 報告・残す共有で、もう台帳にあるものは足さない → { revoked, kept, reported, reset, failed, remaining, left: [当てなかった件] }
   */
  apply: function (items, ctx, budgetMs) {
    var started = Date.now();
    var budget = budgetMs === undefined ? Shares.STEP_MS : Math.max(0, Number(budgetMs) || 0);
    var timeLeft = function () { return Math.max(0, budget - (Date.now() - started)); };
    var out = { revoked: 0, kept: 0, reported: 0, reset: 0, failed: 0, remaining: 0, left: [] };
    var by = ctx ? ctx.email : Shares.sysCtx().email;
    var mk = function (x, state, extra) {
      return Object.assign({
        id: U.id('SH'), fileId: x.fileId, fileName: U.truncate(x.fileName, 120), kind: x.kind || 'legacy', recordId: U.str(x.recordId), facilityId: U.str(x.facilityId),
        email: x.email, role: x.role || 'reader', permissionId: U.str(x.permissionId), grantedAt: '', grantedBy: '', reason: U.truncate(x.why, 80),
        expiresAt: U.str(x.expiresAt), driveExpiry: false, lastUsedAt: U.now(), state: state, revokedAt: '', revokedBy: '', revokeReason: '', error: ''
      }, extra || {});
    };
    var toRevoke = [], adds = [];
    var flush = function () { if (adds.length) { Shares.addLedger(adds); adds = []; } };
    var i = 0;
    for (; i < items.length; i++) {
      // 時間は1件ごとに見る（リンクを止めるのはドライブを1回呼ぶ）。少なくとも1件は当てる
      if (i > 0 && !timeLeft()) break;
      var x = items[i];
      if (x.action === 'keep') { adds.push(mk(x, 'active')); out.kept++; }
      else if (x.action === 'kept') { adds.push(mk(x, 'kept')); out.kept++; }
      else if (x.action === 'report') { adds.push(mk(x, 'reported')); out.reported++; }
      else if (x.action === 'revoke') { var row = mk(x, 'revoking', { revokeReason: U.truncate(x.why, 80) }); adds.push(row); toRevoke.push(row); }
      else if (x.action === 'reset') {
        var ok = Shares.resetLink(x.fileId, x.folder);
        adds.push(mk(x, ok ? 'revoked' : 'error', { revokedAt: U.now(), revokedBy: by, revokeReason: 'リンク・組織全体への共有を止めた', error: ok ? '' : '止められませんでした' }));
        if (ok) out.reset++; else out.failed++;
      }
      if (adds.length >= Shares.ADD_BATCH) flush();
    }
    flush();
    out.left = items.slice(i);
    var r = Shares.revokeRows(toRevoke, { by: by, budgetMs: timeLeft() });
    out.revoked = r.done; out.failed += r.failed; out.remaining = r.remaining;
    return out;
  },

  /**
   * 調べる途中の続き（scan の cursor）を、スクリプトのキャッシュに置く。head：{ cursor, by, walked }。
   * 続きの位置（state。フォルダが多く、フォルダの共有の人が多いと 100KB をこえる）と、時間内に当てなかった件（pending）は、
   * 1つの文字にして WALK_CHUNK 字ずつ（UTF-8 で 90KB まで。キャッシュの1つは 100KB まで）に分けて置く。
   * 分けても WALK_CACHE_PARTS をこえる・キャッシュが断るときは、置かずに false（呼んだ側が SCAN_TOO_BIG で知らせる）
   */
  WALK_CHUNK: 30000,
  WALK_CACHE_PARTS: 40,
  putWalk: function (key, head, state, pending) {
    var text = JSON.stringify({ state: state, pending: pending || [] });
    var parts = [];
    for (var start = 0; start < text.length;) {
      var end = Math.min(text.length, start + Shares.WALK_CHUNK);
      // サロゲートペア（絵文字など）を2つに分けない（分けるとキャッシュで文字がこわれる）
      if (end < text.length) { var c = text.charCodeAt(end - 1); if (c >= 0xD800 && c <= 0xDBFF) end--; }
      parts.push(text.slice(start, end));
      start = end;
    }
    if (parts.length > Shares.WALK_CACHE_PARTS) return false;
    var vals = {};
    vals[key] = JSON.stringify(Object.assign({}, head, { parts: parts.length }));
    parts.forEach(function (x, n) { vals[key + ':p' + n] = x; });
    try {
      CacheService.getScriptCache().putAll(vals, 3600);
      return true;
    } catch (e) {
      Shares.delWalk(key);
      return false;
    }
  },
  /** putWalk で置いた続き → { body: head, state, pending } / null（ない・欠けている・古い形） */
  getWalk: function (key) {
    var cache = CacheService.getScriptCache();
    var body = U.parseJson(cache.get(key), null);
    var n = body ? Number(body.parts) || 0 : 0;
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + ':p' + i);
    var got = cache.getAll(keys);
    var text = '';
    for (var j = 0; j < n; j++) {
      var part = got[key + ':p' + j];
      if (part === null || part === undefined) return null;
      text += part;
    }
    var o = U.parseJson(text, null);
    if (!o || !o.state) return null;
    return { body: body, state: o.state, pending: Array.isArray(o.pending) ? o.pending : [] };
  },
  delWalk: function (key) {
    var cache = CacheService.getScriptCache();
    var body = U.parseJson(cache.get(key), null);
    var keys = [key];
    for (var i = 0; body && i < (Number(body.parts) || 0); i++) keys.push(key + ':p' + i);
    cache.removeAll(keys);
  },

  /** 今までの共有を調べた結果（スクリプトのプロパティ SHARE_SCAN）→ { dryAt, confirmedAt, toRevoke, toKeep, reported, revoked } / null */
  scanState: function () {
    var s = U.parseJson(Props.get('SHARE_SCAN'), null);
    if (!s || typeof s !== 'object') return null;
    return { dryAt: U.str(s.dryAt), confirmedAt: U.str(s.confirmedAt), toRevoke: Number(s.toRevoke) || 0, toKeep: Number(s.toKeep) || 0,
      reported: Number(s.reported) || 0, revoked: Number(s.revoked) || 0 };
  },

  /** 外す予定の1件の印（ファイル・共有のID・相手・すること。調べた結果と、外すときにくらべる。12字） */
  itemKey: function (x) {
    return U.sha256Hex([x.fileId, x.permissionId, Shares.lower(x.email), x.action].join('|')).slice(0, 12);
  },
  /** 管理者ごとの「調べた結果の外す予定」の置き場（スクリプトのプロパティ） */
  scanSetKey: function (email) {
    return 'SHARE_SCAN_SET_' + U.sha256Hex(Shares.lower(email)).slice(0, 10);
  },

  /**
   * 今までの共有を調べる（shares.scan。管理者）。spec 1.4：はじめは「調べるだけ」（dryRun。何も変えない）で「外す予定」「残す」を出し、
   * 管理者が「この内容で共有を外す」（confirm）を押すと、その人が調べた結果の「外す予定」にあったものだけを外す（調べてから 24 時間以内。
   * 調べたあとに増えた共有は外さず、次に調べたときに出す）。続き（cursor）と外す予定は、管理者ごとに覚える（2人が同時に調べても混ざらない）。
   * 1回は 20 秒まで歩き、終わらなければ cursor を返すので、画面が { cursor } を付けてもう一度呼ぶ
   * → { dryRun, done, scanned, toRevoke: [..], toKeep: [..], reported: [..], counts, cursor, result?（confirm のとき）, skipped?（外す予定になかった数） }
   */
  scan: function (p, ctx) {
    Auth.assert(ctx.can.settings, '今までの共有を調べられるのは管理者です。');
    p = p || {};
    var dry = !p.confirm;
    var saved = U.parseJson(Props.get('SHARE_SCAN'), {}) || {};
    var setKey = Shares.scanSetKey(ctx.email);
    var approved = null;
    if (!dry) {
      var set = U.parseJson(Shares.getBig(setKey), null);
      var fresh = !!set && !!set.at && set.done && Date.now() - Shares.msOf(set.at) < 24 * 3600 * 1000;
      if (!fresh) throw new AppError('先に「今までの共有を調べる（まだ外しません）」を押して、外す予定を確かめてください。', 'SCAN_FIRST');
      approved = {};
      U.str(set.keys).split(',').forEach(function (k) { if (k) approved[k] = true; });
    }
    // 続き（cursor）は、この人が始めた同じ種類の歩きのときだけ
    var walkKey = 'share-scan:' + (dry ? 'dry' : 'go') + ':' + U.sha256Hex(Shares.lower(ctx.email)).slice(0, 16);
    var st = null, first = !p.cursor;
    var env = Shares.env();
    var items = [];
    var scanned = 0;
    // 前の呼び出しで、時間が足りず当てなかった件（外す予定と照らし合わせたあとのもの）。この呼び出しで先に当てる
    var carried = [], walked = false;
    if (!first) {
      var c = Shares.getWalk(walkKey);
      if (!c || c.body.cursor !== p.cursor || c.body.by !== ctx.email) throw new AppError('調べる途中の情報が古くなりました。もう一度はじめから押してください。', 'SCAN_FIRST');
      st = c.state;
      carried = c.pending;
      walked = !!c.body.walked;
    } else {
      var w = Shares.walkStart();
      st = w.state;
      w.first.forEach(function (f) { scanned++; items = items.concat(Shares.classify(f, { inh: [], top: '' }, env)); });
    }
    var done = walked || Shares.walk(st, Shares.STEP_MS, function (f, cur) { scanned++; items = items.concat(Shares.classify(f, cur, env)); });
    var pick = function (a) { return items.filter(function (x) { return a.indexOf(x.action) >= 0; }); };
    var view = function (x) { return { fileName: x.fileName, email: x.email, role: x.role === 'writer' ? '直す' : '見る', why: x.why, kind: x.kind || '', folder: !!x.folder }; };
    var toRevoke = pick(['revoke', 'reset']), toKeep = pick(['keep', 'kept']), reported = pick(['report']);
    var res = { dryRun: dry, done: done, scanned: scanned, toRevoke: toRevoke.map(view), toKeep: toKeep.map(view), reported: reported.map(view),
      counts: { toRevoke: toRevoke.length, toKeep: toKeep.length, reported: reported.length }, cursor: '' };
    var leftover = [];
    if (!dry) {
      // 外すのは、調べた結果の「外す予定」にあったものだけ（spec 6.4.8：confirm は toRevoke をそのまま外す）。
      // 報告・残す共有で、もう台帳にあるものは足さない（何回押しても同じ）
      var skipped = 0;
      res.result = Shares.apply(carried.concat(items.filter(function (x) {
        if (x.action === 'revoke' || x.action === 'reset') {
          if (approved[Shares.itemKey(x)]) return true;
          skipped++;
          return false;
        }
        return !((x.action === 'report' || x.action === 'kept') && env.tracked[x.fileId + '|' + x.email]);
      })), ctx);
      // 時間内に当てきれなかった件は、続き（cursor）で次の呼び出しが先に当てる（1回の呼び出しを長くしない）
      leftover = res.result.left;
      delete res.result.left;
      res.skipped = skipped;
    }
    if (!done || leftover.length) {
      res.cursor = Utilities.getUuid();
      var head = { cursor: res.cursor, by: ctx.email, walked: done };
      if (!Shares.putWalk(walkKey, head, st, leftover)) {
        // 続きを置けないほど大きい（分けて置いても入らない。ふつうはない）。
        // 調べるだけのときは、まだ何も変えていないので、そのまま知らせる（cursor を返すと、次の呼び出しが「古くなりました」をくり返す）
        if (dry) throw new AppError(ERROR_TEXT.SCAN_TOO_BIG, 'SCAN_TOO_BIG');
        // 外すとき：当てなかった件は、ここで当てる（時間はかかるが、なくさない）
        if (leftover.length) {
          var more = Shares.apply(leftover, ctx, 4 * 60 * 1000);
          ['revoked', 'kept', 'reported', 'reset', 'failed', 'remaining'].forEach(function (k) { res.result[k] += more[k]; });
          leftover = more.left;
        }
        if (done && !leftover.length) { res.cursor = ''; Shares.delWalk(walkKey); }
        else if (!Shares.putWalk(walkKey, head, st, leftover)) {
          // 歩く続きも置けない：ここまでに外した分は台帳と操作記録に残し、はじめから押し直してもらう
          Logs.op(ctx, '今までの共有を外す：途中で止めた（フォルダが大きすぎて続きを覚えられない）', '共有',
            '外した ' + (res.result.revoked + res.result.reset) + '件・見たファイル ' + scanned + '件');
          throw new AppError(ERROR_TEXT.SCAN_TOO_BIG, 'SCAN_TOO_BIG');
        }
      }
    } else Shares.delWalk(walkKey);
    // 当てていない件が残っているあいだは、終わっていない（画面は cursor を付けて続けて呼ぶ）
    res.done = done && !leftover.length;
    // 外す予定の印を、調べた管理者ごとに覚える（はじめの呼び出しで0から。入りきらない分は外さない＝次に調べたときに出る）
    if (dry) {
      var prevSet = first ? null : U.parseJson(Shares.getBig(setKey), null);
      var keys = (prevSet && prevSet.keys ? U.str(prevSet.keys).split(',').filter(String) : []).concat(toRevoke.map(Shares.itemKey));
      var body = { at: U.now(), by: ctx.email, done: done, keys: keys.join(',') };
      while (!Shares.putBig(setKey, JSON.stringify(body), Shares.SCAN_SET_PARTS) && keys.length) {
        keys = keys.slice(0, Math.floor(keys.length * 0.8));
        body.keys = keys.join(',');
        body.cut = true;
      }
      // ほかの管理者の、使わなくなった（24時間を過ぎた）外す予定は消す（スクリプトのプロパティをふくらませない）
      var sets = saved.sets && typeof saved.sets === 'object' ? saved.sets : {};
      sets[setKey] = body.at;
      Object.keys(sets).forEach(function (k) {
        if (k !== setKey && Date.now() - Shares.msOf(sets[k]) > 24 * 3600 * 1000) { Shares.delBig(k); delete sets[k]; }
      });
      saved.sets = sets;
    } else if (res.done) {
      Shares.delBig(setKey);
      if (saved.sets) delete saved.sets[setKey];
    }
    // 合計は呼び出しごとに足していく（はじめの呼び出しで0から）
    var sum = function (k, n) { saved[k] = (first ? 0 : Number(saved[k]) || 0) + n; };
    if (dry) {
      sum('dryRevoke', toRevoke.length); sum('dryKeep', toKeep.length); sum('dryReported', reported.length);
      if (done) { saved.dryAt = U.now(); saved.dryBy = ctx.email; saved.toRevoke = saved.dryRevoke; saved.toKeep = saved.dryKeep; saved.reported = saved.dryReported; }
    } else {
      sum('goRevoked', res.result.revoked + res.result.reset);
      if (res.done) { saved.confirmedAt = U.now(); saved.revoked = saved.goRevoked; }
    }
    Props.set('SHARE_SCAN', JSON.stringify(saved));
    if (res.done) {
      Logs.op(ctx, dry ? '今までの共有を調べた（まだ外さない）' : '今までの共有を外した', '共有',
        dry ? '外す予定 ' + saved.toRevoke + '件・残す ' + saved.toKeep + '件・報告 ' + saved.reported + '件' : '外した ' + saved.revoked + '件');
    }
    return res;
  },

  /**
   * 毎晩の点検：リンク・組織全体への共有を止め、フォルダとデータのスプレッドシートの人への共有を報告（外さない）。
   * 歩き終わったら、もう見つからない報告は gone にする。続きは SHARE_WALK（スクリプトのプロパティに分けて書く。WALK_PARTS（80KB）をこえるときは次の晩にはじめから）
   * → { scanned, reset, reported, done }
   */
  inspect: function (budgetMs) {
    var env = Shares.env();
    var st = U.parseJson(Shares.getBig('SHARE_WALK'), null);
    var items = [], scanned = 0;
    if (!st || !st.queue || !st.queue.length) {
      var w = Shares.walkStart();
      st = w.state;
      st.seen = [];
      w.first.forEach(function (f) { scanned++; items = items.concat(Shares.classify(f, { inh: [], top: '' }, env)); });
    }
    var budget = budgetMs === undefined ? 60000 : budgetMs;
    var done = Shares.walk(st, budget, function (f, cur) { scanned++; items = items.concat(Shares.classify(f, cur, env)); });
    // 毎晩は、リンクの共有を止めることと、報告・残す共有を台帳に書くことだけ（ファイルの人への共有は、台帳の期限と見直しで扱う）
    var act = items.filter(function (x) { return x.action === 'reset' || x.action === 'report' || (x.action === 'kept' && (x.folder || x.kind === 'folder')); });
    st.seen = (st.seen || []).concat(items.filter(function (x) { return x.action === 'report' || x.action === 'kept'; }).map(function (x) { return x.fileId + '|' + x.email; }));
    // 当てる時間は、歩く時間と同じだけ（ここには外す共有はない）。当てきれなかった件は、次に歩きなおしたときにまた見つかる
    var res = Shares.apply(act.filter(function (x) { return x.action === 'reset' || !env.tracked[x.fileId + '|' + x.email]; }), null, budget);
    if (done) {
      Shares.delBig('SHARE_WALK');
      var seen = {};
      st.seen.forEach(function (k) { seen[k] = true; });
      var goneRows = Db.all('shares').filter(function (r) { return r.state === 'reported' && !seen[r.fileId + '|' + Shares.lower(r.email)]; });
      Shares.writeLedger(goneRows.map(function (r) { return { id: r.id, patch: { state: 'gone', revokeReason: 'もう共有されていない' } }; }));
      try { CacheService.getScriptCache().remove('db-sharing'); } catch (e) { /* なし */ }
    } else if (!Shares.putBig('SHARE_WALK', JSON.stringify(st), Shares.WALK_PARTS)) {
      // 大きすぎて覚えられない（とても大きなフォルダ）：次の晩にはじめから。操作記録に残す
      Shares.delBig('SHARE_WALK');
      Logs.op(Shares.sysCtx(), '毎晩の点検：フォルダが大きすぎて続きを覚えられませんでした', '共有', '見たファイル ' + scanned + '件');
    }
    return { scanned: scanned, reset: res.reset, reported: act.filter(function (x) { return x.action === 'report'; }).length, done: done, remaining: res.left.length };
  },

  /* ---------- 動作の点検 ---------- */

  /**
   * 動作の点検（SelfTest.run から）：一時ファイルを作り、利用中の職員1人に期限つき・期限なしの共有を付けて、一覧で確かめ、外し、ファイルを消す。
   * 期限つき共有がこのドライブで使えるかを残す（SHARE_EXPIRY_OK）。使えなくても「注意」（毎晩の自動処理が外す）
   */
  selfCheck: function () {
    var items = [];
    var owner = Shares.ownerEmail();
    var target = '';
    try {
      var us = Db.all('users').filter(function (u) { return !u.deleted && Auth.statusKey(u.status) === 'active' && Shares.lower(u.email) !== owner && Shares.isEmail(u.email); });
      us.sort(function (a, b) { return (Auth.roleKey(a.role) === 'admin' ? 0 : 1) - (Auth.roleKey(b.role) === 'admin' ? 0 : 1); });
      target = us.length ? Shares.lower(us[0].email) : '';
    } catch (e) { target = ''; }
    if (!target) {
      items.push({ key: 'share', label: 'ドライブの共有', ok: true, warn: true, detail: '共有を試す相手がいません（持ち主のほかに、利用中の職員を登録してから点検してください）' });
      return items;
    }
    var fileId = '';
    var opts = { sendNotificationEmail: false, supportsAllDrives: true, fields: 'id' };
    var listed = function () {
      return (Drive.Permissions.list(fileId, { fields: 'permissions(id,emailAddress)', supportsAllDrives: true }).permissions || [])
        .some(function (x) { return Shares.lower(x.emailAddress) === target; });
    };
    try {
      fileId = Folders.root().createFile('動作の点検（すぐ消します）.txt', 'ほいくAIの動作の点検', 'text/plain').getId();
      var withExpiry = true, expErr = '';
      try {
        var p1 = Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: target, expirationTime: new Date(Date.now() + 86400000).toISOString() }, fileId, opts);
        Drive.Permissions.remove(fileId, p1.id, { supportsAllDrives: true });
      } catch (e1) { withExpiry = false; expErr = U.truncate(U.str(e1 && e1.message || e1), 80); }
      var p2 = Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: target }, fileId, opts);
      var seen = listed();
      Drive.Permissions.remove(fileId, p2.id, { supportsAllDrives: true });
      var gone = !listed();
      items.push({ key: 'share', label: 'ドライブの共有（付ける・確かめる・外す）', ok: seen && gone,
        detail: seen && gone ? '一時ファイルで、共有を付けて外せました（お知らせのメールは送っていません）' : '共有を' + (seen ? '外せませんでした' : '付けられませんでした') });
      try { Props.set('SHARE_EXPIRY_OK', withExpiry ? '1' : '0'); } catch (e2) { /* なし */ }
      items.push({ key: 'shareExpiry', label: '期限つき共有', ok: true, warn: !withExpiry,
        detail: withExpiry ? 'このドライブで使えます（期限が来るとドライブが外します）' : 'このドライブでは使えません（毎晩の点検で外します）' + (expErr ? '（' + expErr + '）' : '') });
    } catch (e) {
      items.push({ key: 'share', label: 'ドライブの共有（付ける・確かめる・外す）', ok: false,
        detail: '点検できませんでした（' + U.truncate(U.str(e && e.message || e), 120) + '）。authorize を実行して、ドライブの権限を許可してください' });
    } finally {
      if (fileId) {
        var removed = Shares.removeFile(fileId);
        items.push({ key: 'shareTrash', label: '点検のファイルを消す', ok: removed, detail: removed ? '消しました' : '消せませんでした（ドライブで「動作の点検（すぐ消します）」を消してください）' });
      }
    }
    return items;
  }
};

var GS_V_Shares = '6.0.0';
