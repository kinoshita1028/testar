/**
 * ドライブの共有・毎晩の自動処理・職員の手続き・試行のようす・職員からの声のテスト — 担当：WS-B（spec 6.4.8・V4〜V6・V8）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります（テストごとに t.fresh() で戻す）。
 * ドライブのモック（dev/gas-mock-drive.js）：Drive.Permissions.create / list / get / remove / update（同じ人の共有のIDはどのファイルでも同じ）、
 * g.state.driveRefuseExpiry（期限つき共有を断る）、g.state.driveLog（ロックの中で呼んだか inLock）、g.state.driveCallMs（1回にかかる時間）、
 * File / Folder の removeViewer・removeEditor・getViewers・getEditors・setSharing・setShareableByEditors・setDescription、
 * Drive.Files.list（q と fields）、ゴミ箱（setTrashed）と完全に消す（Drive.Files.remove）のちがい。t.peekShares(urlかID) で見られる人の一覧
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, R, f1, f2, momo, risu, usagi, peekShares, throwsCode, fileIdOf } = t;
  const C = () => g.context;
  const DAY = 86400000;
  /** 台帳（ドライブの共有）の行 */
  const ledger = () => { C().Db.reset(); return C().Db.all('shares'); };
  const rowsOf = (email, fid) => ledger().filter(r => r.email === email && (!fid || r.fileId === fid));
  /** 台帳の日時（日本時間）→ ミリ秒 */
  const msOf = (s) => Date.parse(String(s) + '+09:00');
  const quiet = (fn) => {
    const a = console.log, b = console.error, w = console.warn;
    console.log = console.error = console.warn = () => {};
    try { return fn(); } finally { console.log = a; console.error = b; console.warn = w; }
  };
  /** 毎晩の自動処理を始める（管理者・Webアプリ）。nightly() はトリガーから1回動かす */
  const installJobs = () => { g.as(USERS.admin); return g.api('jobs.install', {}); };
  const nightly = () => {
    const keep = g.state.user;
    const res = quiet(() => g.runTriggers({ all: true, handler: 'jobsNightly' }));
    g.as(keep);
    assert(res.length === 1 && res[0].ok, '毎晩の自動処理が動かない: ' + JSON.stringify(res));
  };
  const days = (n) => { g.state.now = g.now() + n * DAY; };
  const opsText = () => {
    C().Db.reset();
    return JSON.stringify(C().Db.parts('opLog').reduce((a, p) => a.concat(C().Db.all('opLog', C().Db.partName('opLog', p))), []));
  };
  /** 保育者が R1 のPDFを保管する → { url, fid } */
  const r1Pdf = () => {
    g.as(USERS.staff);
    const dr = g.api('export.record', { id: R.R1, format: 'drive' });
    return { url: dr.url, fid: fileIdOf(dr.url) };
  };

  test('今の共有（Shares.grant）：保存したPDFを開いた人に閲覧で共有され、共有のIDは人ごとに同じ', () => {
    t.fresh();
    g.as(USERS.staff);
    const dr = g.api('export.record', { id: R.R1, format: 'drive' });
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const list = peekShares(dr.url);
    const leader = list.find(x => x.email === USERS.leader);
    assert(leader && leader.role === 'reader' && leader.direct, JSON.stringify(list));
    assert(list.some(x => x.role === 'owner' && x.email === USERS.admin), '持ち主が一覧にない');
    const D = g.context.Drive;
    const fid = t.fileIdOf(dr.url);
    const got = D.Permissions.get(fid, leader.id, { fields: 'id,emailAddress,role' });
    assert.deepStrictEqual(got, { id: leader.id, emailAddress: USERS.leader, role: 'reader' });
    assert.strictEqual(g.drive.permId(USERS.leader), leader.id);
  });

  test('ドライブのモック：期限つき共有・断るドライブ・外す・持ち主は外せない', () => {
    t.fresh();
    const D = g.context.Drive, DA = g.context.DriveApp;
    const f = DA.createFile('共有のテスト.txt', 'x', 'text/plain');
    const in7 = new Date(g.now() + 7 * 86400000).toISOString();
    const p = D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff, expirationTime: in7 }, f.getId(), { sendNotificationEmail: false, fields: 'id,expirationTime' });
    assert.strictEqual(p.expirationTime, in7);
    g.state.driveRefuseExpiry = true;
    assert.throws(() => D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.leader, expirationTime: in7 }, f.getId()), /Expiration dates cannot be set/);
    g.state.driveRefuseExpiry = false;
    g.state.now = g.now() + 8 * 86400000;
    assert(!peekShares(f.getId()).some(x => x.email === USERS.staff), '期限が来ても外れていない');
    g.state.now = null;
    D.Permissions.create({ role: 'writer', type: 'user', emailAddress: USERS.leader }, f.getId(), { sendNotificationEmail: false });
    const all = D.Permissions.list(f.getId(), { fields: 'permissions(id,emailAddress,role)' }).permissions;
    assert.deepStrictEqual(all.map(x => x.role).sort(), ['owner', 'writer']);
    assert.throws(() => D.Permissions.remove(f.getId(), all.find(x => x.role === 'owner').id), /owner of a file cannot be removed/);
    D.Permissions.remove(f.getId(), g.drive.permId(USERS.leader));
    assert.deepStrictEqual(peekShares(f.getId()).map(x => x.role), ['owner']);
  });

  test('台帳：保管したPDFを開くと、共有のIDと7日後の期限が台帳に残る（ドライブの期限つき共有も・お知らせのメールなし）', () => {
    t.fresh();
    const { url, fid } = r1Pdf();
    const mails = g.state.mails.length;
    g.as(USERS.leader);
    const t0 = g.now();
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const row = rowsOf(USERS.leader, fid)[0];
    assert(row, '台帳に行がない');
    assert.strictEqual(row.state, 'active');
    assert.strictEqual(row.kind, 'open');
    assert.strictEqual(row.role, 'reader');
    assert.strictEqual(row.recordId, R.R1);
    assert.strictEqual(row.facilityId, f1);
    assert.strictEqual(row.permissionId, g.drive.permId(USERS.leader));
    assert.strictEqual(row.driveExpiry, true);
    assert(Math.abs(msOf(row.expiresAt) - (t0 + 7 * DAY)) < 60000, '期限が7日後でない: ' + row.expiresAt);
    const sh = peekShares(url).find(x => x.email === USERS.leader);
    assert(sh.expirationTime && Math.abs(Date.parse(sh.expirationTime) - (t0 + 7 * DAY)) < 60000, 'ドライブの期限: ' + sh.expirationTime);
    assert.strictEqual(g.drive.peek(fid).shares.find(s => s.email === USERS.leader).notified, false, 'お知らせのメールを送った');
    assert.strictEqual(g.state.mails.length, mails);
    // 保管した本人（保育者）の行は archive
    assert.strictEqual(rowsOf(USERS.staff, fid)[0].kind, 'archive');
    // もう一度開くと、同じ行の期限がのびる（行は増えない）
    days(2);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const again = rowsOf(USERS.leader, fid);
    assert.strictEqual(again.length, 1);
    assert(msOf(again[0].expiresAt) > msOf(row.expiresAt) + DAY, '期限がのびていない');
    g.state.now = null;
  });

  test('期限つき共有を断るドライブ：期限なしで共有し（driveExpiry:false）、台帳の期限（7日）で毎晩の自動処理が8日目に外す。開き直すと共有しなおす', () => {
    t.fresh();
    const { url, fid } = r1Pdf();
    installJobs();
    g.state.driveRefuseExpiry = true;
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const row = rowsOf(USERS.leader, fid)[0];
    assert.strictEqual(row.driveExpiry, false);
    assert(row.expiresAt, '期限が台帳にない');
    const sh = peekShares(url).find(x => x.email === USERS.leader);
    assert(sh && !sh.expirationTime, 'ドライブに期限が付いている');
    days(6);
    nightly();
    assert(peekShares(url).some(x => x.email === USERS.leader), '期限の前に外した');
    days(2);
    nightly();
    assert(!peekShares(url).some(x => x.email === USERS.leader), '8日目に外れていない');
    const after = rowsOf(USERS.leader, fid)[0];
    assert.strictEqual(after.state, 'expired');
    assert.strictEqual(after.revokeReason, '期限');
    // 期限のあとに開き直すと、見られる人には、そのとき共有しなおす（新しい行）
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    assert(peekShares(url).some(x => x.email === USERS.leader), '開き直しても共有されない');
    assert.strictEqual(JSON.stringify(rowsOf(USERS.leader, fid).map(r => r.state).sort()), '["active","expired"]');
    g.state.now = null;
  });

  test('編集用のドキュメント：再共有できない・本文には何も足さない・説明と「編集用_」・期限は30日', () => {
    t.fresh();
    g.as(USERS.staff);
    const t0 = g.now();
    const d = g.api('records.doc', { id: R.R1 });
    const fid = fileIdOf(d.url);
    const f = g.drive.peek(fid);
    assert.strictEqual(f.shareableByEditors, false, '編集する人がほかの人に共有できる');
    assert(/^編集用_/.test(f.name), f.name);
    const rec = g.api('records.get', { id: R.R1 });
    assert.strictEqual(f.description, 'ほいくAIの記録（版' + rec.version + '・確認済み）をもとにした編集用のコピーです。正式な記録はアプリの中にあります。');
    const body = g.drive.docText(f.doc);
    assert(body.indexOf('編集用のコピー') < 0 && body.indexOf('正式な記録') < 0, '本文に文を足した');
    const row = rowsOf(USERS.staff, fid)[0];
    assert.strictEqual(row.kind, 'doc');
    assert.strictEqual(row.role, 'writer');
    assert(Math.abs(msOf(row.expiresAt) - (t0 + 30 * DAY)) < 60000, row.expiresAt);
    // 確認前の記録は「確認前」
    g.as(USERS.leader);
    const d2 = g.api('records.doc', { id: R.R2 });
    assert(/・確認前）/.test(g.drive.peek(fileIdOf(d2.url)).description));
    // 作った本人が「前に作ったドキュメントを開く」を使っても、編集の権限は閲覧に下がらない（台帳も writer のまま）
    g.as(USERS.staff);
    g.api('export.open', { id: R.R1, kind: 'doc' });
    assert.deepStrictEqual(peekShares(d.url).filter(x => x.email === USERS.staff).map(x => x.role), ['writer']);
    assert.strictEqual(rowsOf(USERS.staff, fid)[0].role, 'writer');
  });

  test('共有はかならず1人ずつ：リンク・組織全体（anyone・domain）は断る。持ち主には共有しない', () => {
    t.fresh();
    const f = C().DriveApp.createFile('共有のテスト.txt', 'x', 'text/plain');
    throwsCode(() => C().Shares.grant(f.getId(), 'anyone', 'reader', { type: 'anyone' }), 'SHARE_TYPE');
    throwsCode(() => C().Shares.grant(f.getId(), USERS.staff, 'reader', { type: 'domain' }), 'SHARE_TYPE');
    throwsCode(() => C().Shares.grant(f.getId(), 'だれか', 'reader', {}), 'SHARE_TYPE');
    assert.strictEqual(C().Shares.grant(f.getId(), USERS.admin, 'reader', {}), null);
    // 登録のない人・利用を止めた人には共有しない（自動保管で「作った人」に共有するときも）
    assert.strictEqual(C().Shares.grant(f.getId(), 'stranger@example-hoiku.jp', 'reader', {}), null);
    C().Db.update('users', USERS.staff, { status: '停止' });
    assert.strictEqual(C().Shares.grant(f.getId(), USERS.staff, 'reader', {}), null);
    assert.deepStrictEqual(peekShares(f.getId()).map(x => x.role), ['owner']);
    assert.strictEqual(ledger().length, 0);
  });

  test('台帳に書けないとき（ほかの人が保存中）：いま付けたドライブの共有を外してから断る（台帳にない共有を残さない）', () => {
    t.fresh();
    const f = C().DriveApp.createFile('共有のテスト.txt', 'x', 'text/plain');
    g.state.lockBusy = 1;
    throwsCode(() => C().Shares.grant(f.getId(), USERS.leader, 'reader', { kind: 'open' }), 'BUSY');
    assert.strictEqual(g.state.lockBusy, 0, 'ロックを取りに行っていない');
    assert.deepStrictEqual(peekShares(f.getId()).map(x => x.role), ['owner'], '台帳にない共有が残った');
    assert.strictEqual(ledger().length, 0);
    // 開き直し（前から台帳にある共有）で書けないときは、前の共有と台帳をそのままにする
    const row = C().Shares.grant(f.getId(), USERS.leader, 'reader', { kind: 'open' });
    g.state.lockBusy = 1;
    throwsCode(() => C().Shares.grant(f.getId(), USERS.leader, 'reader', { kind: 'open' }), 'BUSY');
    assert(peekShares(f.getId()).some(x => x.email === USERS.leader), '台帳にある共有まで外した');
    assert.strictEqual(JSON.stringify(ledger().map(r => [r.id, r.state, r.expiresAt])), JSON.stringify([[row.id, 'active', row.expiresAt]]));
  });

  test('設定「コピーできないようにする」（shareNoCopy）：保管したPDFを閲覧で開く人には、コピー・ダウンロードの制限を付ける', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { shareNoCopy: 'TRUE' } });
    const { fid } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    assert.strictEqual(g.drive.peek(fid).copyRequiresWriterPermission, true);
    // 編集用のドキュメントには付けない
    g.as(USERS.staff);
    const d = g.api('records.doc', { id: R.R1 });
    assert(!g.drive.peek(fileIdOf(d.url)).copyRequiresWriterPermission);
  });

  test('利用を止める（master.transition stop）：200件の共有でも20秒（モックの時計）で返り remaining>0、ロックの中でドライブを呼ばない。shares.step で終わる', () => {
    t.fresh();
    g.as(USERS.admin);
    const files = [];
    for (let i = 0; i < 200; i++) {
      const f = C().DriveApp.createFile('一時_' + i + '.pdf', 'x', 'application/pdf');
      C().Shares.grant(f.getId(), USERS.staff, 'reader', { kind: 'temp', reason: 'テスト' });
      files.push(f.getId());
    }
    assert.strictEqual(rowsOf(USERS.staff).filter(r => r.state === 'active').length, 200);
    // 確かめ（dryRun）：何も変えずに、外す数と文を返す
    const dry = g.api('master.transition', { email: USERS.staff, kind: 'stop', dryRun: true });
    assert.strictEqual(dry.shares, 200);
    assert.strictEqual(dry.preview[0], '利用を止めると、この人に共有していたドライブのファイル（200件）も見られなくなります。');
    assert.strictEqual(g.api('master.load', {}).users.find(u => u.email === USERS.staff).status, 'active');
    assert.strictEqual(rowsOf(USERS.staff).filter(r => r.state === 'active').length, 200);
    // 本番：1回のドライブの呼び出しに 250 ミリ秒かかるとき
    g.state.driveCallMs = 250;
    const logFrom = g.state.driveLog.length;
    const lockFrom = g.state.lockLog.length;
    const t0 = g.now();
    const res = g.api('master.transition', { email: USERS.staff, kind: 'stop', note: '休職' });
    const spent = g.now() - t0;
    assert(spent <= 20000 + 1000, '20秒で返らない: ' + spent);
    assert(res.revoked > 0 && res.remaining > 0 && res.revoked + res.remaining === 200, JSON.stringify(res));
    assert(/^利用を止めました。共有していたファイル \d+件の共有を外しました。のこり \d+件は、このあと外します。$/.test(res.toast), res.toast);
    const calls = g.state.driveLog.slice(logFrom);
    assert(calls.length > 0 && calls.every(x => !x.inLock), 'ロックの中でドライブを呼んだ: ' + JSON.stringify(calls.filter(x => x.inLock).slice(0, 3)));
    const locks = g.state.lockLog.slice(lockFrom).filter(l => !l.busy);
    assert(locks.length > 0 && locks.every(l => l.heldMs <= 3000), 'ロックを3秒より長く持った: ' + JSON.stringify(locks.map(l => l.heldMs)));
    // 止めた人は、どの操作も STOPPED
    g.as(USERS.staff);
    throwsCode(() => g.api('records.list', {}), 'STOPPED');
    // のこりは shares.step（画面が「ドライブの共有を外しています（12件中 8件）」を出しながら呼ぶ）
    g.as(USERS.admin);
    let left = res.remaining, n = 0;
    while (left > 0 && n++ < 10) {
      const st = g.api('shares.step', { email: USERS.staff });
      assert(st.total === left && st.done > 0, JSON.stringify(st));
      left = st.remaining;
    }
    assert.strictEqual(left, 0);
    g.state.driveCallMs = 0;
    assert(files.every(id => !peekShares(id).some(x => x.email === USERS.staff)), '外れていない共有がある');
    assert(rowsOf(USERS.staff).every(r => r.state === 'revoked'), '台帳に外していない行がある');
    assert.strictEqual(rowsOf(USERS.staff)[0].revokeReason, '利用の停止');
    const ops = opsText();
    assert(ops.indexOf('職員の手続き：利用の停止（休職）') >= 0, '手続きが操作記録にない');
    assert(ops.indexOf('ドライブの共有を外した（利用の停止）') >= 0, '共有を外したことが操作記録にない');
  });

  test('異動（move）：前の園の記録のファイルの共有だけを外す。前の園・前のクラス・異動した日を残す', () => {
    t.fresh();
    const { url } = r1Pdf();   // 保育者（さくら保育園）が保管した R1 のPDF（archive）
    g.as(USERS.staff);
    const tmp = g.api('export.record', { id: R.R1, format: 'pdf', delivery: 'link' });   // 一時ファイル（temp）はそのまま
    g.as(USERS.admin);
    const dry = g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: momo, dryRun: true });
    // 異動したあとは前の園の記録は見られない（Access）ので、「前のクラスとして残ります」とは書かない（統合のときの見直し）。
    // 「今までの共有を調べる」をまだ確かめていない：前の版で共有した記録のファイルはこの手続きでも外す（ドライブで探す）が、
    // 記録と結びつかないファイルの共有は残ることがある、と知らせる（統合のときの見直し：前は「外れません」だった）
    assert.deepStrictEqual(dry.preview, [
      'さくら保育園の記録は見られなくなります（記録はアプリに残ります）。',
      'ドライブで共有しているファイル 1件の共有を外します。',
      '「今までの共有を調べる」がまだです。この人に前の版で共有した記録のファイルは、この手続きで外します（上の件数に入っています）。記録と結びつかないファイルの共有は、調べるまで残ることがあります。設定の「ドライブの共有」で、今までの共有を調べて外してください。'
    ]);
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: usagi }), 'ERROR');
    const res = g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: momo });
    assert.strictEqual(res.revoked, 1);
    assert(!peekShares(url).some(x => x.email === USERS.staff), '前の園の記録のファイルの共有が残った');
    assert(peekShares(tmp.url).some(x => x.email === USERS.staff), '一時ファイルの共有まで外した');
    C().Db.reset();
    const u = C().Db.get('users', USERS.staff);
    assert.strictEqual(u.facilityId, f2);
    assert.strictEqual(u.classIds, momo);
    assert.strictEqual(u.pastFacilityIds, f1);
    assert.strictEqual(u.movedAt, C().U.today());
    assert(u.pastClasses.some(pc => pc.classId === usagi && pc.facilityId === f1 && pc.until), JSON.stringify(u.pastClasses));
    // もう前の園の記録は見られない
    g.as(USERS.staff);
    throwsCode(() => g.api('records.get', { id: R.R1 }), 'NOT_FOUND');
  });

  test('担当クラスを変えた：見られなくなった記録（主任が作った来週の週案）の共有を外し、前のクラスとして見られる記録の共有は残す', () => {
    t.fresh();
    g.as(USERS.leader);
    const ws = C().U.weekStart(C().U.addDays(C().U.today(), 7));
    const w = g.api('records.save', { docType: 'weekly', facilityId: f1, classId: usagi, content: { weekStart: ws, aim: '来週のねらい' } });
    g.as(USERS.staff);
    const wPdf = g.api('export.record', { id: w.id, format: 'drive' });
    const r1 = g.api('export.record', { id: R.R1, format: 'drive' });
    g.as(USERS.admin);
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: risu } });
    assert(!peekShares(wPdf.url).some(x => x.email === USERS.staff), '来週の週案の共有が残った');
    assert(peekShares(r1.url).some(x => x.email === USERS.staff), '前のクラスとして見られる記録の共有を外した');
    assert.strictEqual(rowsOf(USERS.staff, fileIdOf(wPdf.url))[0].revokeReason, '職員の情報の変更');
  });

  test('記録を削除：その記録のファイルの、持ち主以外の共有をすべて外す（台帳を作る前の共有も）', () => {
    t.fresh();
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-11-20' }) });
    const pdf = g.api('export.record', { id: r.id, format: 'drive' });
    const doc = g.api('records.doc', { id: r.id });
    g.as(USERS.leader);
    g.api('export.open', { id: r.id, kind: 'pdf' });
    // 台帳を作る前の共有（ドライブで直接）
    C().Drive.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.director }, fileIdOf(pdf.url), { sendNotificationEmail: false });
    g.as(USERS.staff);
    g.api('records.delete', { id: r.id });
    [pdf.url, doc.url].forEach(u => assert.deepStrictEqual(peekShares(u).map(x => x.role), ['owner'], '共有が残った: ' + JSON.stringify(peekShares(u))));
    const rows = ledger().filter(x => x.recordId === r.id);
    assert(rows.length === 4 && rows.every(x => x.state === 'revoked' && x.revokeReason === '記録の削除'), JSON.stringify(rows.map(x => [x.email, x.state, x.kind])));
    assert(rows.some(x => x.email === USERS.director && x.kind === 'legacy'), '台帳にない共有を記録していない');
  });

  test('外せないとき：ファイルがない（gone）・ドライブのエラー（error）。設定「残す共有」の人は外さない', () => {
    t.fresh();
    const { fid } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.as(USERS.director);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.as(USERS.admin);
    const leaderRow = rowsOf(USERS.leader, fid)[0];
    const P = C().Drive.Permissions;
    const orig = P.remove;
    // 一時的なエラー（Internal Error）は「外す順番待ち」に戻す（見直し1・G2：前は1回で error になり、二度と外さなかった）
    P.remove = () => { throw new Error('API call to drive.permissions.delete failed with error: Internal Error'); };
    let r;
    try { r = g.api('shares.revoke', { ids: [leaderRow.id] }); } finally { P.remove = orig; }
    assert.deepStrictEqual(r, { done: 0, remaining: 0, failed: 1 });
    let er = rowsOf(USERS.leader, fid)[0];
    assert.strictEqual(er.state, 'revoking');
    assert(/Internal Error/.test(er.error));
    // 外せないとわかっているエラーは「外せなかった」（error）
    P.remove = () => { throw new Error('API call to drive.permissions.delete failed with error: The permission is inherited (cannotDeletePermission)'); };
    try { r = g.api('shares.revoke', { ids: [leaderRow.id] }); } finally { P.remove = orig; }
    assert.deepStrictEqual(r, { done: 0, remaining: 0, failed: 1 });
    er = rowsOf(USERS.leader, fid)[0];
    assert.strictEqual(er.state, 'error');
    assert(/inherited/.test(er.error));
    assert.strictEqual(g.api('shares.list', {}).counts.errors, 1);
    // ファイルがドライブから消えている
    C().Drive.Files.remove(fid);
    const dirRow = rowsOf(USERS.director, fid)[0];
    g.api('shares.revoke', { ids: [dirRow.id] });
    assert.strictEqual(rowsOf(USERS.director, fid)[0].state, 'gone');
    // 残す共有（バックアップの管理者など）：止めても外さない
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: USERS.leader } });
    const p2 = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.as(USERS.admin);
    const res = g.api('master.transition', { email: USERS.leader, kind: 'stop' });
    assert.strictEqual(res.revoked, 0);
    assert(peekShares(p2.url).some(x => x.email === USERS.leader), '残す共有を外した');
  });

  test('今までの共有を調べる（shares.scan）：はじめは調べるだけ（何も変えない）、「この内容で共有を外す」で外す予定だけを外す', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: 'backup@example-hoiku.jp' } });
    throwsCode(() => g.api('shares.scan', { confirm: true }), 'SCAN_FIRST');
    const { fid } = r1Pdf();
    g.as(USERS.admin);
    const D = C().Drive, DA = C().DriveApp;
    const opt = { sendNotificationEmail: false };
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.leader }, fid, opt);    // 見られる人 → 残す
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff2 }, fid, opt);    // ほかの園の人 → 外す
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: 'backup@example-hoiku.jp' }, fid, opt);   // 残す共有
    const loose = C().Folders.root().createFile('メモ.txt', 'x', 'text/plain');
    D.Permissions.create({ role: 'writer', type: 'user', emailAddress: USERS.staff }, loose.getId(), opt);   // 記録と結びつかない → 外す
    const link = C().Folders.root().createFile('リンク.txt', 'x', 'text/plain');
    link.setSharing(DA.Access.ANYONE_WITH_LINK, DA.Permission.VIEW);                                  // リンクの共有 → 止める
    const docs = C().Folders.get(['書類']);
    docs.addViewer('outsider@example-hoiku.jp');                                                      // フォルダ → 報告だけ
    DA.getFileById(g.state.props.DB_ID).addEditor('sheet-editor@example-hoiku.jp');                   // データ → 報告だけ
    const snap = () => JSON.stringify([peekShares(fid), peekShares(loose.getId()), peekShares(link.getId()), peekShares(docs.getId()), peekShares(g.state.props.DB_ID)]);
    const before = snap();
    const ledgerBefore = ledger().length;
    // 調べるだけ
    const dry = g.api('shares.scan', { dryRun: true });
    assert(dry.done && dry.dryRun && !dry.cursor, JSON.stringify(dry).slice(0, 200));
    const key = (x) => x.fileName + '|' + x.email;
    const pdfName = g.drive.peek(fid).name;
    assert.deepStrictEqual(dry.toRevoke.map(key).sort(), [pdfName + '|' + USERS.staff2, 'メモ.txt|' + USERS.staff, 'リンク.txt|（リンクを知っている人）'].sort());
    assert.deepStrictEqual(dry.toKeep.map(key).sort(), [pdfName + '|' + USERS.leader, pdfName + '|backup@example-hoiku.jp'].sort());
    assert.deepStrictEqual(dry.reported.map(key).sort(), ['データのスプレッドシート|sheet-editor@example-hoiku.jp', '書類|outsider@example-hoiku.jp'].sort());
    assert.strictEqual(snap(), before, '調べるだけなのに共有が変わった');
    assert.strictEqual(ledger().length, ledgerBefore, '調べるだけなのに台帳が変わった');
    assert.strictEqual(g.api('shares.list', {}).scan.toRevoke, 3);
    // この内容で外す（外す予定のものだけ）
    const go = g.api('shares.scan', { confirm: true });
    assert.strictEqual(go.result.revoked + go.result.reset, 3, JSON.stringify(go.result));
    assert.deepStrictEqual(go.toRevoke.map(key).sort(), dry.toRevoke.map(key).sort());
    assert(!peekShares(fid).some(x => x.email === USERS.staff2), 'ほかの園の人の共有が残った');
    assert(!peekShares(loose.getId()).some(x => x.email === USERS.staff), '結びつかない共有が残った');
    assert.strictEqual(g.drive.peek(link.getId()).sharing.access, 'PRIVATE', 'リンクの共有が残った');
    assert(peekShares(fid).some(x => x.email === USERS.leader) && peekShares(fid).some(x => x.email === 'backup@example-hoiku.jp'), '残す共有を外した');
    assert(peekShares(docs.getId()).some(x => x.email === 'outsider@example-hoiku.jp'), 'フォルダの共有を外した（報告だけのはず）');
    assert(peekShares(g.state.props.DB_ID).some(x => x.email === 'sheet-editor@example-hoiku.jp'), 'データの共有を外した（報告だけのはず）');
    const lr = rowsOf(USERS.leader, fid)[0];
    assert(lr.state === 'active' && lr.kind === 'legacy' && lr.recordId === R.R1 && lr.expiresAt, JSON.stringify(lr));
    assert.strictEqual(rowsOf('backup@example-hoiku.jp', fid)[0].state, 'kept');
    assert.strictEqual(rowsOf('outsider@example-hoiku.jp')[0].state, 'reported');
    assert.strictEqual(rowsOf(USERS.staff2, fid)[0].state, 'revoked');
    // 2回目は何も増えない
    const n = ledger().length;
    g.api('shares.scan', { dryRun: true });
    g.api('shares.scan', { confirm: true });
    assert.strictEqual(ledger().length, n, '2回目で台帳が増えた');
    assert(g.api('settings.get', {}).checklist.find(c => c.key === 'shareScan').done, '進み具合が「調べた」にならない');
    // 調べて外したあとの職員の手続きの確かめには「今までの共有を調べる」がまだ、の知らせは出ない
    const dryStop = g.api('master.transition', { email: USERS.staff, kind: 'stop', dryRun: true });
    assert(!dryStop.preview.some(x => /今までの共有を調べる」がまだ/.test(x)), JSON.stringify(dryStop.preview));
    // 保育者は使えない
    g.as(USERS.staff);
    throwsCode(() => g.api('shares.scan', { dryRun: true }), 'FORBIDDEN');
  });

  test('毎晩の点検：フォルダの人への共有は報告だけ（reported）、リンクの共有のフォルダは止める、残す共有は kept', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: 'backup@example-hoiku.jp' } });
    installJobs();
    const sub = C().Folders.get(['書類', 'さくら保育園']);
    sub.addViewer('outsider@example-hoiku.jp');
    sub.addEditor('backup@example-hoiku.jp');
    const open = C().Folders.get(['利用記録の書き出し']);
    open.setSharing(C().DriveApp.Access.ANYONE_WITH_LINK, C().DriveApp.Permission.VIEW);
    nightly();
    assert.strictEqual(rowsOf('outsider@example-hoiku.jp')[0].state, 'reported');
    assert(peekShares(sub.getId()).some(x => x.email === 'outsider@example-hoiku.jp'), 'フォルダの共有を外した');
    assert.strictEqual(rowsOf('backup@example-hoiku.jp')[0].state, 'kept');
    assert.strictEqual(g.drive.peek(open.getId()).sharing.access, 'PRIVATE', 'リンクの共有が止まっていない');
    g.as(USERS.admin);
    assert.strictEqual(g.api('shares.list', {}).counts.reported, 1);
    // 次の晩：報告は増えない。共有がなくなったら gone
    nightly();
    assert.strictEqual(rowsOf('outsider@example-hoiku.jp').length, 1, '報告が増えた');
    sub.removeViewer('outsider@example-hoiku.jp');
    nightly();
    assert.strictEqual(rowsOf('outsider@example-hoiku.jp')[0].state, 'gone');
  });

  test('利用記録の書き出し：1000行をこえる期間も書き出せる（操作・AI・変更）。書けなかったときは、スプレッドシートをドライブに残さない', () => {
    t.fresh();
    const X = C();
    const today = X.U.today();
    // 新しいスプレッドシートは1000行（本物と同じ）。3園の法人なら、ふつうのひと月で1000行をこえる（見直し1・G4）
    const many = (table, mk) => {
      const part = X.Db.partName(table, table === 'history' ? today.slice(0, 4) : today.slice(0, 7));
      const sh = X.Db.sheet(table, part, true);
      const h = X.Db.header(table, sh);
      const start = sh.getLastRow();
      for (let i = 0; i < 1203; i++) {
        const o = mk(i), row = new Array(h.width).fill('');
        Object.keys(o).forEach(k => { if (h.map[k] !== undefined) row[h.map[k]] = String(o[k]); });
        sh.data[start + i] = row;
      }
      if (sh.maxRows < start + 1300) sh.maxRows = start + 1300;
      X.Db.reset();
    };
    const at = (i) => today + 'T09:' + String(i % 60).padStart(2, '0') + ':00';
    many('opLog', i => ({ id: 'O-big-' + i, at: at(i), email: USERS.staff, name: '先生 一郎', facilityId: f1, action: '印刷画面を開く', target: 'R-x', detail: '日誌' }));
    many('aiLog', i => ({ id: 'A-big-' + i, at: at(i), email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, feature: '下書き', model: 'openai:gpt', ok: 'TRUE' }));
    many('history', i => ({ id: 'H-big-' + i, at: at(i), email: USERS.staff, name: '先生 一郎', entity: 'records', entityId: 'R-x', facilityId: f1, action: '更新', fields: '本文' }));
    g.as(USERS.hq);
    const sheetsNamed = () => g.drive.find(f => /^利用記録_/.test(f.name) && !f.trashed);
    ['op', 'ai', 'history'].forEach(kind => {
      const ax = g.api('audit.export', { kind, from: X.U.addDays(today, -30), to: today });
      assert(ax.count > 1200, kind + ' の件数: ' + ax.count);
      const ss = X.SpreadsheetApp.openById(fileIdOf(ax.url));
      assert.strictEqual(ss.getSheets()[0].getLastRow(), ax.count + 1, kind + '：書き出した行の数');
    });
    const n = sheetsNamed().length;
    // 書いている途中で止まった：持ち主のドライブ（アプリのフォルダの外）に空のスプレッドシートを残さない
    const move = X.Exporter.moveToFolder;
    X.Exporter.moveToFolder = () => { throw new Error('テスト：フォルダに移せませんでした'); };
    try {
      assert.throws(() => quiet(() => g.api('audit.export', { kind: 'op', from: X.U.addDays(today, -30), to: today })));
    } finally { X.Exporter.moveToFolder = move; }
    assert.strictEqual(sheetsNamed().length, n, '書き出せなかったスプレッドシートがドライブに残った');
  });

  test('期限と一時ファイル（時計を進める）：14日より前の一時ファイルを消し、利用記録の書き出しは30日で共有を外してファイルも消す', () => {
    t.fresh();
    installJobs();
    g.as(USERS.staff);
    const tmp = g.api('export.record', { id: R.R1, format: 'pdf', delivery: 'link' });
    const tid = fileIdOf(tmp.url);
    assert.strictEqual(rowsOf(USERS.staff, tid)[0].kind, 'temp');
    g.as(USERS.hq);
    const ax = g.api('audit.export', { kind: 'op', from: '2020-01-01', to: '2099-12-31' });
    const aid = fileIdOf(ax.url);
    const arow = rowsOf(USERS.hq, aid)[0];
    assert(arow && arow.kind === 'audit', '利用記録の書き出しが台帳にない');
    days(13);
    nightly();
    assert(g.drive.peek(tid), '14日の前に一時ファイルを消した');
    days(2);
    nightly();
    assert(!g.drive.peek(tid), '一時ファイルが残っている');
    assert(['gone', 'expired'].indexOf(rowsOf(USERS.staff, tid)[0].state) >= 0, rowsOf(USERS.staff, tid)[0].state);
    assert(g.drive.peek(aid), '30日の前に書き出しを消した');
    days(16);
    nightly();
    assert(!g.drive.peek(aid), '利用記録の書き出しが残っている');
    assert.strictEqual(rowsOf(USERS.hq, aid)[0].state, 'expired');
    g.state.now = null;
  });

  test('毎晩の自動処理を始める（jobs.install）：Webアプリからはデプロイしたアカウントのトリガー、2回押しても1つ。メニューは持ち主のアカウントだけ', () => {
    t.fresh();
    g.as(USERS.staff);
    throwsCode(() => g.api('jobs.install', {}), 'FORBIDDEN');
    throwsCode(() => g.api('jobs.status', {}), 'FORBIDDEN');
    g.as(USERS.admin);
    const st0 = g.api('jobs.status', {});
    assert(!st0.installed && st0.stale && st0.text === '毎晩の自動処理：まだ始めていません', JSON.stringify(st0));
    const s1 = g.api('jobs.install', {});
    assert(s1.installed && s1.owner === USERS.admin, JSON.stringify(s1));
    // 始めたばかりで、まだ一度も動いていないときは「止まっています」と出さない（始めた時から26時間で止まっている扱い）
    assert(!s1.stale && /^毎晩の自動処理：始めました（2時10分ごろに、はじめて動きます・持ち主 admin@example-hoiku\.jp）$/.test(s1.text), s1.text);
    assert(!g.api('boot', {}).banners.some(x => x.key === 'jobsStale'), '始めたばかりなのに止まっているお知らせが出る');
    g.api('jobs.install', {});
    const trig = g.state.triggers.filter(x => x.handler === 'jobsNightly');
    assert.strictEqual(trig.length, 1, '2回押してトリガーが増えた');
    assert.strictEqual(trig[0].owner, USERS.admin);
    assert(trig[0].everyDays === 1 && trig[0].atHour === 2 && trig[0].nearMinute === 10, JSON.stringify(trig[0]));
    // メニューから：持ち主でないアカウント（押した人として動く）は断る
    const r = g.withContext({ call: 'menu', user: USERS.hq }, () => g.call('menuJobsInstall'));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.message, 'アプリの持ち主のアカウントで開いて『毎晩の自動処理を始める』を押してください');
    assert(g.state.ui.some(u => u.prompt === r.message), '画面に知らせていない');
    assert.strictEqual(g.state.triggers.filter(x => x.handler === 'jobsNightly').length, 1);
    // Webアプリの画面から（google.script.run）メニューの入口を呼ばれても断る（持ち主として動くが、開いている人は持ち主でない）
    g.as(USERS.hq);
    const web = g.call('menuJobsInstall');
    assert.strictEqual(web.ok, false);
    assert.strictEqual(web.message, 'アプリの持ち主のアカウントで開いて『毎晩の自動処理を始める』を押してください');
    assert.strictEqual(g.state.triggers.filter(x => x.handler === 'jobsNightly').length, 1);
    g.as(USERS.admin);
    // 持ち主のアカウントなら、メニューからも始められる（増えない）
    g.withContext({ call: 'menu', user: USERS.admin }, () => g.call('menuJobsInstall'));
    assert.strictEqual(g.state.triggers.filter(x => x.handler === 'jobsNightly').length, 1);
    g.withContext({ call: 'menu', user: USERS.admin }, () => g.call('onOpen'));
    assert((g.state.menus['ほいくAI'] || []).some(i => i.fn === 'menuJobsInstall' && i.caption === '毎晩の自動処理を始める'), 'メニューにない');
    // 動かす → 状態（JOB_STATUS）
    nightly();
    g.as(USERS.admin);
    const st = g.api('jobs.status', {});
    assert(st.installed && !st.stale && st.ok && st.lastRun, JSON.stringify(st));
    assert(/^毎晩の自動処理：動いています（最後 \d\d\/\d\d \d\d:\d\d・持ち主 admin@example-hoiku\.jp）$/.test(st.text), st.text);
    assert(st.steps.expire && st.steps.memos && st.steps.links, Object.keys(st.steps).join(','));
    // 画面から呼ばれても、トリガーでなければ断る（開いている人が分からないとき）
    g.as('');
    assert.throws(() => g.call('jobsNightly', { triggerUid: 'trig_x' }), /スクリプトの持ち主/);
    g.as(USERS.admin);
    // 止める
    const un = g.api('jobs.uninstall', {});
    assert(!un.installed, JSON.stringify(un));
    assert.strictEqual(g.state.triggers.filter(x => x.handler === 'jobsNightly').length, 0);
  });

  test('毎晩の自動処理が26時間動いていない：管理者のホームに消せないお知らせ、jobs.status { sweep } で20秒だけ片づける（10分に1回）', () => {
    t.fresh();
    g.as(USERS.admin);
    let b = g.api('boot', {}).banners.find(x => x.key === 'jobsStale');
    assert(b && b.sticky && b.sweep && /まだ始まっていません/.test(b.text), JSON.stringify(b));
    installJobs();
    const { url } = r1Pdf();
    g.state.driveRefuseExpiry = true;   // 期限つき共有を使えない（ドライブは自分では外さない）ことにする
    g.as(USERS.director);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.state.driveRefuseExpiry = false;
    nightly();
    g.as(USERS.admin);
    assert(!g.api('boot', {}).banners.some(x => x.key === 'jobsStale'), '動いているのにお知らせが出る');
    days(8);
    b = g.api('boot', {}).banners.find(x => x.key === 'jobsStale');
    assert(b && /止まっています/.test(b.text), JSON.stringify(b));
    // 「わかった」を押しても消えない（止まっているあいだは出る）
    g.api('prefs.save', { prefs: { banners: { jobsStale: b.at || 'x' } } });
    assert(g.api('boot', {}).banners.some(x => x.key === 'jobsStale'));
    assert(peekShares(url).some(x => x.email === USERS.director), '前提：期限つきでない共有が残っている');
    const st = g.api('jobs.status', { sweep: true });
    assert(st.stale && st.swept && st.swept.expired >= 1, JSON.stringify(st.swept));
    assert(!peekShares(url).some(x => x.email === USERS.director), '片づけで外れていない');
    assert.strictEqual(g.api('jobs.status', { sweep: true }).swept.skipped, true, '10分以内に2回片づけた');
    assert(opsText().indexOf('毎晩の自動処理が止まっているので片づけた') >= 0);
    g.state.now = null;
  });

  test('契約の終わりの日（leftAt が先の日付）：その日までは使え、次の日の毎晩の自動処理で利用を止めて、共有を外す', () => {
    t.fresh();
    installJobs();
    const { url } = r1Pdf();
    g.as(USERS.admin);
    const until = C().U.addDays(C().U.today(), 3);
    const dry = g.api('master.transition', { email: USERS.staff, kind: 'leave', leftAt: until, dryRun: true });
    assert(dry.preview.some(x => x.indexOf('まで使えます。次の日の朝に、毎晩の自動処理がこの人の利用を止めて、ドライブの共有を外します。') > 0), JSON.stringify(dry.preview));
    assert(dry.preview.indexOf('名前は、過去の記録に残るため、AIに送る前の置き換えに引き続き使います。') >= 0);
    const res = g.api('master.transition', { email: USERS.staff, kind: 'leave', leftAt: until });
    assert.strictEqual(res.status, 'active');
    assert.strictEqual(res.revoked, 0);
    days(2);
    nightly();
    g.as(USERS.staff);
    assert(g.api('records.list', {}).items.length > 0, '契約の終わりの日の前に止まった');
    assert(peekShares(url).some(x => x.email === USERS.staff));
    // 契約の終わりの日（その日の朝の自動処理のあと）：まだ使える（最後の日に締め出さない）
    days(1);
    nightly();
    g.as(USERS.staff);
    assert(g.api('records.list', {}).items.length > 0, '契約の終わりの日（最後の日）に止まった');
    assert(peekShares(url).some(x => x.email === USERS.staff), '最後の日に共有が外れた');
    // 次の日：毎晩の自動処理が動く前でも、もう使えない（自動処理が止まっていても締め出す）
    days(1);
    g.as(USERS.staff);
    throwsCode(() => g.api('records.list', {}), 'STOPPED');
    nightly();
    g.as(USERS.staff);
    throwsCode(() => g.api('records.list', {}), 'STOPPED');
    assert(!peekShares(url).some(x => x.email === USERS.staff), '共有が外れていない');
    assert(opsText().indexOf('職員の手続き：利用の停止（契約の終わりの日（' + until + '））') >= 0, '操作記録にない');
    g.state.now = null;
    // 職員の画面で契約の終わりの日を過去にしたときは、利用は毎晩の自動処理が止めるが、共有はその場で外す（今日なら、今日までは使えるので外さない）
    t.fresh();
    const r1 = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    assert(peekShares(r1.url).some(x => x.email === USERS.leader));
    g.as(USERS.admin);
    g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu, leftAt: C().U.today() } });
    assert(peekShares(r1.url).some(x => x.email === USERS.leader), '契約の終わりの日を今日にしたら、今日のうちに共有が外れた');
    g.as(USERS.leader);
    assert(g.api('records.list', {}).items.length > 0, '契約の終わりの日（今日）なのに使えない');
    g.as(USERS.admin);
    g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu, leftAt: C().U.addDays(C().U.today(), -1) } });
    assert(!peekShares(r1.url).some(x => x.email === USERS.leader), '契約の終わりの日を過去にしても共有が残った');
    assert.strictEqual(rowsOf(USERS.leader, r1.fid)[0].state, 'revoked');
    g.as(USERS.leader);
    throwsCode(() => g.api('records.list', {}), 'STOPPED');
  });

  test('退職（leave 今日）：利用を止め、名前はAIに送る前の置き換えに使い続ける（職員の行は消さない）。再開は管理者だけ', () => {
    t.fresh();
    g.as(USERS.admin);
    const res = g.api('master.transition', { email: USERS.staff, kind: 'leave' });
    assert.strictEqual(res.status, 'stopped');
    assert(/^退職の手続きをしました。/.test(res.toast), res.toast);
    C().Db.reset();
    const u = C().Db.get('users', USERS.staff);
    assert(!u.deleted && u.leftAt === C().U.today());
    g.as(USERS.leader);
    const from = t.aiMark();
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: risu, date: '2026-12-01', input: '先生 一郎さんが朝の受け入れをした。' });
    const sent = JSON.stringify(t.aiBodiesSince(from));
    assert(sent.indexOf('一郎') < 0, '退職した職員の名前をそのまま送った');
    // 利用を再開できるのは管理者だけ（退職の日は消す）
    g.as(USERS.director);
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'resume' }), 'FORBIDDEN');
    g.as(USERS.admin);
    const back = g.api('master.transition', { email: USERS.staff, kind: 'resume' });
    assert.strictEqual(back.status, 'active');
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.staff).leftAt, '');
    g.as(USERS.staff);
    assert(g.api('records.list', {}).items.length > 0);
  });

  test('職員の手続きの決まり：自分はできない・園長は自分の園の保育者と主任だけ（ほかの園の人は、いない人と同じ答え）', () => {
    t.fresh();
    g.as(USERS.director);
    throwsCode(() => g.api('master.transition', { email: USERS.director, kind: 'stop' }), 'FORBIDDEN');
    throwsCode(() => g.api('master.transition', { email: USERS.hqF1, kind: 'stop' }), 'NOT_FOUND');
    const why = (email) => { try { g.api('master.transition', { email, kind: 'stop' }); return null; } catch (e) { return [e.code, e.message]; } };
    const a = why(USERS.staff2), b = why('nobody@example-hoiku.jp');
    assert.deepStrictEqual(a, b);
    assert.strictEqual(a[0], 'NOT_FOUND');
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2 }), 'FORBIDDEN');
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'fly' }), 'ERROR');
    const ok = g.api('master.transition', { email: USERS.staff, kind: 'stop' });
    assert.strictEqual(ok.status, 'stopped');
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'stop' }), 'INVALID_STATE');
    g.as(USERS.staff2);
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'resume' }), 'FORBIDDEN');
    // 本部の人（所属する園がない）の手続きは管理者だけ（ほかの人には、いない人と同じ答え）
    g.as(USERS.hq);
    throwsCode(() => g.api('master.transition', { email: USERS.hqF1, kind: 'stop' }), 'NOT_FOUND');
    g.as(USERS.admin);
    assert.strictEqual(g.api('master.transition', { email: USERS.hqF1, kind: 'stop' }).status, 'stopped');
  });

  test('shares.step：園長は自分の園の職員の分だけ、保育者は使えない。shares.list・shares.revoke は管理者だけ', () => {
    t.fresh();
    g.as(USERS.admin);
    for (let i = 0; i < 6; i++) {
      const f = C().DriveApp.createFile('一時_' + i + '.pdf', 'x', 'application/pdf');
      C().Shares.grant(f.getId(), USERS.staff, 'reader', { kind: 'temp' });
    }
    g.state.driveCallMs = 8000;
    g.as(USERS.director);
    const res = g.api('master.transition', { email: USERS.staff, kind: 'stop' });
    assert(res.remaining > 0, JSON.stringify(res));
    g.state.driveCallMs = 0;
    g.as(USERS.staff2);
    throwsCode(() => g.api('shares.step', { email: USERS.staff }), 'FORBIDDEN');
    g.as(USERS.leader);
    throwsCode(() => g.api('shares.step', { email: USERS.staff }), 'FORBIDDEN');
    g.as(USERS.director);
    throwsCode(() => g.api('shares.step', {}), 'FORBIDDEN');
    const st = g.api('shares.step', { email: USERS.staff });
    assert.strictEqual(st.remaining, 0);
    throwsCode(() => g.api('shares.list', {}), 'FORBIDDEN');
    throwsCode(() => g.api('shares.revoke', { email: USERS.staff }), 'FORBIDDEN');
  });

  test('shares.list：札の数（開ける・止めた職員に残っている）、担当する園の外のファイル名は出さない。この人の共有をすべて外す', () => {
    t.fresh();
    const { fid } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    // 止めた職員に残っている共有（シートを直接書きかえた・見直しの前）
    C().Db.update('users', USERS.leader, { status: '停止' });
    g.as(USERS.admin);
    const l = g.api('shares.list', {});
    assert.strictEqual(l.counts.active, 2);
    assert.strictEqual(l.counts.stoppedUsers, 1);
    assert(l.limitText.indexOf('アプリでは回収できません') > 0);
    const it = l.items.find(x => x.email === USERS.leader);
    assert(it.userOff && it.fileName && it.recordId === R.R1 && it.stateLabel === '開ける' && it.roleLabel === '見る', JSON.stringify(it));
    assert.strictEqual(g.api('shares.list', { email: USERS.leader }).items.length, 1);
    assert.strictEqual(g.api('shares.list', { state: 'revoked' }).items.length, 0);
    // IT担当の管理者（記録を扱う範囲なし）にはファイル名・記録IDを出さない
    g.as(USERS.itAdmin);
    const li = g.api('shares.list', {});
    assert(li.items.length === 2 && li.items.every(x => x.recordId === '' && x.fileName === '（担当する園の外の記録のファイル）'), JSON.stringify(li.items[0]));
    // 管理者が「この人の共有をすべて外す」
    g.as(USERS.admin);
    const rv = g.api('shares.revoke', { email: USERS.leader });
    assert.strictEqual(rv.done, 1);
    assert.strictEqual(rowsOf(USERS.leader, fid)[0].revokedBy, USERS.admin);
  });

  test('見直しのきっかけ：保育者が見られる範囲（staffView）を戻したとき・利用記録の確認を外したとき', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { staffView: 'facility' } });
    g.as(USERS.staff);
    const r2 = g.api('export.record', { id: R.R2, format: 'drive' });   // りす組の日誌（園のすべてを見られるときだけ）
    const r1 = g.api('export.record', { id: R.R1, format: 'drive' });
    g.as(USERS.admin);
    g.api('settings.save', { values: { staffView: 'class' } });
    assert(!peekShares(r2.url).some(x => x.email === USERS.staff), 'りす組の日誌の共有が残った');
    assert(peekShares(r1.url).some(x => x.email === USERS.staff), 'うさぎ組の日誌の共有まで外した');
    // 利用記録の書き出しは、利用記録の確認を外すと外れる
    g.as(USERS.hq);
    const ax = g.api('audit.export', { kind: 'op', from: '2020-01-01', to: '2099-12-31' });
    g.as(USERS.admin);
    g.api('master.user', { item: { email: USERS.hq, name: '経営 三郎', role: 'hq', facilityId: '', auditor: false } });
    assert(!peekShares(ax.url).some(x => x.email === USERS.hq), '利用記録の書き出しの共有が残った');
  });

  test('引き継ぎメモ：設定の日数（60日）より古いものは、毎晩の自動処理が消す', () => {
    t.fresh();
    installJobs();
    g.as(USERS.staff);
    g.api('handover.add', { classId: usagi, text: '古い引き継ぎメモ' });
    const mm = () => { C().Db.reset(); return C().Db.parts('memos').reduce((a, p) => a.concat(C().Db.all('memos', C().Db.partName('memos', p))), []).filter(m => m.text === '古い引き継ぎメモ' && !m.deleted); };
    assert.strictEqual(mm().length, 1);
    days(59);
    nightly();
    assert.strictEqual(mm().length, 1, '60日の前に消した');
    days(3);
    nightly();
    assert.strictEqual(mm().length, 0, '古いメモが残っている');
    g.state.now = null;
  });

  test('設定の進み具合（v6）：毎晩の自動処理・データの共有・今までの共有・1人1アカウント・更新の準備・動作の点検', () => {
    t.fresh();
    g.as(USERS.admin);
    const keys = ['jobs', 'dbShare', 'shareScan', 'accounts', 'v6', 'selfTest'];
    const get = () => { const o = {}; g.api('settings.get', {}).checklist.forEach(c => { o[c.key] = c; }); return o; };
    let c = get();
    keys.forEach(k => assert(c[k], k + ' がない'));
    assert.deepStrictEqual(keys.map(k => c[k].done), [false, true, false, false, false, false]);
    assert.strictEqual(c.accounts.label, '1人1アカウントにする（共有アカウント 1件）');
    assert(g.api('boot', {}).setup.some(x => x.key === 'jobs'), 'ホームの進み具合にない');
    installJobs();
    nightly();
    g.as(USERS.admin);
    g.api('settings.save', { confirm: 'accounts' });
    g.api('shares.scan', { dryRun: true });
    g.api('shares.scan', { confirm: true });
    quiet(() => g.call('selfTest_'));
    c = get();
    assert.deepStrictEqual(keys.map(k => c[k].done), [true, true, true, true, true, true]);
    // データのスプレッドシートを人に共有すると、だめ（10分覚えているので、覚えた分を消してから）
    C().DriveApp.getFileById(g.state.props.DB_ID).addEditor('sheet-editor@example-hoiku.jp');
    C().CacheService.getScriptCache().remove('db-sharing');
    assert.strictEqual(get().dbShare.done, false);
    // 残す共有に入れた人ならよい
    g.api('settings.save', { values: { keepShares: 'sheet-editor@example-hoiku.jp' } });
    assert.strictEqual(get().dbShare.done, true);
  });

  test('動作の点検：トリガーを作って消せる・一時ファイルで共有を付けて外せる。期限つき共有を断るドライブは「注意」', () => {
    t.fresh();
    g.as(USERS.admin);
    const r = quiet(() => g.call('selfTest_'));
    ['trigger', 'share', 'shareExpiry', 'shareTrash'].forEach(k => assert(r.items.some(i => i.key === k && i.ok && !i.warn), k + '：' + C().SelfTest.text(r)));
    assert.strictEqual(g.state.props.SHARE_EXPIRY_OK, '1');
    assert.strictEqual(g.state.triggers.filter(x => x.handler === 'jobsSelfTestNoop').length, 0, '点検のトリガーが残っている');
    assert.strictEqual(g.drive.find(f => /動作の点検（すぐ消します）/.test(f.name)).length, 0, '点検のファイルが残っている');
    g.state.driveRefuseExpiry = true;
    const r2 = quiet(() => g.call('selfTest_'));
    assert(r2.ok, C().SelfTest.text(r2));
    const it = r2.items.find(i => i.key === 'shareExpiry');
    assert(it.ok && it.warn, JSON.stringify(it));
    assert(C().SelfTest.text(r2).indexOf('期限つき共有：このドライブでは使えません（毎晩の点検で外します）') >= 0, C().SelfTest.text(r2));
    assert.strictEqual(g.state.props.SHARE_EXPIRY_OK, '0');
  });

  test('持ち主の確かめ（guardOwner_）：開いている人が分からないとき、メニュー・エディタの持ち主のアカウントと、はじめての導入は通す', () => {
    t.fresh();
    // メニューから、持ち主のアカウント（開いている人は分からない）
    const ok = g.withContext({ call: 'menu', user: '', effectiveUser: USERS.admin }, () => quiet(() => g.call('selfTest')));
    assert(ok.items.length > 0);
    // 持ち主でないアカウント
    assert.throws(() => g.withContext({ call: 'menu', user: '', effectiveUser: 'someone@example-hoiku.jp' }, () => g.call('selfTest')), /スクリプトの持ち主/);
    // Webアプリの画面から（開いている人が分からない）は、持ち主として動いていても断る
    g.as('');
    assert.throws(() => g.call('selfTest'), /スクリプトの持ち主/);
    // はじめての導入（アプリの持ち主がまだ決まっていない）
    const keep = g.state.props.OWNER_EMAIL;
    delete g.state.props.OWNER_EMAIL;
    try {
      const r = g.withContext({ call: 'menu', user: '', effectiveUser: USERS.admin }, () => quiet(() => g.call('selfTest')));
      assert(r.items.length > 0);
    } finally { g.state.props.OWNER_EMAIL = keep; g.as(USERS.admin); }
  });

  test('更新中の印（MAINTENANCE）は20秒キャッシュに覚える：更新の手順が付け外しするとすぐ効き、手で書きかえたときは20秒以内に効く', () => {
    t.fresh();
    const S = C().Setup;
    g.as(USERS.staff);
    let day = 0;
    const save = () => g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-11-' + (10 + (day++)) }) });
    assert(g.api('records.list', {}).items.length > 0);
    S.setMaintenance({ since: '2026-12-01T20:00:00', by: USERS.admin, label: 'v6への更新', step: '記録', done: 1, total: 9 });
    throwsCode(save, 'MAINTENANCE');
    S.setMaintenance(null);
    assert(save().id, '外したのに断られた');
    // 手でスクリプトのプロパティを書いた（キャッシュには「更新中でない」が残っている）
    g.state.props.MAINTENANCE = '1';
    assert(save().id, 'キャッシュを使っていない（毎回プロパティを読んでいる）');
    days(21 / 86400);
    throwsCode(save, 'MAINTENANCE');
    delete g.state.props.MAINTENANCE;
    days(21 / 86400);
    assert(save().id);
    g.state.now = null;
  });

  test('試行のようす（dash.trial）：書きはじめから提出まで・提出から確認まで（中央値）・差し戻し・AIの使われ方・職員からの声。見られる人の決まり', () => {
    t.fresh();
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: C().U.today() }) });
    g.api('records.status', { id: r.id, action: 'submit' });
    g.as(USERS.leader);
    // 確認・差し戻しは開いた版にだけ（WS-A：version が要る）
    g.api('records.status', { id: r.id, action: 'return', version: g.api('records.get', { id: r.id }).version, comment: '健康の欄をもう少し' });
    g.as(USERS.staff);
    g.api('ai.refine', { text: '子どもたちが元気に遊んだ', action: 'polish', facilityId: f1 });
    g.api('feedback.add', { text: '日誌の出欠を毎日書くのが手間です', route: '/make/diary', device: 'iPhone' });
    // 要確認：AIからの確認を3つ（1つは「確かめた」、1つは「確認中として残す」、1つはまだ）と、文の中の【要確認】を「確認中」に
    g.as(USERS.hq);
    assert.deepStrictEqual(g.api('dash.trial', { facilityId: f1 }).checks, { resolved: 0, pending: 0, open: 0 }, 'お試しデータに要確認がある');
    g.as(USERS.staff);
    // うさぎ組の日誌がまだない日（同じ日の2つ目は別保存になる）
    const used = C().Db.all('records').filter(x => x.docType === 'diary' && x.classId === usagi && !x.deleted).map(x => x.date);
    const free = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(n => C().U.addDays(C().U.today(), -n)).find(x => used.indexOf(x) < 0);
    const d = g.api('records.save', {
      docType: 'diary', facilityId: f1, classId: usagi,
      content: t.fullDiary({ date: free, attendance: '在籍12名（要確認：欠席の理由）' }),
      checksAdd: ['けがの有無（要確認）', '午睡の時間（要確認）', '連絡帳の返事（要確認）']
    });
    assert(!d.conflictOf && d.checks.length === 3, JSON.stringify({ conflictOf: d.conflictOf, checks: d.checks && d.checks.length }));
    g.api('records.check', { id: d.id, checkId: d.checks[0].id, action: 'done' });
    g.api('records.check', { id: d.id, checkId: d.checks[1].id, action: 'pending', reason: '保護者に聞いている' });
    const mark = g.api('records.get', { id: d.id }).readiness.items.find(i => i.kind === 'marker');
    assert(mark, '文の中の【要確認】が出ない');
    g.api('records.check', { id: d.id, checkId: mark.id, action: 'pending', reason: '受診結果待ち' });
    g.as(USERS.hq);
    const m = g.api('dash.trial', { facilityId: f1 });
    // 「確認中として残す」にしたAIからの確認は「確認中」（提出の画面と同じ）。「まだ」ではない
    assert.deepStrictEqual(m.checks, { resolved: 1, pending: 2, open: 1 }, '要確認の数');
    assert(m.records.total > 0 && m.createToSubmit.n > 0 && m.submitToApprove.n > 0, JSON.stringify(m).slice(0, 300));
    assert(m.createToSubmit.hours >= 0 && m.submitToApprove.hours >= 0);
    assert(m.returns.count >= 1 && m.returns.records >= 1, JSON.stringify(m.returns));
    assert(m.ai.total >= 1 && m.ai.features.length >= 1, JSON.stringify(m.ai));
    assert.deepStrictEqual(m.feedback, { count: 1, 'new': 1 });
    assert('resolved' in m.checks && 'pending' in m.checks);
    assert.strictEqual(m.from, C().U.addDays(C().U.today(), -29));
    // 見られる人
    g.as(USERS.director);
    assert(g.api('dash.trial', {}).records.total > 0);
    throwsCode(() => g.api('dash.trial', { facilityId: f2 }), 'FORBIDDEN');
    g.as(USERS.hqF1);
    throwsCode(() => g.api('dash.trial', { facilityId: f2 }), 'FORBIDDEN');
    g.as(USERS.itAdmin);
    throwsCode(() => g.api('dash.trial', {}), 'FORBIDDEN');
    g.as(USERS.staff);
    throwsCode(() => g.api('dash.trial', {}), 'FORBIDDEN');
    g.as(USERS.leader);
    throwsCode(() => g.api('dash.trial', {}), 'FORBIDDEN');
  });

  test('職員からの声（feedback.*）：だれでも送れる・本部（担当する園）と管理者が見る・状態（新しい／見た／対応した）を変えられる', () => {
    t.fresh();
    g.as(USERS.staff);
    throwsCode(() => g.api('feedback.add', { text: '   ' }), 'ERROR');
    throwsCode(() => g.api('feedback.add', { text: 'あ'.repeat(2001) }), 'ERROR');
    const a = g.api('feedback.add', { text: '日誌の出欠を毎日書くのが手間です', route: '/make/diary', device: 'iPhone・390px' });
    assert(a.ok && a.id);
    throwsCode(() => g.api('feedback.list', {}), 'FORBIDDEN');
    g.as(USERS.staff2);
    g.api('feedback.add', { text: 'ひまわりの声', route: '', device: 'PC' });
    g.as(USERS.admin);
    const l = g.api('feedback.list', {});
    const it = l.items.find(x => x.text === '日誌の出欠を毎日書くのが手間です');
    assert(it && it.route === '/make/diary' && it.roleLabel === '保育者' && it.facilityName === 'さくら保育園' && it.state === 'new' && it.stateLabel === '新しい', JSON.stringify(it));
    assert.deepStrictEqual(l.counts, { 'new': 2, seen: 0, done: 0 });
    // 本部（さくら保育園の担当）には、ひまわりの声は出ない・変えられない
    g.as(USERS.hqF1);
    const lh = g.api('feedback.list', {});
    assert(lh.items.some(x => x.id === a.id) && !lh.items.some(x => x.text === 'ひまわりの声'));
    const other = l.items.find(x => x.text === 'ひまわりの声');
    throwsCode(() => g.api('feedback.mark', { id: other.id, state: 'done' }), 'NOT_FOUND');
    const mk = g.api('feedback.mark', { id: a.id, state: 'done', note: '出欠は前の日から写せるようにします' });
    assert.strictEqual(mk.stateLabel, '対応した');
    assert.strictEqual(g.api('feedback.list', { state: 'done' }).items[0].note, '出欠は前の日から写せるようにします');
    g.as(USERS.director);
    throwsCode(() => g.api('feedback.list', {}), 'FORBIDDEN');
    throwsCode(() => g.api('feedback.mark', { id: a.id, state: 'seen' }), 'FORBIDDEN');
  });

  /* ===== 1回目の指摘の直し（WS-B fix1） ===== */

  test('残す共有（kept）から外した人：設定を保存するとすぐ見直す。期限切れは外し、理由のある共有は active に戻す。止めた人の kept も数えて外せる', () => {
    t.fresh();
    installJobs();
    g.state.driveRefuseExpiry = true;   // ドライブの期限なし（台帳の期限で外すドライブ）
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: USERS.leader } });
    const { url, fid } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    days(8);
    nightly();
    assert.strictEqual(rowsOf(USERS.leader, fid)[0].state, 'kept', '期限が来た残す共有が kept にならない');
    assert(peekShares(url).some(x => x.email === USERS.leader));
    // 止める前に、残す共有の人だと知らせる
    g.as(USERS.admin);
    const dry = g.api('master.transition', { email: USERS.leader, kind: 'stop', dryRun: true });
    assert(dry.preview.some(x => x.indexOf('「残す共有（バックアップの管理者など）」に入っているので、ドライブの共有は外しません') >= 0), JSON.stringify(dry.preview));
    // 止めた人の kept は「止めた職員に残っている共有」に数え、一覧（開けるもの）にも出る
    g.api('master.transition', { email: USERS.leader, kind: 'stop' });
    let l = g.api('shares.list', {});
    assert.strictEqual(l.counts.stoppedUsers, 1, JSON.stringify(l.counts));
    assert.strictEqual(l.counts.kept, 1);
    assert(g.api('shares.list', { state: 'live' }).items.some(x => x.email === USERS.leader && x.state === 'kept'));
    // 「残す共有」から消す → 設定の保存で、すぐ見直して外す（止めた人・期限切れ）
    const saved = g.api('settings.save', { values: { keepShares: '' } });
    assert(saved.revalidated && saved.revalidated.revoked === 1, JSON.stringify(saved.revalidated));
    assert(!peekShares(url).some(x => x.email === USERS.leader), '残す共有から外しても、ドライブに共有が残った');
    assert.strictEqual(rowsOf(USERS.leader, fid)[0].state, 'revoked');
    l = g.api('shares.list', {});
    assert.strictEqual(l.counts.stoppedUsers, 0);
    g.state.now = null;
    g.state.driveRefuseExpiry = false;

    // 理由のある kept（期限の前・今も見られる人）は active に戻り、ふつうの期限で外れる。毎晩の sweep も同じ
    t.fresh();
    installJobs();
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: USERS.director } });
    const p2 = r1Pdf();
    g.as(USERS.director);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    // 外す順番待ちになった共有は、残す共有の人なら kept になる
    const row = rowsOf(USERS.director, p2.fid)[0];
    C().Db.update('shares', row.id, { state: 'revoking' });
    nightly();
    assert.strictEqual(rowsOf(USERS.director, p2.fid)[0].state, 'kept');
    // シートで「残す共有」を直接書きかえた（設定の保存を通らない）→ 毎晩の sweep が見直して active に戻す
    C().Db.reset(); C().Settings.reset();
    C().Settings.set('keepShares', '');
    nightly();
    const back = rowsOf(USERS.director, p2.fid)[0];
    assert.strictEqual(back.state, 'active', JSON.stringify(back));
    assert(peekShares(p2.url).some(x => x.email === USERS.director), '理由のある共有まで外した');
    // 管理者が選んで外すときは、残す共有（kept）も外せる
    C().Db.update('shares', back.id, { state: 'kept' });
    g.as(USERS.admin);
    const rv = g.api('shares.revoke', { ids: [back.id] });
    assert.strictEqual(rv.done, 1);
    assert(!peekShares(p2.url).some(x => x.email === USERS.director));
    g.state.now = null;
  });

  test('開き直し：前からある共有は Drive.Permissions.update で期限をのばす（作りなおさない）。期限つきを断るドライブは役割だけ。DriveApp（お知らせのメール）では共有しない', () => {
    t.fresh();
    const { url, fid } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const first = peekShares(url).find(x => x.email === USERS.leader);
    assert(first.expirationTime, 'ドライブの期限がない');
    days(3);
    g.state.driveLog = [];
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const ops = g.state.driveLog.map(x => x.op);
    assert(ops.indexOf('permissions.update') >= 0, '期限をのばしていない: ' + JSON.stringify(ops));
    assert(ops.indexOf('permissions.create') < 0, '作りなおした: ' + JSON.stringify(ops));
    const again = peekShares(url).find(x => x.email === USERS.leader);
    assert(Date.parse(again.expirationTime) > Date.parse(first.expirationTime) + 2 * DAY, 'ドライブの期限がのびていない');
    const rows = rowsOf(USERS.leader, fid);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(Date.parse(rows[0].expiresAt + '+09:00'), Math.floor(Date.parse(again.expirationTime) / 1000) * 1000, '台帳とドライブの期限がちがう');
    // 期限つきを断るドライブで前からある共有（driveExpiry:false）：役割だけを update（期限は台帳で守る）
    g.state.now = null;
    t.fresh();
    g.state.driveRefuseExpiry = true;
    const p2 = r1Pdf();
    g.as(USERS.director);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.state.driveLog = [];
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    assert.deepStrictEqual(g.state.driveLog.filter(x => /^permissions\.(create|update)$/.test(x.op)).map(x => x.op), ['permissions.update']);
    assert.strictEqual(rowsOf(USERS.director, p2.fid)[0].driveExpiry, false);
    // ドライブで手で外された共有：update が見つからない → 作りなおす
    C().Drive.Permissions.remove(p2.fid, g.drive.permId(USERS.director));
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    assert(peekShares(p2.url).some(x => x.email === USERS.director), '手で外された共有を作りなおさない');
    g.state.driveRefuseExpiry = false;
    // 高度なサービス Drive が使えないときは、共有しない（DriveApp の addViewer はお知らせのメールを送るので使わない）
    t.fresh();
    const p3 = r1Pdf();
    const keep = C().Drive;
    g.state.driveLog = [];
    C().Drive = undefined;
    try {
      const r = quiet(() => C().Shares.grant(p3.fid, USERS.leader, 'reader', { kind: 'open', recordId: R.R1, facilityId: f1 }));
      assert.strictEqual(r, null);
    } finally { C().Drive = keep; }
    assert(!g.state.driveLog.some(x => /^add(Viewer|Editor)/.test(x.op)), 'DriveApp で共有した（お知らせのメールが届く）');
    assert(!peekShares(p3.url).some(x => x.email === USERS.leader));
  });

  test('今までの共有を外す（confirm）：調べた結果の「外す予定」だけを外す（調べたあとに増えた共有は外さない）。続きの印は管理者ごと', () => {
    t.fresh();
    const { fid } = r1Pdf();
    g.as(USERS.admin);
    const D = C().Drive;
    const opt = { sendNotificationEmail: false };
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff2 }, fid, opt);   // ほかの園の人 → 外す予定
    const dry = g.api('shares.scan', { dryRun: true });
    assert.strictEqual(dry.toRevoke.length, 1);
    // 調べたあとに、ほかの人への共有が増えた（画面で見せていない）
    const loose = C().Folders.root().createFile('あとから.txt', 'x', 'text/plain');
    D.Permissions.create({ role: 'writer', type: 'user', emailAddress: USERS.staff }, loose.getId(), opt);
    // ほかの管理者は、この人の調べた結果では外せない（自分で調べてから）
    g.api('master.user', { item: { email: 'kanri3@example-hoiku.jp', name: '管理 三子', role: 'admin', facilityId: '', scope: '*' } });
    g.as('kanri3@example-hoiku.jp');
    throwsCode(() => g.api('shares.scan', { confirm: true }), 'SCAN_FIRST');
    g.as(USERS.admin);
    const go = g.api('shares.scan', { confirm: true });
    assert.strictEqual(go.result.revoked, 1, JSON.stringify(go.result));
    assert.strictEqual(go.skipped, 1, '外す予定になかった共有の数');
    assert(!peekShares(fid).some(x => x.email === USERS.staff2), '外す予定の共有が残った');
    assert(peekShares(loose.getId()).some(x => x.email === USERS.staff), '外す予定になかった共有まで外した');
    // 外したあとは、もう一度調べるまで confirm できない（同じ結果で2回外さない）
    throwsCode(() => g.api('shares.scan', { confirm: true }), 'SCAN_FIRST');
    // 次に調べると、増えた共有が「外す予定」に出る
    const dry2 = g.api('shares.scan', { dryRun: true });
    assert(dry2.toRevoke.some(x => x.fileName === 'あとから.txt'), JSON.stringify(dry2.toRevoke));
  });

  test('毎晩の点検の続き（SHARE_WALK）：8000字をこえる続きも分けて覚える（大きなフォルダでも毎晩はじめからにならない）', () => {
    t.fresh();
    const S = C().Shares;
    const big = 'あ'.repeat(6000) + 'x'.repeat(5000) + '😀'.repeat(1000);   // 18000 + 5000 + 4000 バイト
    assert.strictEqual(S.putBig('TEST_BIG', big, 5), true);
    assert.strictEqual(g.state.props.TEST_BIG_N, '4');
    assert.strictEqual(S.getBig('TEST_BIG'), big);
    assert.strictEqual(S.putBig('TEST_BIG', 'みじかい', 5), true);
    assert.strictEqual(g.state.props.TEST_BIG_1, undefined, '前の分が残った');
    assert.strictEqual(S.getBig('TEST_BIG'), 'みじかい');
    assert.strictEqual(S.putBig('TEST_BIG', big, 2), false, '入りきらないのに書いた');
    S.delBig('TEST_BIG');
    assert.strictEqual(S.getBig('TEST_BIG'), '');
    // フォルダを途中で止める（時間0）と、続きを覚える。次の呼び出しで続きから歩き終わり、印を消す
    const root = C().Folders.root();
    for (let i = 0; i < 3; i++) root.createFolder('フォルダ' + i);
    const r1 = quiet(() => S.inspect(0));
    assert.strictEqual(r1.done, false);
    assert(Number(g.state.props.SHARE_WALK_N) >= 1, '続きを覚えていない');
    const r2 = quiet(() => S.inspect(60000));
    assert.strictEqual(r2.done, true);
    assert.strictEqual(g.state.props.SHARE_WALK_N, undefined, '歩き終わったのに続きが残った');
  });

  test('引き継ぎメモの片づけ：時間の上限があり（毎晩の自動処理が6分をこえない）、境目の月はまとめて書く', () => {
    t.fresh();
    g.as(USERS.staff);
    g.state.now = '2026-10-01T09:00:00+09:00';
    for (let i = 0; i < 5; i++) g.api('handover.add', { text: '10月はじめのメモ' + i });
    g.state.now = '2026-12-01T09:00:00+09:00';
    C().Db.reset(); C().Settings.reset();
    const none = C().RecordRead.sweepMemos('2026-12-01', 0);
    assert.strictEqual(none.deleted, 0);
    assert(none.remaining > 0, JSON.stringify(none));
    g.state.driveLog = [];
    const r = C().RecordRead.sweepMemos('2026-12-01', 60000);
    assert.strictEqual(r.deleted, 5, JSON.stringify(r));
    C().Db.reset();
    assert(C().Db.all('memos', C().Db.partName('memos', '2026-10')).every(m => m.deleted && !m.text), '文が残った');
    g.state.now = null;
  });

  test('持ち主の確かめ（guardOwner_）：スプレッドシートに付いたWebアプリ（開いているスプレッドシートが返る）から、開いている人が分からないときは断る', () => {
    t.fresh();
    g.state.boundWebApp = true;
    try {
      g.as('');
      assert.throws(() => g.call('selfTest'), /スクリプトの持ち主/);
      // メニュー（getUi が使える）からの持ち主は通る
      const ok = g.withContext({ call: 'menu', user: '', effectiveUser: USERS.admin }, () => quiet(() => g.call('selfTest')));
      assert(ok.items.length > 0);
    } finally { g.state.boundWebApp = false; g.as(USERS.admin); }
  });

  /* ===== 2回目の指摘の直し（WS-B fix2） ===== */

  test('再開は管理者だけ：止めた職員を、園長・本部が「削除して足し直す」・申請の承認・契約の終わりの日をのばす、のどれでも再開できない', () => {
    t.fresh();
    const userRow = (e) => { C().Db.reset(); return C().Db.get('users', e); };
    const readd = (email, role, extra) => g.api('master.user', { item: Object.assign({ email, name: '足し直し', role, facilityId: f1, classIds: role === 'staff' ? usagi : '' }, extra || {}) });
    // 管理者が保育者を止める → 園長が削除して足し直す：断る（止めたまま。アプリは使えない）
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.staff, kind: 'stop', note: '休職' });
    g.as(USERS.director);
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'resume' }), 'FORBIDDEN');
    g.api('master.delete', { kind: 'users', id: USERS.staff });
    let e = throwsCode(() => readd(USERS.staff, 'staff'), 'FORBIDDEN');
    assert.strictEqual(e.message, '利用を止めた職員の再開は管理者に頼んでください。');
    assert.strictEqual(userRow(USERS.staff).status, '停止');
    assert.strictEqual(userRow(USERS.staff).deleted, true);
    // 本人が申請し直しても、申請中（園長が承認できる）にはならない
    g.as(USERS.staff);
    throwsCode(() => g.api('register.request', { name: '先生 一郎', role: 'staff', facilityId: f1 }), 'STOPPED');
    assert.strictEqual(userRow(USERS.staff).status, '停止');
    throwsCode(() => g.api('boot', {}), 'NOT_REGISTERED');
    // 本部（すべての園）が、管理者の止めた園長を削除して足し直す：断る
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.director, kind: 'stop' });
    g.as(USERS.hq);
    g.api('master.delete', { kind: 'users', id: USERS.director });
    throwsCode(() => readd(USERS.director, 'director'), 'FORBIDDEN');
    assert.strictEqual(userRow(USERS.director).status, '停止');
    // 管理者は足し直せる（再開と同じ）
    g.as(USERS.admin);
    readd(USERS.staff, 'staff');
    assert.strictEqual(userRow(USERS.staff).status, '利用中');
    assert.strictEqual(userRow(USERS.staff).deleted, false);

    // 契約の終わりの日を過ぎた人（毎晩の自動処理の前）：削除して足し直す・日をのばす・消す、は管理者だけ
    t.fresh();
    g.as(USERS.admin);
    g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: momo, leftAt: C().U.addDays(C().U.today(), 1) } });
    days(3);
    g.as(USERS.hq);
    throwsCode(() => g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: momo, leftAt: C().U.addDays(C().U.today(), 30) } }), 'FORBIDDEN');
    throwsCode(() => g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: momo, leftAt: '' } }), 'FORBIDDEN');
    // 過ぎた日のままの保存（名前を直すなど）はできる
    g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら（直した）', role: 'staff', facilityId: f2, classIds: momo } });
    g.api('master.delete', { kind: 'users', id: USERS.staff2 });
    throwsCode(() => g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: momo } }), 'FORBIDDEN');
    g.state.now = null;

    // 自分の契約の終わりの日は変えられない（過去の日にして、自分を締め出さない）
    t.fresh();
    g.as(USERS.director);
    e = throwsCode(() => g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, leftAt: '2020-01-01' } }), 'FORBIDDEN');
    assert(/自分の契約の終わりの日/.test(e.message), e.message);
    assert.strictEqual(C().Auth.leftOver(userRow(USERS.director)), false);
    // 今のまま（空欄）を送る保存はできる
    g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, leftAt: '' } });

    // 園長・本部は、ほかの人の契約の終わりの日にも過ぎた日を入れられない（保存したとたんに締め出され、自分では戻せないため）。
    // 今日と先の日はよい。もう辞めた人は「退職する」（確かめる画面がある）。管理者は過ぎた日も入れられる
    t.fresh();
    const r1 = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    const yesterday = C().U.addDays(C().U.today(), -1);
    const leaderItem = (leftAt) => ({ item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu, leftAt } });
    ['director', 'hq'].forEach(who => {
      g.as(USERS[who]);
      e = throwsCode(() => g.api('master.user', leaderItem(yesterday)), 'LEFT_PAST');
      assert(/退職する/.test(e.message), e.message);
    });
    assert.strictEqual(C().Auth.leftOver(userRow(USERS.leader)), false, '断ったのに契約の終わりの日が過ぎた日になった');
    assert(peekShares(r1.url).some(x => x.email === USERS.leader), '断ったのに共有が外れた');
    g.as(USERS.leader);
    assert(g.api('records.list', {}).items.length > 0, '断ったのに使えなくなった');
    // 新しく登録する人にも、過ぎた日は入れない
    g.as(USERS.director);
    throwsCode(() => g.api('master.user', { item: { email: 'newpart@example-hoiku.jp', name: 'パート 新', role: 'staff', facilityId: f1, leftAt: yesterday } }), 'LEFT_PAST');
    assert(!userRow('newpart@example-hoiku.jp'), '断ったのに登録された');
    // 今日・先の日は入れられ、空欄に戻せる
    g.api('master.user', leaderItem(C().U.today()));
    g.api('master.user', leaderItem(C().U.addDays(C().U.today(), 10)));
    g.api('master.user', leaderItem(''));
    // 管理者は過ぎた日も入れられる（すぐ使えなくなり、共有も外れる）
    g.as(USERS.admin);
    g.api('master.user', leaderItem(yesterday));
    g.as(USERS.leader);
    throwsCode(() => g.api('records.list', {}), 'STOPPED');
  });

  test('「残す共有」から外した人：フォルダとデータのスプレッドシートの共有は外さず「報告だけ」に戻す（設定の保存でも、毎晩でも）', () => {
    t.fresh();
    const backup = 'backup@example-hoiku.jp';
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: backup } });
    installJobs();
    const sub = C().Folders.get(['書類', 'さくら保育園']);
    sub.addEditor(backup);
    const dbId = g.state.props.DB_ID;
    C().Drive.Permissions.create({ role: 'writer', type: 'user', emailAddress: backup }, dbId, { sendNotificationEmail: false });
    nightly();
    assert.deepStrictEqual(Array.from(rowsOf(backup), r => r.kind + ':' + r.state).sort(), ['folder:kept', 'folder:kept']);
    // 設定の保存で「残す共有」を空に（打ちまちがいでも）→ フォルダ・データの共有はドライブに残し、報告だけに
    g.as(USERS.admin);
    const saved = quiet(() => g.api('settings.save', { values: { keepShares: '' } }));
    assert.strictEqual((saved.revalidated || {}).revoked || 0, 0, JSON.stringify(saved.revalidated));
    assert.deepStrictEqual(Array.from(rowsOf(backup), r => r.state), ['reported', 'reported']);
    assert(peekShares(sub.getId()).some(x => x.email === backup), 'フォルダの共有を外した');
    assert(peekShares(dbId).some(x => x.email === backup), 'データのスプレッドシートの共有を外した');
    // 毎晩の自動処理（期限・見直し・点検）でも外さない。報告は増えない
    nightly();
    days(40);
    nightly();
    assert(peekShares(sub.getId()).some(x => x.email === backup) && peekShares(dbId).some(x => x.email === backup), '毎晩の自動処理がフォルダ・データの共有を外した');
    assert.strictEqual(rowsOf(backup).length, 2, JSON.stringify(rowsOf(backup)));
    g.state.now = null;

    // シートで「残す共有」を直接消した（設定の保存を通らない）：毎晩の sweep・rotate も報告だけに戻す
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { keepShares: backup } });
    installJobs();
    C().Drive.Permissions.create({ role: 'writer', type: 'user', emailAddress: backup }, dbId, { sendNotificationEmail: false });
    nightly();
    assert.deepStrictEqual(Array.from(rowsOf(backup), r => r.state), ['kept']);
    C().Db.reset(); C().Settings.reset();
    C().Settings.set('keepShares', '');
    const rot = quiet(() => C().Shares.rotate(60000));
    assert.strictEqual(rot.revoked, 0, JSON.stringify(rot));
    assert.deepStrictEqual(Array.from(rowsOf(backup), r => r.state), ['reported']);
    nightly();
    assert(peekShares(dbId).some(x => x.email === backup), '毎晩の自動処理がデータのスプレッドシートの共有を外した');
    // 止めた人・登録のない人でも、見直し（revalidate）はフォルダの共有を外さない
    const rows = C().Db.all('shares').filter(r => r.email === backup);
    assert.strictEqual(C().Shares.unjustified(rows.map(r => Object.assign({}, r, { state: 'kept' })), null).length, 0);
  });

  test('削除した記録の「保管したPDFを開く」：共有を付け直さない（元に戻せば開ける）', () => {
    t.fresh();
    const { url } = r1Pdf();
    g.as(USERS.leader);
    g.api('export.open', { id: R.R1, kind: 'pdf' });
    g.as(USERS.director);
    quiet(() => g.api('records.delete', { id: R.R1, reason: 'まちがい' }));
    assert(!peekShares(url).some(x => x.email === USERS.leader), '削除しても共有が残った');
    g.as(USERS.leader);
    throwsCode(() => g.api('export.open', { id: R.R1, kind: 'pdf' }), 'DELETED');
    assert(!peekShares(url).some(x => x.email === USERS.leader), '削除した記録のファイルを共有し直した');
    // ほかの書き出しも断る
    throwsCode(() => g.api('export.record', { id: R.R1, format: 'drive' }), 'DELETED');
    throwsCode(() => g.api('export.record', { id: R.R1, format: 'gdoc' }), 'DELETED');
  });

  test('異動（move）：不在のあいだの任せ（前の園の人へ）を終わりにする。職員の情報の保存で園を変えても、前の園と異動した日を残す', () => {
    t.fresh();
    const today = C().U.today();
    const userRow = (e) => { C().Db.reset(); return C().Db.get('users', e); };
    g.as(USERS.director);
    g.api('master.user', { awayOnly: true, item: { email: USERS.director, away: [{ to: USERS.leader, from: today, until: C().U.addDays(today, 3), reason: '研修' }] } });
    g.as(USERS.admin);
    const dry = g.api('master.transition', { email: USERS.director, kind: 'move', facilityId: f2, dryRun: true });
    assert(dry.preview.some(x => /不在のあいだの確認の任せ/.test(x)), JSON.stringify(dry.preview));
    assert.strictEqual(C().U.parseJson(userRow(USERS.director).away, []).filter(a => !a.ended).length, 1, 'dryRun で変わった');
    g.api('master.transition', { email: USERS.director, kind: 'move', facilityId: f2 });
    const away = C().U.parseJson(userRow(USERS.director).away, []);
    assert(away.length === 1 && away[0].ended === true, JSON.stringify(away));
    assert(/不在のあいだの確認の任せを取り消した/.test(opsText()), '任せを終わりにしたことが操作記録にない');

    // 職員の情報の保存で園を変える（本部・管理者）：異動と同じく、前の園と異動した日を残す（AIに送る前の置き換えが前の園でも続くように）
    t.fresh();
    g.as(USERS.hq);
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f2, classIds: momo } });
    let u = userRow(USERS.staff);
    assert.strictEqual(u.pastFacilityIds, f1);
    assert.strictEqual(String(u.movedAt).slice(0, 10), today);
    // 戻しても、前の園は重ならない
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } });
    u = userRow(USERS.staff);
    assert.deepStrictEqual(Array.from(String(u.pastFacilityIds).split(',')).sort(), [f1, f2].sort());
    // 申請中の人の園（希望）を承認で変えたときは残さない
    g.as('apply@example-hoiku.jp');
    g.api('register.request', { name: '申請 さん', role: 'staff', facilityId: f2 });
    g.as(USERS.admin);
    g.api('master.user', { item: { email: 'apply@example-hoiku.jp', name: '申請 さん', role: 'staff', facilityId: f1, status: 'active' } });
    assert.strictEqual(String(userRow('apply@example-hoiku.jp').pastFacilityIds || ''), '');
  });

  /* ===== 3回目の指摘の直し（WS-B fix3） ===== */

  test('今までの共有を外す（confirm）：250件でも台帳は100行ずつ1回で書き、時間（20秒）を過ぎた分は続き（cursor）で次の呼び出しが当てる（なくさない・2重にしない）', () => {
    t.fresh();
    g.as(USERS.admin);
    const DA = C().DriveApp, root = C().Folders.root();
    const ids = [];
    for (let i = 0; i < 250; i++) {
      const f = root.createFile('リンク_' + i + '.txt', 'x', 'text/plain');
      f.setSharing(DA.Access.ANYONE_WITH_LINK, DA.Permission.VIEW);
      ids.push(f.getId());
    }
    let cursor = '', dry = null, n = 0;
    do { dry = g.api('shares.scan', { dryRun: true, cursor }); cursor = dry.cursor; } while (cursor && n++ < 20);
    assert(dry.done, '調べ終わらない');
    // 台帳を書く回数を数える（1行ずつの insert は使わない）
    const D = C().Db, origMany = D.insertMany, origInsert = D.insert;
    const many = [], single = [];
    D.insertMany = function (table, rows, name) { if (table === 'shares') many.push(rows.length); return origMany.call(this, table, rows, name); };
    D.insert = function (table, obj, name) { if (table === 'shares') single.push(1); return origInsert.call(this, table, obj, name); };
    // 1回のドライブの呼び出しに 250 ミリ秒（リンクを止めるのに1件ずつドライブを呼ぶ）
    g.state.driveCallMs = 250;
    const lockFrom = g.state.lockLog.length;
    try {
      const calls = [];
      let res = null;
      cursor = '';
      n = 0;
      do {
        const t0 = g.now();
        res = g.api('shares.scan', { confirm: true, cursor });
        calls.push({ ms: g.now() - t0, reset: res.result.reset, done: res.done });
        cursor = res.cursor;
      } while (cursor && n++ < 20);
      assert(res.done, '外し終わらない: ' + JSON.stringify(calls));
      assert(calls.length >= 2, '1回の呼び出しで250件をぜんぶ当てた（時間の上限がない）: ' + JSON.stringify(calls));
      // 1回は、歩く20秒と当てる20秒まで（ドライブ1回分のはみ出しはある）
      assert(calls.every(c => c.ms <= 2 * 20000 + 1000), '1回の呼び出しが長すぎる: ' + JSON.stringify(calls));
      assert(calls.slice(0, -1).every(c => !c.done), '続きがあるのに done になった');
      assert.strictEqual(calls.reduce((a, c) => a + c.reset, 0), 250, JSON.stringify(calls));
      assert.strictEqual(single.length, 0, '台帳を1行ずつ書いた');
      assert(many.length > 0 && many.every(x => x <= 100), JSON.stringify(many));
      const locks = g.state.lockLog.slice(lockFrom).filter(l => !l.busy);
      assert(locks.every(l => l.heldMs <= 3000), 'ロックを3秒より長く持った');
    } finally { D.insertMany = origMany; D.insert = origInsert; g.state.driveCallMs = 0; }
    assert(ids.every(id => g.drive.peek(id).sharing.access === 'PRIVATE'), 'リンクの共有が残った');
    const rows = ledger().filter(r => /^リンク_/.test(r.fileName));
    assert.strictEqual(rows.length, 250, '台帳の行の数');
    assert.strictEqual(new Set(rows.map(r => r.fileId)).size, 250, '同じファイルの行が2つある');
    assert(rows.every(r => r.state === 'revoked'), JSON.stringify(rows.filter(r => r.state !== 'revoked').slice(0, 2)));
    // 外し終わったら、外す予定の印は消える（もう一度調べるまで confirm できない）
    throwsCode(() => g.api('shares.scan', { confirm: true }), 'SCAN_FIRST');
  });

  test('スクリプトのプロパティをふくらませない：外す予定は6つ・毎晩の点検の続きは10まで。ほかの管理者の24時間を過ぎた外す予定は、次に調べるときに消す', () => {
    t.fresh();
    const S = C().Shares;
    assert.strictEqual(S.SCAN_SET_PARTS, 6);
    assert.strictEqual(S.WALK_PARTS, 10);
    g.as(USERS.admin);
    g.api('shares.scan', { dryRun: true });
    const k1 = S.scanSetKey(USERS.admin);
    assert(Number(g.state.props[k1 + '_N']) >= 1);
    g.api('master.user', { item: { email: 'kanri3@example-hoiku.jp', name: '管理 三子', role: 'admin', facilityId: '', scope: '*' } });
    days(2);
    g.as('kanri3@example-hoiku.jp');
    g.api('shares.scan', { dryRun: true });
    assert.strictEqual(g.state.props[k1 + '_N'], undefined, 'ほかの管理者の古い外す予定が残った');
    assert(Number(g.state.props[S.scanSetKey('kanri3@example-hoiku.jp') + '_N']) >= 1);
    g.state.now = null;
  });

  test('この人に見える範囲：見られるわけの札（担当クラス・園全体の書類・前のクラス・進級）。records.list と同じ決まり', () => {
    t.fresh();
    g.as(USERS.admin);
    const pv = g.api('access.preview', { email: USERS.staff });
    const reasonsOf = (pred) => pv.rows.filter(pred).reduce((a, r) => a.concat(r.reasons), []);
    // R1 うさぎ組の日誌（担当クラス）・R3 ヒヤリハット（園全体の書類）・R7 ひよこ組の前の年度の日誌（進級）
    assert(reasonsOf(r => r.docType === 'diary' && r.className === 'うさぎ組').indexOf('担当クラス') >= 0, JSON.stringify(pv.rows));
    assert(reasonsOf(r => r.docType === 'incident').indexOf('園全体の書類') >= 0, JSON.stringify(pv.rows));
    assert(reasonsOf(r => r.className === 'ひよこ組').indexOf('進級（前の年度）') >= 0, JSON.stringify(pv.rows));
    assert(pv.rows.every(r => r.reasons.length >= 1), '札のない行がある');
    // 担当クラスを外すと、前のクラス（〜今日まで）
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: risu } });
    const pv2 = g.api('access.preview', { email: USERS.staff });
    const md = (iso) => Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10));
    const u = pv2.rows.find(r => r.docType === 'diary' && r.className === 'うさぎ組');
    assert(u && u.reasons.indexOf('前のクラス（' + md(C().U.today()) + 'まで）') >= 0, JSON.stringify(u));
    // 園長・本部は「自分の園」「担当する園」
    assert(g.api('access.preview', { email: USERS.leader }).rows.filter(r => r.facilityId === f1).every(r => r.reasons.join() === '自分の園'));
    assert(g.api('access.preview', { email: USERS.hqF1 }).rows.every(r => r.reasons.join() === '担当する園'));
  });

  /* ===== 3回目の指摘の直しの見直し（WS-B fix3 の2） ===== */

  test('今までの共有を調べる続き（cursor）は分けて置く：フォルダが多く、フォルダの共有の人が多くても（続きが100KBをこえる）、調べるだけ・外すが続きから進む', () => {
    t.fresh();
    g.as(USERS.admin);
    const S = C().Shares, root = C().Folders.root();
    // 長い名前のフォルダ 90 個に、それぞれ 30 人の共有（続きの位置には、フォルダごとに名前と共有の人が入る）
    const longName = 'クラスだより・行事の写真・保護者への連絡のまとめ'.repeat(6);
    for (let i = 0; i < 90; i++) {
      const fo = root.createFolder(longName + '_' + i);
      for (let j = 0; j < 30; j++) fo.addEditor('folder-share-tantou-' + i + '-' + j + '@example-hoiku.jp');
    }
    // 1回のドライブの呼び出しに 2 秒（1回の scan で歩けるのは 20 秒ぶん＝10回ほど）
    g.state.driveCallMs = 2000;
    const putAll = [];
    try {
      let cursor = '', r = null, n = 0, calls = 0, reported = 0;
      do {
        r = g.api('shares.scan', { dryRun: true, cursor });
        calls++; reported += r.counts.reported;
        cursor = r.cursor;
        if (cursor) {
          // 続きは、1つ 100KB をこえずに分けて置かれている（モックのキャッシュも 100KB をこえると断る）
          const key = Object.keys(g.state.cache.script).find(k => /^share-scan:dry:/.test(k) && !/:p\d+$/.test(k));
          const head = JSON.parse(g.state.cache.script[key].v);
          let bytes = 0;
          for (let p = 0; p < head.parts; p++) bytes += Buffer.byteLength(g.state.cache.script[key + ':p' + p].v, 'utf8');
          putAll.push({ parts: head.parts, bytes });
        }
      } while (cursor && n++ < 40);
      assert(r.done, '調べ終わらない');
      assert(calls >= 3, '1回で調べ終わった（続きを置くところを通らない）: ' + calls);
      assert(putAll.some(x => x.bytes > 100 * 1024 && x.parts >= 2), '100KB をこえる続きを置いていない: ' + JSON.stringify(putAll));
      assert.strictEqual(reported, 90 * 30, 'フォルダの共有の報告の数');
      // 外す（confirm）も同じ続きで進み、報告の行は 2700 行（2重にしない）
      cursor = ''; n = 0; calls = 0;
      do { r = g.api('shares.scan', { confirm: true, cursor }); cursor = r.cursor; calls++; } while (cursor && n++ < 40);
      assert(r.done && calls >= 3, '外し終わらない');
      const rep = ledger().filter(x => x.state === 'reported' && /^folder-share-tantou-/.test(x.email));
      assert.strictEqual(rep.length, 2700);
      assert.strictEqual(new Set(rep.map(x => x.fileId + '|' + x.email)).size, 2700);
    } finally { g.state.driveCallMs = 0; }
    // putWalk / getWalk：分けて置いて、同じものが戻る（絵文字のサロゲートペアも分けない）
    const big = { queue: Array.from({ length: 400 }, (_, i) => ({ id: 'F' + i, top: '😀フォルダ' + '😀'.repeat(i % 7) + longName, inh: ['a' + i + '@example-hoiku.jp'] })), token: '' };
    const pend = [{ fileId: 'x', email: 'y@example-hoiku.jp', action: 'report', fileName: '😀' }];
    assert.strictEqual(S.putWalk('share-scan:test', { cursor: 'c1', by: USERS.admin, walked: false }, big, pend), true);
    const back = JSON.parse(JSON.stringify(S.getWalk('share-scan:test')));
    assert.deepStrictEqual(back.state, big);
    assert.deepStrictEqual(back.pending, pend);
    assert.strictEqual(back.body.cursor, 'c1');
    // 欠けた続き（キャッシュから1つ消えた）は null（「古くなりました」になる）
    delete g.state.cache.script['share-scan:test:p1'];
    assert.strictEqual(S.getWalk('share-scan:test'), null);
    // 分けても入らない（WALK_CACHE_PARTS をこえる）ときは置かずに false
    const chunk = S.WALK_CHUNK;
    S.WALK_CHUNK = 100;
    try { assert.strictEqual(S.putWalk('share-scan:test2', { cursor: 'c2' }, big, []), false); } finally { S.WALK_CHUNK = chunk; }
    assert.strictEqual(S.getWalk('share-scan:test2'), null);
  });

  test('今までの共有を調べる続きを置けないとき：調べるだけは何も変えずに SCAN_TOO_BIG（こわれたエラーにしない）。外すときは、当てなかった分をその場で当てる', () => {
    t.fresh();
    g.as(USERS.admin);
    const S = C().Shares, DA = C().DriveApp, root = C().Folders.root();
    for (let i = 0; i < 30; i++) root.createFile('置けない_' + i + '.txt', 'x', 'text/plain').setSharing(DA.Access.ANYONE_WITH_LINK, DA.Permission.VIEW);
    const origPut = S.putWalk, origStep = S.STEP_MS;
    try {
      // 調べるだけ：1回で歩き終わらず（20秒→0秒）、続きも置けない
      S.putWalk = () => false;
      S.STEP_MS = 0;
      const before = JSON.stringify(g.state.props);
      const e = throwsCode(() => g.api('shares.scan', { dryRun: true }), 'SCAN_TOO_BIG');
      assert(/もう一度はじめから/.test(e.message), e.message);
      assert.strictEqual(JSON.stringify(g.state.props), before, '調べるだけなのに、スクリプトのプロパティが変わった');
      // 外す：歩き終わったが、時間内に当てきれず（当てる時間 0 秒）、のこりの続きを置けない → その場で当てる（なくさない）
      S.putWalk = origPut;
      S.STEP_MS = origStep;
      let cursor = '', r = null, n = 0;
      do { r = g.api('shares.scan', { dryRun: true, cursor }); cursor = r.cursor; } while (cursor && n++ < 10);
      assert.strictEqual(r.counts.toRevoke, 30);
      S.putWalk = () => false;
      const origApply = S.apply;
      let first = true;
      S.apply = function (items, ctx, budgetMs) { if (first) { first = false; return origApply.call(this, items, ctx, 0); } return origApply.call(this, items, ctx, budgetMs); };
      try { r = g.api('shares.scan', { confirm: true }); } finally { S.apply = origApply; }
      assert(r.done && !r.cursor, JSON.stringify({ done: r.done, cursor: r.cursor }));
      assert.strictEqual(r.result.reset, 30, JSON.stringify(r.result));
      assert.strictEqual(ledger().filter(x => /^置けない_/.test(x.fileName) && x.state === 'revoked').length, 30);
    } finally { S.putWalk = origPut; S.STEP_MS = origStep; }
  });

  test('止める・退職の確かめ：フォルダ・データのスプレッドシートの共有（報告だけ。アプリは外さない）が残っていれば知らせ、/shares にも「止めた職員のフォルダの共有」を出す', () => {
    t.fresh();
    installJobs();
    const root = C().Folders.root();
    root.addEditor(USERS.leader);
    nightly();
    g.as(USERS.admin);
    assert.deepStrictEqual(g.api('shares.list', { email: USERS.leader }).items.map(x => x.kind + ':' + x.state), ['folder:reported']);
    const dry = g.api('master.transition', { email: USERS.leader, kind: 'stop', dryRun: true });
    assert.strictEqual(dry.folderShares, 1);
    assert(dry.preview.some(x => /フォルダかデータのスプレッドシートの共有が 1件/.test(x) && /ドライブで外して/.test(x)), JSON.stringify(dry.preview));
    // 園長には「管理者に外してもらってください」
    g.as(USERS.director);
    const dry2 = g.api('master.transition', { email: USERS.leader, kind: 'leave', dryRun: true });
    assert(dry2.preview.some(x => /管理者にドライブで外してもらって/.test(x)), JSON.stringify(dry2.preview));
    // 異動でも知らせる。再開では出さない
    g.as(USERS.admin);
    assert(g.api('master.transition', { email: USERS.leader, kind: 'move', facilityId: f2, classIds: '', dryRun: true }).preview.some(x => /フォルダかデータのスプレッドシート/.test(x)));
    assert.strictEqual(g.api('shares.list', {}).counts.stoppedReported, 0);
    g.api('master.transition', { email: USERS.leader, kind: 'stop' });
    assert.strictEqual(g.api('shares.list', {}).counts.stoppedReported, 1, '止めた職員のフォルダの共有を数えていない');
    assert(peekShares(root.getId()).some(x => x.email === USERS.leader), 'フォルダの共有はアプリでは外さない（spec 1.4）');
    assert(!g.api('master.transition', { email: USERS.leader, kind: 'resume', dryRun: true }).preview.some(x => /フォルダかデータのスプレッドシート/.test(x)));
  });

  test('毎晩の自動処理：期間の終わった「不在のあいだ確認を任せる」に終わった印をつける（WS-A の Approval.expireAway。操作記録に1回）', () => {
    t.fresh();
    installJobs();
    const X = C();
    const today = X.U.today();
    const y = new Date(today + 'T00:00:00Z'); y.setUTCDate(y.getUTCDate() - 2);
    const past = y.toISOString().slice(0, 10);
    X.Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: past, until: past, reason: '研修' }] });
    X.Db.reset();
    nightly();
    X.Db.reset();
    const away = X.Db.get('users', USERS.director).away;
    assert(Array.isArray(away) && away[0] && away[0].ended === true, '毎晩の自動処理で任せが終わらない: ' + JSON.stringify(away));
    const st = g.api('jobs.status', {});
    assert(/終えた確認の任せ 1件/.test(opsText()), '毎晩の自動処理の操作記録に、終えた任せの数がない');
    assert(st, 'jobs.status');
  });

  test('変更の記録から職員の状態・担当クラスを元に戻す：手続きと同じく共有を見直し（止めたら外す）、操作記録に残し、担当クラスの移り変わり（前に担当したクラス）も職員の情報の保存と同じ', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.staff, kind: 'stop', note: 'テスト' });
    g.api('master.transition', { email: USERS.staff, kind: 'resume' });
    const { url } = r1Pdf();   // 再開したあとに保管・共有した PDF
    assert(peekShares(url).some(x => x.email === USERS.staff), '準備：共有がない');
    g.as(USERS.admin);
    const hist = g.api('history.list', { entity: 'users', id: USERS.staff });
    const resume = hist.find(h => h.items.some(i => i.key === 'status' && /停止/.test(String(i.before))));
    assert(resume, '再開の変更の記録がない: ' + JSON.stringify(hist.map(h => h.items.map(i => [i.key, i.before, i.after]))));
    g.api('history.restore', { historyId: resume.id, part: resume.part, keys: ['status'] });
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', USERS.staff).status), 'stopped');
    assert(!peekShares(url).some(x => x.email === USERS.staff), '元に戻して止めたのに、ドライブの共有が残った');
    assert(/利用の停止（変更の記録から元に戻す）/.test(opsText()), '操作記録に残らない');
    // 担当クラス：園長がうさぎ組 → りす組にして、元に戻す → りす組は「前に担当したクラス」に残る
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.staff, kind: 'resume' });
    const u0 = g.api('master.load', {}).users.find(u => u.email === USERS.staff);
    g.as(USERS.director);
    g.api('master.user', { item: Object.assign({}, u0, { classIds: risu, status: undefined }) });
    const h2 = g.api('history.list', { entity: 'users', id: USERS.staff }).find(h => h.items.some(i => i.key === 'classIds'));
    g.api('history.restore', { historyId: h2.id, part: h2.part, keys: ['classIds'] });
    C().Db.reset();
    const u1 = C().Db.get('users', USERS.staff);
    assert.strictEqual(u1.classIds, usagi);
    // 職員の情報の保存と同じ決まり（Master.classHistory）：戻したクラスに始めた日の印。今日足して今日外したりす組は残さない
    assert((u1.pastClasses || []).some(pc => pc.classId === usagi && pc.since === C().U.today()), '元に戻したクラスに始めた日の印がない: ' + JSON.stringify(u1.pastClasses));
    assert(!(u1.pastClasses || []).some(pc => pc.classId === risu), JSON.stringify(u1.pastClasses));
  });

  test('変更の記録から職員の項目を元に戻す：職員の情報の保存と同じ決まり（自分の役割・状態は変えない・ほかの園のクラスに戻さない・役割を戻したら任せと利用記録の確認を外す）', () => {
    t.fresh();
    const hist = (email, key) => g.api('history.list', { entity: 'users', id: email }).find(h => h.items.some(i => i.key === key));
    const restore = (h, keys) => g.api('history.restore', { historyId: h.id, part: h.part, keys });
    const load = (email) => g.api('master.load', {}).users.find(u => u.email === email);
    // 1. 自分の役割：管理者 → 本部 → 管理者 にされた管理者が、自分の行を「本部」に戻すことはできない
    g.as(USERS.admin);
    g.api('master.user', { item: Object.assign({}, load(USERS.itAdmin), { role: 'hq' }) });
    g.api('master.user', { item: Object.assign({}, load(USERS.itAdmin), { role: 'admin' }) });
    g.as(USERS.itAdmin);
    const hRole = g.api('history.list', { entity: 'users', id: USERS.itAdmin }).find(h => h.items.some(i => i.key === 'role' && /本部/.test(String(i.before))));
    assert(hRole, '準備：役割の変更の記録がない');
    throwsCode(() => restore(hRole, ['role']), 'FORBIDDEN');
    C().Db.reset();
    assert.strictEqual(C().Auth.roleKey(C().Db.get('users', USERS.itAdmin).role), 'admin');
    // 2. ほかの園のクラスに戻さない：うさぎ組 → りす組 にしたあと、ひまわりこども園へ異動した保育者の「うさぎ組」は戻せない
    g.as(USERS.director);
    g.api('master.user', { item: Object.assign({}, load(USERS.staff), { classIds: risu, status: undefined }) });
    const hCls = hist(USERS.staff, 'classIds');
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: momo });
    assert.throws(() => restore(hCls, ['classIds']), /担当クラスは、その人が所属する園のクラスから選んでください/);
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.staff).classIds, momo);
    // 3. 役割を保育者に戻す：不在のあいだの任せは終わり、利用記録の確認も外す（園長のときに付けたもの）
    g.api('master.user', { item: Object.assign({}, load(USERS.staffAll), { role: 'director' }) });
    const hDir = g.api('history.list', { entity: 'users', id: USERS.staffAll }).find(h => h.items.some(i => i.key === 'role' && /保育者/.test(String(i.before))));
    assert(hDir, '準備：保育者 → 園長 の変更の記録がない');
    const today = C().U.today();
    g.api('master.user', { item: Object.assign({}, load(USERS.staffAll), { auditor: true, away: [{ to: USERS.leader, from: today, until: C().U.addDays(today, 3), reason: '研修' }] }) });
    C().Db.reset();
    assert(C().U.bool(C().Db.get('users', USERS.staffAll).auditor), '準備：利用記録の確認が付かない');
    restore(hDir, ['role']);
    C().Db.reset();
    const u = C().Db.get('users', USERS.staffAll);
    assert.strictEqual(C().Auth.roleKey(u.role), 'staff');
    assert.strictEqual(C().U.bool(u.auditor), false, '保育者に戻したのに利用記録の確認が残った');
    const away = C().U.parseJson(u.away, []);
    assert(away.length === 1 && away[0].ended === true, '保育者に戻したのに不在の任せが残った: ' + JSON.stringify(away));
    assert(/利用記録の確認を外す（役割を元に戻した）/.test(opsText()), '操作記録に残らない');
  });

  test('自動で保管したPDF：作った人が今もその記録を見られるときだけ、作った人に共有する（異動したあとに確認された書類は共有しない）', () => {
    t.fresh();
    g.as(USERS.admin);
    g.api('settings.save', { values: { autoPdf: 'TRUE' } });
    g.as(USERS.staff);
    const d = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: t.fullDiary({ date: '2026-10-14' }) });
    g.as(USERS.admin);
    g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: momo });
    g.as(USERS.leader);
    const ap = g.api('records.status', { id: d.id, action: 'approve', version: g.api('records.get', { id: d.id }).version });
    assert(ap.autoPdf && ap.autoPdf.url, '自動で保管されない: ' + JSON.stringify(ap.autoPdf));
    assert(peekShares(ap.autoPdf.url).some(x => x.email === USERS.leader), '確認した人に共有されない');
    assert(!peekShares(ap.autoPdf.url).some(x => x.email === USERS.staff), '見られなくなった作った人に共有した');
    // 見られる作った人には共有する
    g.as(USERS.staffAll);
    const e = g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, submit: true, content: t.fullDiary({ date: '2026-10-15' }) });
    g.as(USERS.leader);
    const ap2 = g.api('records.status', { id: e.id, action: 'approve', version: g.api('records.get', { id: e.id }).version });
    assert(ap2.autoPdf && ap2.autoPdf.url, '自動で保管されない（2）');
    assert(peekShares(ap2.autoPdf.url).some(x => x.email === USERS.staffAll), '見られる作った人に共有しない');
  });

  test('編集用のドキュメント：30日の共有が切れたあと「保存したドキュメントを開く」と、コピーを作った人には編集で共有し直す（ほかの人は閲覧）', () => {
    t.fresh();
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: '2026-10-16' }) });
    const gd = g.api('export.record', { id: r.id, format: 'gdoc' });
    installJobs();
    days(31);
    nightly();
    assert(!peekShares(gd.url).some(x => x.email === USERS.staff), '準備：30日の共有が外れていない');
    g.as(USERS.staff);
    g.api('export.open', { id: r.id, kind: 'doc' });
    const mine = peekShares(gd.url).find(x => x.email === USERS.staff);
    assert(mine && mine.role === 'writer', 'コピーを作った人に編集で共有し直さない: ' + JSON.stringify(mine));
    g.as(USERS.leader);
    g.api('export.open', { id: r.id, kind: 'doc' });
    assert.strictEqual(peekShares(gd.url).find(x => x.email === USERS.leader).role, 'reader');
  });

  test('前の版の共有（台帳にない）：止める・退職では「今までの共有を調べる」の前でも、その人の記録のファイルの共有をドライブで探して外す（件数・お知らせにも入る）', () => {
    t.fresh();
    const D = C().Drive;
    const { url, fid } = r1Pdf();   // 保育者が保管した R1 のPDF（台帳つき）
    // v5 のころの共有（台帳にない）：主任へ閲覧・園長へ編集。アプリの記録と結びつかない持ち主のファイルにも主任へ共有
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.leader }, fid, { sendNotificationEmail: false });
    D.Permissions.create({ role: 'writer', type: 'user', emailAddress: USERS.director }, fid, { sendNotificationEmail: false });
    const other = C().DriveApp.createFile('持ち主の別のファイル.txt', 'x', 'text/plain');
    D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.leader }, other.getId(), { sendNotificationEmail: false });
    assert.strictEqual(rowsOf(USERS.leader).length, 0, '準備：主任の共有が台帳にある');
    g.as(USERS.admin);
    // 退職の日が先：まだ使える（記録も見られる）ので外さない
    const later = g.api('master.transition', { email: USERS.leader, kind: 'leave', leftAt: C().U.addDays(C().U.today(), 10), dryRun: true });
    assert.strictEqual(later.shares, 0, JSON.stringify(later));
    // 止める：前の版の共有も数えて、知らせる
    const dry = g.api('master.transition', { email: USERS.leader, kind: 'stop', dryRun: true });
    assert.strictEqual(dry.shares, 1, JSON.stringify(dry));
    assert.strictEqual(dry.legacyShares, 1);
    assert.strictEqual(dry.preview[0], '利用を止めると、この人に共有していたドライブのファイル（1件）も見られなくなります。');
    assert(dry.preview.some(x => /今までの共有を調べる」がまだです。この人に前の版で共有した記録のファイルは、この手続きで外します/.test(x)), JSON.stringify(dry.preview));
    assert(peekShares(url).some(x => x.email === USERS.leader), '確かめるだけで外した');
    const res = g.api('master.transition', { email: USERS.leader, kind: 'stop', note: '休職' });
    assert.strictEqual(res.revoked, 1, JSON.stringify(res));
    assert(/共有していたファイル 1件の共有を外しました/.test(res.toast), res.toast);
    assert(!peekShares(url).some(x => x.email === USERS.leader), '前の版の共有が残った');
    assert(peekShares(other.getId()).some(x => x.email === USERS.leader), 'アプリの記録と結びつかない持ち主のファイルの共有まで外した');
    assert(peekShares(url).some(x => x.email === USERS.staff), 'ほかの人の共有まで外した');
    const row = rowsOf(USERS.leader, fid)[0];
    assert(row && row.kind === 'legacy' && row.state === 'revoked' && row.revokeReason === '利用の停止' && row.recordId === R.R1, JSON.stringify(row));
    assert(/台帳を作る前の共有/.test(opsText()), '操作記録に残らない');
    // 職員の情報の保存で管理者が止めたときも同じ（園長の前の版の編集の共有）
    const u = g.api('master.load', {}).users.find(x => x.email === USERS.director);
    g.api('master.user', { item: Object.assign({}, u, { status: 'stopped' }) });
    assert(!peekShares(url).some(x => x.email === USERS.director), '職員の情報の保存で止めても、前の版の共有が残った');
    // ドライブで調べられないとき：外れないことがあると知らせる（0件だけを見て、もう見られないと思わないように）
    const orig = D.Files.list;
    D.Files.list = () => { throw new Error('Rate Limit Exceeded'); };
    try {
      const d2 = g.api('master.transition', { email: USERS.staffAll, kind: 'stop', dryRun: true });
      assert(d2.preview.some(x => /ドライブで前の版の共有を調べられなかったので、前の版のときに共有したファイルは、この手続きでは外れないことがあります/.test(x)), JSON.stringify(d2.preview));
    } finally { D.Files.list = orig; }
  });

  test('前の版の共有：フォルダから受けついだ共有はファイルの共有として外さない（フォルダの共有は報告だけ）。調べたあとは「まだです」の知らせを出さない', () => {
    t.fresh();
    const { url } = r1Pdf();
    const root = C().Folders.root();
    root.addViewer(USERS.staffAll);   // フォルダの共有（ファイルは受けつぐ）
    g.as(USERS.admin);
    const dry = g.api('master.transition', { email: USERS.staffAll, kind: 'stop', dryRun: true });
    assert.strictEqual(dry.legacyShares, 0, '受けついだ共有をファイルの共有として数えた');
    g.api('master.transition', { email: USERS.staffAll, kind: 'stop' });
    assert(peekShares(url).some(x => x.email === USERS.staffAll), 'フォルダから受けついだ共有をファイルで外そうとした');
    assert(!rowsOf(USERS.staffAll).some(r => r.state === 'error'), '外せない行ができた: ' + JSON.stringify(rowsOf(USERS.staffAll)));
  });

  test('「止めた職員に残っている共有をすべて外す」の相手は台帳ぜんぶから（一覧の500件の外にある、止めた職員の古い共有も入る）', () => {
    t.fresh();
    const X = C();
    const rows = [];
    for (let i = 0; i < 520; i++) rows.push({ id: 'SH-new-' + i, fileId: 'file-new-' + i, fileName: 'new' + i, kind: 'open', email: USERS.leader, role: 'reader', grantedAt: '2026-12-01 10:' + String(i % 60).padStart(2, '0'), state: 'active' });
    rows.push({ id: 'SH-old-1', fileId: 'file-old-1', fileName: 'old', kind: 'open', email: USERS.staff2, role: 'reader', grantedAt: '2025-01-01 09:00', state: 'active' });
    X.Db.insertMany('shares', rows);
    X.Db.update('users', USERS.staff2, { status: X.USER_STATUS.stopped });
    X.Db.reset();
    g.as(USERS.admin);
    const list = g.api('shares.list', { state: 'live' });
    assert.strictEqual(list.items.length, 500);
    assert(!list.items.some(x => x.email === USERS.staff2), '準備：古い共有が一覧に入っている');
    assert(list.counts.stoppedUsers >= 1);
    assert.deepStrictEqual(Array.from(list.stoppedEmails), [USERS.staff2]);
  });
  /* ---------- 見直し1・G2：外せなかった共有 ---------- */

  /** Drive.Permissions.remove を、決まった回数だけエラーにする（msg：エラーの文） */
  const failRemove = (times, msg) => {
    const P = C().Drive.Permissions;
    const real = P.remove;
    let left = times;
    Object.defineProperty(P, 'remove', { configurable: true, writable: true, value: function () {
      if (left > 0) { left--; const e = new Error(msg || 'API call to drive.permissions.delete failed with error: Internal Error'); throw e; }
      return real.apply(this, arguments);
    } });
    return () => Object.defineProperty(P, 'remove', { configurable: true, writable: true, value: real });
  };

  test('外せなかった共有（ドライブの一時的なエラー）は「外す順番待ち」に戻り、毎晩の自動処理がもう一度外す。止めたときの知らせは「外せなかったもの 1件」（「共有していたファイルはありませんでした」と言わない）', () => {
    t.fresh();
    g.state.driveRefuseExpiry = true;   // 期限つき共有を断るドライブ（ドライブの期限では外れない）
    try {
      installJobs();
      const { url, fid } = r1Pdf();
      const undo = failRemove(1);
      let res;
      try {
        g.as(USERS.admin);
        res = g.api('master.transition', { email: USERS.staff, kind: 'stop' });
      } finally { undo(); }
      assert.strictEqual(res.failed, 1, JSON.stringify(res));
      assert(res.toast.indexOf('この人に共有していたファイルはありませんでした') < 0, '外せなかったのに「ありませんでした」：' + res.toast);
      assert(/外せなかったものが 1件あります/.test(res.toast), res.toast);
      const row = rowsOf(USERS.staff, fid)[0];
      assert.strictEqual(row.state, 'revoking', '一時的なエラーで外す順番待ちにならない：' + row.state);
      assert.strictEqual(Number(row.tries), 1);
      assert(/Internal Error/.test(row.error));
      assert(peekShares(url).some(x => x.email === USERS.staff), '準備：ドライブに共有が残っていない');
      // /shares：止めた職員に残っている共有として数える
      const l = g.api('shares.list', {});
      assert(l.counts.stoppedUsers >= 1 && Array.from(l.stoppedEmails).indexOf(USERS.staff) >= 0, JSON.stringify(l.counts));
      days(1);
      nightly();
      assert.strictEqual(rowsOf(USERS.staff, fid)[0].state, 'revoked', '毎晩の自動処理がもう一度外さない');
      assert(!peekShares(url).some(x => x.email === USERS.staff), 'ドライブに共有が残った');
      // 画面：外せなかったときはシートで知らせる（手続きの画面も /shares・設定も同じ ShareSteps.tell。見直し2・G2 でまとめた。
      // のこりを shares.step で外すあいだに外せなかったときも、最後の数でシートにする：e2e access.js の 8b）
      const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'js_manage.html'), 'utf8');
      assert(/ShareSteps\.tell\(toast, failed\)/.test(src), '手続きの画面が外せなかった数を出さない');
      assert(/tell\(text, failed\) \{[\s\S]{0,200}ドライブの共有を外せなかったものがあります/.test(src), '外せなかったときのシートがない');
    } finally { g.state.driveRefuseExpiry = false; }
  });

  test('止めたときに外しきれなかった共有を shares.step で外すあいだに外せなかったもの：shares.step は stuck（外せなかったまま残っている数）と知らせの文を返す。もう一度外せたら 0（見直し2・G2）', () => {
    t.fresh();
    g.state.driveRefuseExpiry = true;
    try {
      const a = r1Pdf();
      g.as(USERS.staff);
      const b = g.api('export.record', { id: R.R6, format: 'drive' });
      const fb = fileIdOf(b.url);
      // 止める手続きの時間（20秒）が先に切れて、1件も外せなかった（200件の共有を持つ人を止めたとき）
      const real = C().Shares.STEP_MS;
      let res;
      try { C().Shares.STEP_MS = 0; g.as(USERS.admin); res = g.api('master.transition', { email: USERS.staff, kind: 'stop' }); }
      finally { C().Shares.STEP_MS = real; }
      assert.strictEqual(res.revoked, 0, JSON.stringify(res));
      assert(res.remaining >= 2, JSON.stringify(res));
      assert.strictEqual(res.failed, 0);
      assert.strictEqual(res.failedText, '');
      // 画面が続けて呼ぶ shares.step で、ドライブが1件だけエラーを返す
      let undo = failRemove(1);
      let st;
      try { st = g.api('shares.step', { email: USERS.staff }); } finally { undo(); }
      assert.strictEqual(st.failed, 1, JSON.stringify(st));
      assert.strictEqual(st.remaining, 0);
      assert.strictEqual(st.stuck, 1, '外せなかったまま残っている共有を数えない：' + JSON.stringify(st));
      assert(/ドライブの共有を外せなかったものが 1件あります/.test(st.failedText), st.failedText);
      // 外せなかったものは「外す順番待ち」のまま（毎晩もう一度外す）。もう一度 shares.step で外せたら stuck は 0・知らせの文は空
      const left = rowsOf(USERS.staff).filter(r => r.state === 'revoking');
      assert.strictEqual(left.length, 1);
      const st2 = g.api('shares.step', { email: USERS.staff });
      assert.strictEqual(st2.done, 1);
      assert.strictEqual(st2.stuck, 0);
      assert.strictEqual(st2.failedText, '');
      assert(!peekShares(a.url).some(x => x.email === USERS.staff) && !peekShares(b.url).some(x => x.email === USERS.staff));
      // 外せないエラー（error）も、外せなかったまま残っている数に入る（その人の分だけ）
      g.as(USERS.admin);
      g.api('master.transition', { email: USERS.staff, kind: 'resume' });
      const c = r1Pdf();
      try { C().Shares.STEP_MS = 0; g.as(USERS.admin); res = g.api('master.transition', { email: USERS.staff, kind: 'stop' }); }
      finally { C().Shares.STEP_MS = real; }
      undo = failRemove(1, 'The permission cannot be deleted because it is inherited (cannotDeletePermission)');
      try { st = g.api('shares.step', { email: USERS.staff }); } finally { undo(); }
      assert.strictEqual(st.stuck, 1, JSON.stringify(st));
      assert.strictEqual(rowsOf(USERS.staff, c.fid).find(r => r.state !== 'revoked').state, 'error');
      assert.strictEqual(g.api('shares.step', { email: USERS.leader }).stuck, 0, 'ほかの人の外せなかった共有を数えた');
      void fb;
    } finally { g.state.driveRefuseExpiry = false; }
  });

  test('外せないエラー（受けついだ共有など）と、5回続けて外せなかった共有は「外せなかった」：/shares の札（外せなかった共有・止めた職員に残っている共有）に出て、「もう一度外す」で外せる', () => {
    t.fresh();
    g.state.driveRefuseExpiry = true;
    try {
      installJobs();
      const { url, fid } = r1Pdf();
      // 5回続けて一時的なエラー → 毎晩もう一度外し、5回めで error
      let undo = failRemove(5);
      try {
        g.as(USERS.admin);
        g.api('master.transition', { email: USERS.staff, kind: 'stop' });
        for (let i = 0; i < 4; i++) { days(1); nightly(); }
      } finally { undo(); }
      let row = rowsOf(USERS.staff, fid)[0];
      assert.strictEqual(row.state, 'error', '5回めで error にならない：' + row.state + ' ' + row.tries);
      assert.strictEqual(Number(row.tries), 5);
      days(1); nightly();
      assert.strictEqual(rowsOf(USERS.staff, fid)[0].state, 'error', 'error の共有を毎晩くりかえし外そうとした');
      g.as(USERS.admin);
      let l = g.api('shares.list', {});
      assert.strictEqual(l.counts.errors, 1);
      assert(l.counts.stoppedUsers >= 1, '外せなかった共有を「止めた職員に残っている共有」に数えない');
      assert(g.api('shares.list', { state: 'live' }).items.some(x => x.id === row.id), '「開ける」の一覧に出ない');
      // 「もう一度外す」（外せなかった共有をすべて）
      const r = g.api('shares.revoke', { errors: true });
      assert.strictEqual(r.done, 1, JSON.stringify(r));
      assert(!peekShares(url).some(x => x.email === USERS.staff));
      l = g.api('shares.list', {});
      assert.strictEqual(l.counts.errors, 0);
      // 外せないとわかっているエラーは、1回めから error（毎晩くりかえさない）
      g.as(USERS.admin);
      g.api('master.transition', { email: USERS.staff, kind: 'resume' });
      const p2 = r1Pdf();
      undo = failRemove(1, 'The permission cannot be deleted because it is inherited (cannotDeletePermission)');
      try {
        g.as(USERS.admin);
        const res = g.api('master.transition', { email: USERS.staff, kind: 'stop' });
        assert.strictEqual(res.failed, 1);
      } finally { undo(); }
      row = rowsOf(USERS.staff, p2.fid).find(x => x.state !== 'revoked');
      assert(row && row.state === 'error', '外せないエラーが error にならない：' + JSON.stringify(rowsOf(USERS.staff, p2.fid).map(x => x.state)));
      // 画面：札と「もう一度外す」
      const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'js_admin.html'), 'utf8');
      assert(/id="sh-errors"/.test(src) && /shares\.revoke', \{ errors: true \}/.test(src), '/shares に外せなかった共有の札・ボタンがない');
    } finally { g.state.driveRefuseExpiry = false; }
  });
};

