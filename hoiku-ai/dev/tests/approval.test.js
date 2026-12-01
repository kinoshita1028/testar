/**
 * 確認（承認）のテスト — 担当：WS-A（spec 6.4.1〜6.4.4：承認の決まり・封印と確認印・提出前の確かめ・計画と振り返り）
 *
 * このファイルは、お試しデータ（R1〜R8・USERS）を入れた直後の状態から始まります。
 * 使える道具：t.test, t.assert, t.g, t.USERS, t.f1/f2/f3, t.usagi/risu/hiyoko, t.R（R1〜R8 の記録ID）,
 *   t.fullDiary, t.fullContent, t.asUser, t.throwsCode, t.tryCode, t.snapshotState/restoreState, t.fresh（dev/tests/helpers.js）
 * モック：g.state.lockBusy・onLock・lockLog・failAfter・mailQuota・io（dev/gas-mock.js の説明）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, f1, usagi, R, fullDiary } = t;

  test('お試しデータ：確認した書類は、作った人とは別の人が確認している', () => {
    g.context.Db.reset();
    const rows = g.context.Db.all('records').filter(r => r.status === 'approved');
    assert(rows.length >= 6, '確認した書類が少ない');
    rows.forEach(r => (r.approvals || []).filter(a => a.type === 'approve').forEach(a => assert.notStrictEqual(a.email, r.createdBy, r.title + ' を作った人が自分で確認している')));
    assert.strictEqual(g.context.Db.get('records', R.R2).status, 'draft', 'R2 は主任の下書き（提出は WS-A のテストで）');
  });

  // spec 6.2：test-server.js から移したもの。いまは「下書きに戻り、再提出が必要」。
  // WS-A：確認済みの内容を直す保存は REOPEN_REQUIRED、records.reopen（理由が必要）で開き直す動きに書きかえる
  test('確認したあとに直したとき（今の動き：下書きに戻り、再提出が必要）', () => {
    g.as(USERS.staff);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content: fullDiary({ date: '2026-11-03' }) });
    g.as(USERS.director);
    const ap = g.api('records.status', { id: r.id, action: 'approve', comment: 'OK' });
    assert.strictEqual(ap.status, 'approved');
    g.as(USERS.staff);
    const ed = g.api('records.save', { id: r.id, docType: 'diary', content: Object.assign({}, ap.content, { children: '直した' }) });
    assert.strictEqual(ed.status, 'draft');
    assert.strictEqual(ed.reopened, true);
  });
};
