/**
 * ほいくAI — 毎晩の自動処理（spec 1.4・V5）
 *
 * Jobs.nightly_ は、毎晩 2時10分ごろ、アプリの持ち主（デプロイしたアカウント）のトリガーで動きます。1回のロックは3秒まで（台帳は短いロックで）。
 *  1. 契約の終わりの日（leftAt）を過ぎた人の利用を止めて、共有を外す（契約の終わりの日は、その日まで使える。次の日の朝に止める）
 *  2. 期限の切れた共有・外す順番待ちの共有を外す（利用記録の書き出しは、期限が来たらファイルも消す）。
 *     「残す共有」から外された人の共有（kept）も、ここで見直す
 *  3. 開ける共有を順番に見直す（見られなくなった記録の共有を外す）
 *  4. 14日より前の一時ファイル（ダウンロード用）を消す
 *  5. 期限を過ぎた利用記録の書き出しを消す
 *  6. 古い引き継ぎメモを消す（設定 memoKeepDays）
 *  7. アプリのフォルダとデータのスプレッドシートの、リンク・組織全体への共有を止め、人への共有を報告する（外さない）
 * 結果はスクリプトのプロパティ JOB_STATUS { lastRun, ok, steps, errors, owner, … } と操作記録に残します。
 * 26時間動いていないときは、管理者のホームを開いたあとに、画面が jobs.status { sweep: true } で20秒だけ片づけます。
 *
 * トリガーの持ち主（spec 1.4）：Webアプリからの jobs.install は、いつもデプロイしたアカウントとして動くので、そのアカウントのトリガーになります。
 * スプレッドシートのメニュー（押した人として動く）からは、アプリの持ち主（OWNER_EMAIL）のアカウントのときだけ始めます。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */

/** トリガーから呼ぶ入口（「_」のない名前。Webアプリの画面から呼ばれても、このスクリプトのトリガー・持ち主・管理者でなければ断る） */
function jobsNightly(e) {
  guardOwner_(e);
  return Jobs.nightly_(e);
}

/** 動作の点検で作って消すトリガーの入口（何もしない） */
function jobsSelfTestNoop() {
  return null;
}

/** スプレッドシートのメニュー「毎晩の自動処理を始める」。押した人として動くので、アプリの持ち主のアカウントかを確かめる */
function menuJobsInstall() {
  var ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { ui = null; }
  try {
    var r = Jobs.install({}, null, { menu: true });
    if (ui) ui.alert('毎晩の自動処理', '毎晩の自動処理を始めました（毎晩 2時10分ごろ）。', ui.ButtonSet.OK);
    return r;
  } catch (err) {
    if (ui) ui.alert('毎晩の自動処理', U.str(err && err.message || err), ui.ButtonSet.OK);
    return { ok: false, code: err && err.code, message: U.str(err && err.message || err) };
  }
}

