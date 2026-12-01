/**
 * ドライブの共有のテスト — 担当：WS-B（spec 6.4.8）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 * ドライブのモック（dev/gas-mock-drive.js）：Drive.Permissions.create / list / get / remove / update（同じ人の共有のIDはどのファイルでも同じ）、
 * g.state.driveRefuseExpiry（期限つき共有を断る）、g.state.driveLog（ロックの中で呼んだか inLock）、g.state.driveCallMs、
 * File / Folder の removeViewer・removeEditor・getViewers・getEditors・setSharing・setShareableByEditors・setDescription、
 * Drive.Files.list（q と fields）、ゴミ箱（setTrashed）と完全に消す（Drive.Files.remove）のちがい。t.peekShares(urlかID) で見られる人の一覧
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, R, peekShares } = t;

  test('今の共有（Shares.grant）：保存したPDFを開いた人に閲覧で共有され、共有のIDは人ごとに同じ', () => {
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
    const D = g.context.Drive, DA = g.context.DriveApp;
    const f = DA.createFile('共有のテスト.txt', 'x', 'text/plain');
    const in7 = new Date(g.now() + 7 * 86400000).toISOString();
    const p = D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.staff, expirationTime: in7 }, f.getId(), { sendNotificationEmail: false, fields: 'id,expirationTime' });
    assert.strictEqual(p.expirationTime, in7);
    g.state.driveRefuseExpiry = true;
    assert.throws(() => D.Permissions.create({ role: 'reader', type: 'user', emailAddress: USERS.leader, expirationTime: in7 }, f.getId()), /Expiration dates cannot be set/);
    g.state.driveRefuseExpiry = false;
    // 期限が来ると自動で外れる（時計を進める）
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
};