var Jobs = {
  HANDLER: 'jobsNightly',
  AT_HOUR: 2,
  AT_MINUTE: 10,
  /** 1回の実行で進める時間（Apps Script の上限 6 分より短く） */
  RUN_MS: 4.5 * 60 * 1000,
  /** これより長く動いていなければ「止まっています」 */
  STALE_MS: 26 * 3600 * 1000,
  /** 止まっているときに、管理者のホームを開いたあとで片づける時間 */
  SWEEP_MS: 20000,
  OWNER_TEXT: 'アプリの持ち主のアカウントで開いて『毎晩の自動処理を始める』を押してください',

  /** 動かしているアカウント（トリガーの持ち主になる人） */
  me: function () {
    try { return U.str(Session.getEffectiveUser().getEmail()).trim().toLowerCase(); } catch (e) { return ''; }
  },

  /** JOB_STATUS（なければ {}） */
  state: function () {
    var s = U.parseJson(Props.get('JOB_STATUS'), null);
    return s && typeof s === 'object' ? s : {};
  },

  /** JOB_STATUS に足して書く（大きくなりすぎないように、エラーは5件まで） */
  save: function (patch) {
    var s = Jobs.state();
    Object.keys(patch || {}).forEach(function (k) { s[k] = patch[k]; });
    if (Array.isArray(s.errors)) s.errors = s.errors.slice(0, 5).map(function (x) { return U.truncate(x, 200); });
    var text = JSON.stringify(s);
    if (text.length > 8500) { delete s.steps; text = JSON.stringify(s); }
    Props.set('JOB_STATUS', text);
    return s;
  },

  /** この実行のアカウントが持つ、毎晩の自動処理のトリガー */
  triggers: function () {
    try { return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === Jobs.HANDLER; }); }
    catch (e) { return []; }
  },

  /**
   * 最後に動いてから 26 時間より長いか（一度も動いていないときも）。
   * 始めたばかりで、まだ一度も動いていないときは、始めた時から数える（「止まっています」と出さない。WS-B 3回目）
   */
  stale: function (s) {
    s = s || Jobs.state();
    var ms = Number(s.lastRunMs) || Shares.msOf(s.lastRun);
    if (!(ms > 0) && s.installed && s.installedAt) ms = Shares.msOf(s.installedAt);
    return !(ms > 0) || Date.now() - ms > Jobs.STALE_MS;
  },

  /** 毎晩の自動処理を始める（jobs.install。管理者。メニューからは opts.menu）。2回押してもトリガーは1つ */
  install: function (p, ctx, opts) {
    opts = opts || {};
    if (!opts.menu) Auth.assert(!!(ctx && ctx.can.settings), '毎晩の自動処理を始められるのは管理者です。');
    var me = Jobs.me();
    var owner = U.str(Props.get('OWNER_EMAIL')).trim().toLowerCase();
    if (opts.menu) {
      // メニューは押した人として動く（開いている人＝動かしている人）。ちがうときは、Webアプリの画面から呼ばれたもの（持ち主として動く）なので断る
      var active = '';
      try { active = U.str(Session.getActiveUser().getEmail()).trim().toLowerCase(); } catch (e) { active = ''; }
      if ((active && active !== me) || (owner && me !== owner)) throw new AppError(Jobs.OWNER_TEXT, 'FORBIDDEN');
    }
    if (!owner && me) Props.set('OWNER_EMAIL', me);
    Jobs.triggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger(Jobs.HANDLER).timeBased().everyDays(1).atHour(Jobs.AT_HOUR).nearMinute(Jobs.AT_MINUTE).inTimezone(U.tz()).create();
    Jobs.save({ installed: true, owner: me, installedAt: U.now(), installedBy: ctx ? ctx.email : me });
    Logs.op(ctx || Shares.sysCtx(), '毎晩の自動処理を始める', '自動処理', '毎晩 ' + Jobs.AT_HOUR + '時' + Jobs.AT_MINUTE + '分ごろ・持ち主 ' + me);
    return Jobs.status({}, ctx, true);
  },

  /** 毎晩の自動処理を止める（jobs.uninstall。管理者） */
  uninstall: function (p, ctx) {
    Auth.assert(!!(ctx && ctx.can.settings), '毎晩の自動処理を止められるのは管理者です。');
    var list = Jobs.triggers();
    list.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    var s = Jobs.state();
    var other = !list.length && s.installed && s.owner && s.owner !== Jobs.me();
    if (!other) Jobs.save({ installed: false, uninstalledAt: U.now(), uninstalledBy: ctx.email });
    Logs.op(ctx, '毎晩の自動処理を止める', '自動処理', other ? 'ほかのアカウント（' + s.owner + '）のトリガーなので止められませんでした' : '止めました');
    var out = Jobs.status({}, ctx, true);
    if (other) out.note = 'このトリガーは ' + s.owner + ' のものです。そのアカウントで開いて止めてください。';
    return out;
  },

  /**
   * v6 の更新を元に戻すとき（Setup.unmigrateSteps）：この人のアカウントの毎晩の自動処理のトリガーを消す → 消した数。
   * ほかのアカウントのトリガー（消せない）は、操作記録に「そのアカウントで止めてください」と残す（見直し1・G4）
   */
  stopForRollback: function () {
    var list = Jobs.triggers();
    list.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    var s = Jobs.state();
    var other = !list.length && s.installed && s.owner && s.owner !== Jobs.me();
    if (list.length) Jobs.save({ installed: false, uninstalledAt: U.now(), uninstalledBy: Jobs.me() });
    if (list.length || other) {
      Logs.op(Shares.sysCtx(), '毎晩の自動処理を止める', '自動処理', 'v6の更新を元に戻すため' +
        (other ? '：ほかのアカウント（' + s.owner + '）のトリガーなので止められませんでした。そのアカウントでスクリプトのトリガーを消してください' : '：止めました'));
    }
    return list.length;
  },

  /**
   * 毎晩の自動処理の状態（jobs.status。管理者）→ { installed, owner, lastRun, ok, lastErrors, stale, text, steps, lastSweep, swept? }
   * p.sweep が true で止まっているときは、20秒だけ片づける（管理者のホームを開いたあと、画面が別に呼ぶ。更新中はしない）
   */
  status: function (p, ctx, internal) {
    if (!internal) Auth.assert(!!(ctx && ctx.can.settings), '毎晩の自動処理の状態を見られるのは管理者です。');
    p = p || {};
    var s = Jobs.state();
    var trig = Jobs.triggers();
    var ownerOther = !trig.length && !!s.installed && !!s.owner && s.owner !== Jobs.me();
    var out = {
      installed: trig.length > 0 || ownerOther, ownerOther: ownerOther, owner: U.str(s.owner || (trig.length ? Jobs.me() : '')),
      lastRun: U.str(s.lastRun), ok: !!s.lastRun && s.ok !== false, lastErrors: Array.isArray(s.errors) ? s.errors : [],
      steps: s.steps || {}, revoked: Number(s.revoked) || 0, failed: Number(s.failed) || 0, stale: Jobs.stale(s),
      lastSweep: s.lastSweep || null, at: Jobs.AT_HOUR + '時' + Jobs.AT_MINUTE + '分ごろ'
    };
    if (p.sweep === true && out.stale && !Setup.maintenance()) out.swept = Jobs.catchUp(ctx);
    var when = out.lastRun ? out.lastRun.slice(5, 10).replace('-', '/') + ' ' + out.lastRun.slice(11, 16) : '';
    var who = out.owner ? '・持ち主 ' + out.owner : '';
    if (!out.installed) out.text = '毎晩の自動処理：まだ始めていません';
    else if (out.stale) out.text = '毎晩の自動処理が止まっています' + (when ? '（最後 ' + when + who + '）' : '（まだ一度も動いていません' + who + '）');
    else if (!when) out.text = '毎晩の自動処理：始めました（' + out.at + 'に、はじめて動きます' + who + '）';
    else out.text = '毎晩の自動処理：動いています（最後 ' + when + who + '）';
    return out;
  },

  /**
   * 止まっているときの片づけ（管理者のホームを開いたあと。20秒まで・10分に1回まで）：契約の終わりの日の停止と、期限の切れた共有
   * → { at, stopped, expired, revoked, remaining } / { skipped: true }
   */
  catchUp: function (ctx) {
    var cache = null;
    try { cache = CacheService.getScriptCache(); if (cache.get('jobs-catchup')) return { skipped: true }; cache.put('jobs-catchup', '1', 600); } catch (e) { cache = null; }
    var started = Date.now();
    var a = Jobs.stopLeavers(Jobs.SWEEP_MS / 2);
    var b = Shares.sweep(Math.max(0, Jobs.SWEEP_MS - (Date.now() - started)));
    var res = { at: U.now(), by: ctx ? ctx.email : '', stopped: a.stopped, expired: b.expired, revoked: b.revoked + a.revoked, remaining: b.remaining + a.remaining };
    Jobs.save({ lastSweep: res });
    Logs.op(ctx || Shares.sysCtx(), '毎晩の自動処理が止まっているので片づけた', '自動処理',
      '利用を止めた ' + res.stopped + '人・期限で外した共有 ' + res.expired + '件・外した共有 ' + res.revoked + '件・のこり ' + res.remaining + '件');
    return res;
  },

  /**
   * 契約の終わりの日（leftAt）を過ぎた、利用中の人の利用を止めて共有を外す（master.transition の stop と同じ）。
   * 契約の終わりの日は、その日まで使える（Auth.leftOver）ので、次の日の朝に止める
   * → { stopped, revoked, remaining }
   */
  stopLeavers: function (budgetMs) {
    var started = Date.now();
    var today = U.today();
    var out = { stopped: 0, revoked: 0, remaining: 0 };
    var list = Db.all('users').filter(function (u) {
      return !u.deleted && Auth.statusKey(u.status) === 'active' && Auth.leftOver(u, today);
    });
    var ctx = Shares.sysCtx();
    list.forEach(function (u) {
      if (Date.now() - started >= budgetMs) { out.remaining++; return; }
      try {
        var r = Master.transition({ email: u.email, kind: 'stop', note: '契約の終わりの日（' + u.leftAt + '）', auto: true }, ctx);
        out.stopped++;
        out.revoked += Number(r.revoked) || 0;
        out.remaining += Number(r.remaining) || 0;
      } catch (e) { console.error('契約の終わりの日で止められませんでした: ' + u.email + ' ' + (e && e.message || e)); }
    });
    return out;
  },

  /**
   * フォルダの中の、days 日より前に作ったファイルを消す（一時ファイル・利用記録の書き出し）。台帳の行は gone / expired に
   * → { removed, remaining }
   */
  trashOld: function (folderName, days, kind, budgetMs) {
    var started = Date.now();
    var folder = Folders.get([folderName]);
    var limit = new Date(Date.now() - days * 86400000).toISOString();
    var ids = [], token = '', guard = 0;
    do {
      var q = { q: "'" + folder.getId() + "' in parents and trashed = false and createdTime < '" + limit + "'", fields: 'nextPageToken,files(id,name)', pageSize: 100,
        supportsAllDrives: true, includeItemsFromAllDrives: true };
      if (token) q.pageToken = token;
      var res = Drive.Files.list(q);
      (res.files || []).forEach(function (f) { ids.push(f.id); });
      token = res.nextPageToken || '';
    } while (token && ++guard < 20);
    var out = { removed: 0, remaining: 0 };
    var done = {};
    ids.forEach(function (id) {
      if (Date.now() - started >= budgetMs) { out.remaining++; return; }
      if (Shares.removeFile(id)) { out.removed++; done[id] = true; }
    });
    var rows = Db.all('shares').filter(function (r) { return done[r.fileId] && Shares.HELD.indexOf(r.state) >= 0; });
    var reason = kind === 'audit' ? '期限を過ぎた利用記録の書き出しを消した' : '一時ファイルを片づけた';
    Shares.writeLedger(rows.map(function (r) {
      return { id: r.id, patch: { state: kind === 'audit' ? 'expired' : 'gone', revokedAt: U.now(), revokedBy: Shares.sysCtx().email, revokeReason: reason } };
    }));
    return out;
  },

  /** 毎晩の自動処理の本体（トリガーの jobsNightly から）→ { ok, steps, errors } */
  nightly_: function (e) {
    var started = Date.now();
    Db.reset(); Settings.reset(); Auth.reset();
    var ctx = Shares.sysCtx();
    if (Setup.maintenance()) {
      Jobs.save({ lastSkip: U.now(), skipReason: '更新中のため動かしませんでした' });
      return { skipped: true };
    }
    var until = started + Jobs.RUN_MS;
    var left = function (cap) { return Math.max(0, Math.min(cap, until - Date.now())); };
    var steps = [
      { key: 'leavers', label: '契約の終わりの日で利用を止める', run: function () { return Jobs.stopLeavers(left(60000)); } },
      // 期間の終わった「不在のあいだ確認を任せる」に終わった印をつける（WS-A。ホームの件数を出すときの1日1回の片づけと同じ）
      { key: 'away', label: '期間の終わった確認の任せを終える', run: function () { return { ended: Approval.expireAway(ctx) }; } },
      { key: 'expire', label: '期限の切れた共有を外す', run: function () { return Shares.sweep(left(90000)); } },
      { key: 'rotate', label: '共有の見直し（順番に）', run: function () { return Shares.rotate(left(30000)); } },
      { key: 'temp', label: '一時ファイルの片づけ', run: function () { return Jobs.trashOld(Exporter.TEMP_FOLDER, Shares.TEMP_DAYS, 'temp', left(30000)); } },
      { key: 'audit', label: '利用記録の書き出しの片づけ', run: function () { return Jobs.trashOld(Shares.AUDIT_FOLDER, Shares.daysFor('audit'), 'audit', left(30000)); } },
      // 引き継ぎメモ（子どもの様子が書いてある）は、フォルダを歩く点検より先に（時間が足りないときに残らないように）
      { key: 'memos', label: '古い引き継ぎメモを消す', run: function () { return RecordRead.sweepMemos(U.today(), left(30000)); } },
      { key: 'links', label: 'リンクの共有を止める・フォルダの共有の報告', run: function () { return Shares.inspect(left(60000)); } }
    ];
    var out = {}, errors = [];
    steps.forEach(function (s) {
      if (Date.now() >= until) { out[s.key] = { label: s.label, skipped: true }; return; }
      try { out[s.key] = { label: s.label, result: s.run() }; }
      catch (err) {
        var msg = U.truncate(U.str(err && err.message || err), 200);
        console.error('毎晩の自動処理（' + s.label + '）: ' + (err && err.stack || err));
        out[s.key] = { label: s.label, error: msg };
        errors.push(s.label + '：' + msg);
      }
    });
    var n = function (k, f) { var r = out[k] && out[k].result; return r ? Number(r[f]) || 0 : 0; };
    var revoked = n('leavers', 'revoked') + n('expire', 'expired') + n('expire', 'revoked') + n('rotate', 'revoked');
    var failed = n('expire', 'failed') + n('rotate', 'failed');
    Jobs.save({ lastRun: U.now(), lastRunMs: Date.now(), ok: !errors.length, steps: out, errors: errors, revoked: revoked, failed: failed, owner: Jobs.me() });
    Logs.op(ctx, '毎晩の自動処理', '自動処理',
      (errors.length ? 'エラー ' + errors.length + '件・' : '') + '利用を止めた ' + n('leavers', 'stopped') + '人・外した共有 ' + revoked + '件・外せなかった ' + failed + '件・' +
      '終えた確認の任せ ' + n('away', 'ended') + '件・一時ファイル ' + n('temp', 'removed') + '件・書き出し ' + n('audit', 'removed') + '件・リンクを止めた ' + n('links', 'reset') + '件・メモ ' + n('memos', 'deleted') + '件');
    return { ok: !errors.length, steps: out, errors: errors };
  },

  /** 管理者のホームのお知らせ（止まっているとき）→ { key, text, route, sticky, sweep } / null */
  banner: function () {
    var s = Jobs.state();
    if (!Jobs.stale(s)) return null;
    var installed = !!s.installed || Jobs.triggers().length > 0;
    return {
      key: 'jobsStale', at: U.str(s.lastRun), route: '/settings', sticky: true, sweep: true,
      text: installed ? '毎晩の自動処理が止まっています。設定の「ドライブの共有」で確かめてください（期限の切れた共有は、いま片づけます）。'
        : '毎晩の自動処理がまだ始まっていません。設定の「ドライブの共有」で『毎晩の自動処理を始める』を押してください。'
    };
  },

  /** 動作の点検（SelfTest.run から）：トリガーを作って、あることを確かめて、消す */
  selfCheck: function () {
    var label = 'トリガー（毎晩の自動処理・更新の続き）';
    try {
      var t = ScriptApp.newTrigger('jobsSelfTestNoop').timeBased().after(24 * 3600 * 1000).create();
      var id = t.getUniqueId();
      var has = function () { return ScriptApp.getProjectTriggers().some(function (x) { return x.getUniqueId() === id; }); };
      var made = has();
      ScriptApp.deleteTrigger(t);
      var gone = !has();
      return [{ key: 'trigger', label: label, ok: made && gone, detail: made && gone ? 'トリガーを作って消せました' : 'トリガーを' + (made ? '消せませんでした' : '作れませんでした') }];
    } catch (e) {
      return [{ key: 'trigger', label: label, ok: false, detail: 'トリガーを作れませんでした（' + U.truncate(U.str(e && e.message || e), 100) + '）。authorize を実行して、トリガーの権限を許可してください' }];
    }
  }
};

var GS_V_Jobs = '6.0.0';
