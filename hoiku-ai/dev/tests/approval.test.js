/**
 * 確認（承認）のテスト — 担当：WS-A（spec 6.4.1〜6.4.4：承認の決まり・封印と確認印・提出前の確かめ・計画と振り返り）
 *
 * このファイルは、お試しデータ（R1〜R8・USERS）を入れた直後の状態から始まります。
 * 使える道具：t.test, t.assert, t.g, t.USERS, t.f1/f2/f3, t.usagi/risu/hiyoko, t.R（R1〜R8 の記録ID）,
 *   t.fullDiary, t.fullContent, t.asUser, t.throwsCode, t.tryCode, t.snapshotState/restoreState, t.fresh（dev/tests/helpers.js）
 * モック：g.state.lockBusy・onLock・lockLog・failAfter・mailQuota・io（dev/gas-mock.js の説明）
 *
 * どのテストも t.fresh()（お試しデータの直後）から始め、日付は1件ずつ変える（同じクラス・同じ日の2つ目の日誌にしないため）。
 * まだのもの（WS-A の次の段）：6.4.2 の封印・確認した版・印刷と書き出し、6.4.4 計画と振り返り
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, f1, f3, usagi, R, fullDiary, fullContent, throwsCode, tryCode } = t;
  const C = () => g.context;

  let seq = 0;
  /** 1件ずつちがう日付（2026年の春〜秋） */
  const uniqDate = () => { seq++; const m = 3 + Math.floor(seq / 27); return '2026-' + String(m).padStart(2, '0') + '-' + String(1 + (seq % 27)).padStart(2, '0'); };
  const as = (who) => g.as(USERS[who] || who);
  const get = (id) => g.api('records.get', { id });
  /** その人で作る（submit: true なら提出も） */
  const make = (who, docType, over, extra) => {
    as(who);
    const dt = C().DOC_TYPES[docType];
    const date = uniqDate();
    const content = fullContent(docType, Object.assign({ [dt.dateKey]: docType === 'incident' ? date + 'T10:15' : docType === 'monthly' ? date.slice(0, 7) : date }, over || {}));
    return g.api('records.save', Object.assign({ docType, facilityId: f1, classId: dt.perClass ? usagi : '', content }, extra || {}));
  };
  const submitNew = (who, docType, over, extra) => make(who, docType, over, Object.assign({ submit: true }, extra || {}));
  /** その人が開いて、開いた版で確認する */
  const approve = (who, id, extra) => { as(who); const v = get(id).version; return g.api('records.status', Object.assign({ id, action: 'approve', version: v }, extra || {})); };
  const setting = (values) => { const keep = g.state.user; as('admin'); g.api('settings.save', { values }); g.as(keep); };
  const mailsSince = (n) => g.state.mails.slice(n);

  /* ===================== 6.4.1 承認の決まり ===================== */

  test('お試しデータ：確認した書類は、作った人とは別の人が確認している', () => {
    t.fresh();
    C().Db.reset();
    const rows = C().Db.all('records').filter(r => r.status === 'approved');
    assert(rows.length >= 6, '確認した書類が少ない');
    rows.forEach(r => (r.approvals || []).filter(a => a.type === 'approve').forEach(a => assert.notStrictEqual(a.email, r.createdBy, r.title + ' を作った人が自分で確認している')));
    rows.forEach(r => assert.strictEqual(r.approvedVersion, r.version, r.title + ' の確認した版'));
    assert.strictEqual(C().Db.get('records', R.R2).status, 'draft', 'R2 は主任の下書き');
  });

  test('状態の決まり：確認済みに提出・取り消し、下書きに確認・差し戻し、提出中の作った人の削除は INVALID_STATE', () => {
    t.fresh();
    const a = submitNew('staff', 'diary');
    assert.strictEqual(a.status, 'submitted');
    assert.strictEqual(a.cycle, 1);
    assert.strictEqual(approve('director', a.id).status, 'approved');
    as('staff');
    throwsCode(() => g.api('records.status', { id: a.id, action: 'submit' }), 'INVALID_STATE');
    throwsCode(() => g.api('records.status', { id: a.id, action: 'withdraw' }), 'INVALID_STATE');
    const d = make('staff', 'diary');
    as('leader');
    throwsCode(() => g.api('records.status', { id: d.id, action: 'approve', version: d.version }), 'INVALID_STATE');
    throwsCode(() => g.api('records.status', { id: d.id, action: 'return', version: d.version, comment: '理由です' }), 'INVALID_STATE');
    const s = submitNew('staff', 'diary');
    const e = throwsCode(() => g.api('records.delete', { id: s.id }), 'INVALID_STATE');
    assert(/提出を取り消す/.test(e.message), e.message);
    // 同じ人の提出のやり直しは already:true（通信のやり直し）
    assert.strictEqual(g.api('records.status', { id: s.id, action: 'submit' }).already, true);
    assert.strictEqual(g.api('records.status', { id: s.id, action: 'withdraw' }).status, 'draft');
    assert.strictEqual(g.api('records.delete', { id: s.id }), true);
  });

  test('重なった書類の片づけ：提出中の書類・別保存を、主任が理由を書いて削除できる（理由なしは REASON_REQUIRED）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    as('leader');
    throwsCode(() => g.api('records.delete', { id: s.id }), 'REASON_REQUIRED');
    throwsCode(() => g.api('records.delete', { id: s.id, reason: 'かぶり' }), 'REASON_REQUIRED');
    assert.strictEqual(g.api('records.delete', { id: s.id, reason: '同じ日の日誌が2つあったため' }), true);
    C().Db.reset();
    assert.strictEqual(C().Db.get('records', s.id).deleteReason, '同じ日の日誌が2つあったため');
    as('admin');
    const hist = g.api('history.list', { entity: 'records', id: s.id });
    assert(hist.some(h => h.action === '削除' && h.items.some(i => i.key === 'deleteReason' && i.after === '同じ日の日誌が2つあったため')), '変更の記録に理由がない');
    // 別保存（同じ記録を2人が直した）：作った人でない主任は理由が要る
    const d = make('staff', 'diary');
    as('leader');
    g.api('records.save', { id: d.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, d.content, { children: '主任が先に直した' }) });
    as('staff');
    const c = g.api('records.save', { id: d.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, d.content, { children: '先生があとで直した' }) });
    assert(c.conflict, '別保存にならない');
    as('leader');
    throwsCode(() => g.api('records.delete', { id: c.id }), 'REASON_REQUIRED');
    assert.strictEqual(g.api('records.delete', { id: c.id, reason: '元の記録に反映ずみ' }), true);
  });

  test('自分で作った書類は確認できない：主任の R2 → 主任は SELF_APPROVE・一覧に出ない、園長は確認できる', () => {
    t.fresh();
    as('leader');
    const r2 = g.api('records.status', { id: R.R2, action: 'submit' });
    assert.strictEqual(r2.status, 'submitted');
    const e = throwsCode(() => g.api('records.status', { id: R.R2, action: 'approve', version: r2.version }), 'SELF_APPROVE');
    assert(e.detail.candidates.indexOf('園長 花子') >= 0, JSON.stringify(e.detail));
    const mine = get(R.R2);
    assert.strictEqual(mine.canApprove, false);
    assert.strictEqual(mine.approveBlock, 'own');
    assert(mine.candidates.indexOf('園長 花子') >= 0);
    assert(!g.api('records.review', {}).items.some(x => x.id === R.R2), '自分の書類が確認待ちに出た');
    as('director');
    assert(g.api('records.review', {}).items.some(x => x.id === R.R2));
    assert.strictEqual(get(R.R2).canApprove, true);
    assert.strictEqual(approve('director', R.R2).status, 'approved');
  });

  test('役割が変わっても自己承認できない（メールアドレスでくらべる）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    C().Db.update('users', USERS.staff, { role: '主任' });
    as('staff');
    throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'SELF_APPROVE');
    assert.strictEqual(get(s.id).approveBlock, 'own');
  });

  test('管理者は代理の指定がなければ確認できない（ホームの件数も0）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    as('admin');
    assert.strictEqual(g.api('home.counts', {}).review, 0);
    assert.strictEqual(g.api('records.review', {}).items.length, 0);
    assert.strictEqual(get(s.id).canApprove, false);
    assert.strictEqual(get(s.id).approveBlock, 'not-eligible');
    throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'FORBIDDEN');
    as('itAdmin');
    assert.notStrictEqual(tryCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version })), 'OK');
  });

  test('共有アカウントは確認できない（主任の役割が入っていても）', () => {
    t.fresh();
    // 職員の画面で「共有アカウントは保育者だけ」にするのは WS-B。ここでは、シートに主任と入っていても確認しないことを見る
    C().Db.update('users', USERS.ipadUsagi, { role: '主任' });
    const s = submitNew('staff', 'diary');
    as('ipadUsagi');
    const r = get(s.id);
    assert.strictEqual(r.canApprove, false);
    assert.strictEqual(r.approveBlock, 'shared');
    throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'FORBIDDEN');
    assert.strictEqual(g.api('home.counts', {}).review, 0);
  });

  test('一人は一つの段だけ・主任が二人（流れ both）：乳児主任が主任の段を埋め、同じ人は園長の段を埋められない', () => {
    t.fresh();
    setting({ 'approveRoute.diary': 'both' });
    const s = submitNew('staff', 'diary');
    const r1 = approve('leader2', s.id);
    assert.strictEqual(r1.status, 'submitted', '主任だけで完了した');
    assert.strictEqual(r1.route.steps.find(x => x.step === 'leader').state, 'done');
    as('leader2');
    assert.strictEqual(g.api('records.status', { id: s.id, action: 'approve', version: r1.version }).already, true);
    const again = get(s.id);
    assert.strictEqual(again.canApprove, false);
    assert.strictEqual(again.approveBlock, 'done');
    // もう一人の主任も、主任の段はもう埋まっているので確認できない（園長の段の候補ではない）
    as('leader');
    assert.strictEqual(get(s.id).canApprove, false);
    const done = approve('director', s.id);
    assert.strictEqual(done.status, 'approved');
    assert(/乳児主任/.test(done.approvedBy) && /園長/.test(done.approvedBy), done.approvedBy);
    // 別の書類では、もう一人の主任（主任 美香）も主任の段を埋められる
    const s2 = submitNew('staff', 'diary');
    const r2 = approve('leader', s2.id);
    assert.strictEqual(r2.route.steps.find(x => x.step === 'leader').state, 'done');
  });

  test('園長が二人：副園長が園長の流れの連絡文を確認すると完了し、印は「副園長」', () => {
    t.fresh();
    const n = submitNew('staff', 'notice');
    assert.strictEqual(n.route.key, 'director');
    const pre = approve('leader', n.id);
    assert.strictEqual(pre.status, 'submitted', '主任の途中の確認で完了した');
    const done = approve('director2', n.id);
    assert.strictEqual(done.status, 'approved');
    const st = done.stamps.items.find(i => i.step === 'director');
    assert(st && /^副園長 /.test(st.label), JSON.stringify(done.stamps.items));
    assert(/副園長 中村 和子/.test(done.approvedBy), done.approvedBy);
  });

  test('園長が作った書類・両方の確認：主任2人がそれぞれの段を埋める。主任が1人なら、その人が「確認」を埋めて主任の段は省く', () => {
    t.fresh();
    setting({ 'approveRoute.minutes': 'both' });
    const m = submitNew('director', 'minutes');
    const steps = m.route.steps.map(x => x.step + ':' + x.state);
    assert.deepStrictEqual(steps, ['director:waived', 'leader:waiting', 'check:waiting'], steps.join(','));
    assert.strictEqual(m.route.steps[0].waivedText, '作成');
    const a1 = approve('leader', m.id);
    assert.strictEqual(a1.status, 'submitted');
    assert.strictEqual(a1.route.steps.find(x => x.step === 'check').state, 'done', '先に確認した主任が「確認」を埋める');
    const a2 = approve('leader2', m.id);
    assert.strictEqual(a2.status, 'approved');
    // 主任が1人だけ
    C().Db.update('users', USERS.leader2, { status: '停止' });
    const m2 = submitNew('director', 'minutes');
    assert.deepStrictEqual(m2.route.steps.map(x => x.step + ':' + x.state), ['director:waived', 'leader:waived', 'check:waiting']);
    assert.strictEqual(approve('leader', m2.id).status, 'approved');
  });

  test('主任がいない園：園長の書類は代理の本部が確認。代理もいなければ noApprover で、提出の前から設定のチェックリストに出る', () => {
    t.fresh();
    as('admin');
    const item = g.api('settings.get', {}).checklist.find(c => c.key === 'coverage');
    assert(item && !item.done && /こすもす保育園/.test(item.detail), JSON.stringify(item));
    const gaps = C().Approval.coverage(f3);
    assert(gaps.length && gaps.every(x => x.creator === 'director'), JSON.stringify(gaps));
    // f3 の園長が会議の記録を提出 → 確認できる人がいない（提出はできる）
    as('director3');
    const mails0 = g.state.mails.length;
    const m = g.api('records.save', { docType: 'minutes', facilityId: f3, submit: true, content: fullContent('minutes', { date: uniqDate() }) });
    assert.strictEqual(m.status, 'submitted');
    assert.strictEqual(m.noApprover, true);
    assert(mailsSince(mails0).some(x => x.to === USERS.admin && /確認する人がいない/.test(x.subject)), '管理者に知らせていない');
    // 管理者を f3 の代理に指名 → 代理で確認できる（印は「代理」）
    C().Db.update('users', USERS.admin, { approveScope: f3 });
    as('admin');
    assert(g.api('records.review', {}).items.some(x => x.id === m.id));
    const done = approve('admin', m.id);
    assert.strictEqual(done.status, 'approved');
    assert(/（代理）/.test(done.stamps.items[0].label), done.stamps.items[0].label);
    C().Db.reset();
    assert.strictEqual(C().Approval.coverage(f3).length, 0, '代理を指名してもチェックリストに残る');
  });

  test('本部の書類（ALL）：本部が作り、本部（ALL の代理）が確認する。作った本部は確認できない', () => {
    t.fresh();
    const X = C();
    const ctxAll = (email) => {
      X.Db.reset(); X.Auth.reset(); X.Settings.reset();
      g.as(email);
      const ctx = X.Auth.build(X.Db.get('users', email));
      ['facilities', 'readFacilities', 'recordScope'].forEach(k => { if (ctx[k].indexOf('ALL') < 0) ctx[k].push('ALL'); });
      return ctx;
    };
    let ctx = ctxAll(USERS.hq);
    const id = X.RecordSave.insertNew(X.RecordSave.prepare({ docType: 'minutes', facilityId: 'ALL', content: fullContent('minutes', { date: uniqDate() }) }, ctx), ctx);
    X.RecordLife.setStatus({ id, action: 'submit' }, ctx);
    X.Db.update('users', USERS.hq, { approveScope: 'ALL' });
    ctx = ctxAll(USERS.hq);
    const e = throwsCode(() => X.RecordLife.setStatus({ id, action: 'approve', version: 1 }, ctx), 'SELF_APPROVE');
    assert(e.detail.candidates.indexOf('森 健一') >= 0, JSON.stringify(e.detail));
    ctx = ctxAll(USERS.hqBoss);
    assert.strictEqual(X.RecordLife.setStatus({ id, action: 'approve', version: 1 }, ctx).status, 'approved');
  });

  test('不在のあいだの代理：園長が主任に任せた日は、主任が園長の段を確認（「園長代理」）。期間の外は主任だけでは完了しない', () => {
    t.fresh();
    setting({ notifySubmit: 'TRUE' });
    const today = C().U.today();
    C().Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: today, until: today, reason: '研修', at: today, by: USERS.director }] });
    const mails0 = g.state.mails.length;
    const n = submitNew('staff', 'notice');
    const to = mailsSince(mails0).map(x => x.to);
    assert(to.indexOf(USERS.leader) >= 0, '任された主任に知らせていない: ' + to);
    assert(to.indexOf(USERS.director) < 0, '不在の園長に知らせた');
    const done = approve('leader', n.id);
    assert.strictEqual(done.status, 'approved');
    const st = done.stamps.items[0];
    assert.strictEqual(st.proxy, 'delegate');
    assert(/園長代理/.test(st.label), st.label);
    // 任された人でも、自分の書類は確認できない
    const own = submitNew('leader', 'notice');
    as('leader');
    throwsCode(() => g.api('records.status', { id: own.id, action: 'approve', version: own.version }), 'SELF_APPROVE');
    // 期間が終わったら、主任の確認は途中の確認だけ
    C().Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: '2026-01-05', until: '2026-01-06', reason: '研修' }] });
    const n2 = submitNew('staff', 'notice');
    const pre = approve('leader', n2.id);
    assert.strictEqual(pre.status, 'submitted');
    assert.strictEqual(pre.stamps.items[0].step, 'leader');
    assert.strictEqual(approve('director', n2.id).status, 'approved');
    // 任せたこと・終わったことは操作記録に（職員の画面の保存と毎晩の処理から呼ぶ）
    const X = C();
    X.Db.reset();
    const ctx = X.Auth.build(X.Db.get('users', USERS.admin));
    assert.strictEqual(X.Approval.logAway(ctx, X.Db.get('users', USERS.director), [], [{ to: USERS.leader, from: today, until: today }]), true);
    assert.strictEqual(X.Approval.expireAway(ctx), 1);
    X.Db.reset();
    const ops = X.Db.all('opLog', X.Db.partName('opLog', X.U.month())).map(o => o.action);
    assert(ops.indexOf('不在のあいだの確認を任せた') >= 0 && ops.indexOf('不在のあいだの確認の任せが終わった') >= 0, ops.slice(-5).join(' / '));
  });

  test('書式ごとの確認の流れ：独自の書式で「園長」にした書類は園長が要り、流れを決めていない書式は法人の決まり（any）', () => {
    t.fresh();
    as('leader');
    const tA = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '保健日誌', route: 'director' } });
    const tB = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '延長保育日誌' } });
    assert.strictEqual(tA.route, 'director');
    assert.strictEqual(tB.route, '');
    const a = submitNew('staff', 'custom', {}, { templateId: tA.id });
    const b = submitNew('staff', 'custom', {}, { templateId: tB.id });
    assert.strictEqual(a.route.key, 'director');
    assert.strictEqual(b.route.key, 'any');
    assert.strictEqual(approve('leader', a.id).status, 'submitted');
    assert.strictEqual(approve('director', a.id).status, 'approved');
    assert.strictEqual(approve('leader', b.id).status, 'approved');
  });

  test('確認待ちの数と一覧が同じ（お試しデータのすべての人）', () => {
    t.fresh();
    submitNew('staff', 'notice');
    submitNew('staff', 'diary');
    Object.keys(USERS).forEach(k => {
      as(k);
      let counts, list;
      try { counts = g.api('home.counts', {}); list = g.api('records.review', {}); } catch (e) { return; }
      assert.strictEqual(counts.review, list.items.length, k + ' の件数と一覧がちがう');
      list.items.forEach(x => assert.notStrictEqual(x.createdBy, USERS[k], k + ' の一覧に自分の書類'));
    });
  });

  test('確認は開いた版にだけ：版がない → STALE_CLIENT、開いたあとに直された → CHANGED（直した人と時刻つき）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    as('staff');
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: s.version, content: Object.assign({}, s.content, { weather: 'くもり' }) });
    assert.strictEqual(ed.status, 'submitted');
    assert.strictEqual(ed.version, s.version + 1);
    as('leader');
    throwsCode(() => g.api('records.status', { id: s.id, action: 'approve' }), 'STALE_CLIENT');
    throwsCode(() => g.api('records.status', { id: s.id, action: 'return', comment: '理由' }), 'STALE_CLIENT');
    const e = throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'CHANGED');
    assert.strictEqual(e.detail.version, ed.version);
    assert.strictEqual(e.detail.byName, '先生 一郎');
    assert(e.detail.at);
    assert.strictEqual(g.api('records.status', { id: s.id, action: 'approve', version: ed.version }).status, 'approved');
  });

  test('同時に確認しても印が消えない（ロックの直前にほかの人が確認）・ロックの前に記録を読まない・ロックが取れなければ BUSY', () => {
    t.fresh();
    setting({ 'approveRoute.diary': 'both' });
    const s = submitNew('staff', 'diary');
    as('leader');
    g.state.onLock = [() => { g.as(USERS.director); g.api('records.status', { id: s.id, action: 'approve', version: s.version }); }];
    const r = g.api('records.status', { id: s.id, action: 'approve', version: s.version });
    g.state.onLock = [];
    assert.strictEqual(r.status, 'approved');
    assert.strictEqual(r.stamps.items.length, 2, '先に押された印が消えた');
    // ロックの前に記録を読まない（読み直しはロックの中）
    const s2 = submitNew('staff', 'diary');
    as('leader');
    g.resetIo();
    g.api('records.status', { id: s2.id, action: 'approve', version: s2.version });
    const first = g.state.lockLog.filter(l => !l.busy)[0];
    assert(first, 'ロックを取っていない');
    const before = first.ioBefore.sheets['記録'] || { reads: 0 };
    assert.strictEqual(before.reads, 0, 'ロックの前に記録を読んだ');
    // ロックが取れない → BUSY、記録は変わらない
    const s3 = submitNew('staff', 'diary');
    as('director');
    g.state.lockBusy = 1;
    throwsCode(() => g.api('records.status', { id: s3.id, action: 'approve', version: s3.version }), 'BUSY');
    g.state.lockBusy = 0;
    const after = get(s3.id);
    assert.strictEqual(after.status, 'submitted');
    assert.strictEqual(after.stamps.items.length, 0);
  });

  test('確認済みの削除：園長・本部・管理者が理由を書いたときだけ。戻すと確認済みのまま', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    as('staff');
    throwsCode(() => g.api('records.delete', { id: s.id, reason: '消したいです' }), 'FORBIDDEN');
    as('leader');
    throwsCode(() => g.api('records.delete', { id: s.id, reason: '消したいです' }), 'FORBIDDEN');
    as('director');
    throwsCode(() => g.api('records.delete', { id: s.id }), 'REASON_REQUIRED');
    assert.strictEqual(get(s.id).deleteNeedsReason, true);
    assert.strictEqual(g.api('records.delete', { id: s.id, reason: 'まちがえて作った日の日誌' }), true);
    const back = g.api('trash.restore', { entity: 'records', id: s.id });
    assert.strictEqual(back.status, 'approved');
    assert.strictEqual(back.version, s.version);
    assert.strictEqual(back.stamps.final, true);
    const s2 = submitNew('staff', 'diary');
    approve('director', s2.id);
    as('admin');
    assert.strictEqual(g.api('records.delete', { id: s2.id, reason: '研修用のテスト記録' }), true);
  });

  test('別保存は提出できない（COPY）', () => {
    t.fresh();
    const d = make('staff', 'diary');
    as('leader');
    g.api('records.save', { id: d.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, d.content, { children: '主任が直した' }) });
    as('staff');
    const c = g.api('records.save', { id: d.id, docType: 'diary', baseVersion: 1, content: Object.assign({}, d.content, { children: '先生が直した' }) });
    assert(c.conflict);
    const e = throwsCode(() => g.api('records.status', { id: c.id, action: 'submit' }), 'COPY');
    assert.strictEqual(e.detail.originalId, d.id);
  });

  test('確認待ちの一覧：二行の下書き（preview）・要確認と確認中の数・段の名前・待った日数。受診が必要なけがが先', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { attendance: '在籍12名（要確認：欠席の理由）' });
    assert.strictEqual(s.status, 'draft');
    as('staff');
    const ck = g.api('records.check', { id: s.id, checkId: s.submitBlocked.find(i => i.kind === 'marker').id, action: 'pending', reason: '受診結果待ち' });
    assert.strictEqual(ck.readiness.ok, true);
    g.api('records.status', { id: s.id, action: 'submit' });
    const inc = submitNew('staff', 'incident', { level: '受診が必要なけが' });
    as('director');
    const items = g.api('records.review', {}).items;
    assert.strictEqual(items[0].id, inc.id, '受診が必要なけがが先頭にない');
    const it = items.find(x => x.id === s.id);
    assert(it && typeof it.preview === 'string' && it.preview.length > 0, JSON.stringify(it));
    assert.strictEqual(it.pendingCount, 1);
    assert.strictEqual(it.openChecks, 0);
    assert.strictEqual(typeof it.waitDays, 'number');
    assert(/確認待ち/.test(it.stepLabel), it.stepLabel);
  });

  /* ===================== 6.4.2（一部）確認済みを直す・確認する人が直す ===================== */

  test('確認済みを直す：保存は REOPEN_REQUIRED。理由がなければ REASON_REQUIRED、ヒヤリハットは保育者が開き直せない、日誌は作った人が下書きに戻せる', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    const ap = approve('director', s.id);
    assert.strictEqual(ap.locked, true);
    assert.strictEqual(ap.canEdit, false);
    as('staff');
    const opened = get(s.id);
    assert.deepStrictEqual(opened.reopenModes, ['creator']);
    const e = throwsCode(() => g.api('records.save', { id: s.id, docType: 'diary', baseVersion: opened.version, content: Object.assign({}, opened.content, { children: '直した' }) }), 'REOPEN_REQUIRED');
    assert(/園長 花子/.test(e.detail.approvedByName) && e.detail.approvedAt && e.detail.reopenBy === 'creator', JSON.stringify(e.detail));
    throwsCode(() => g.api('records.reopen', { id: s.id, reason: '' }), 'REASON_REQUIRED');
    throwsCode(() => g.api('records.reopen', { id: s.id, reason: 'まち' }), 'REASON_REQUIRED');
    const re = g.api('records.reopen', { id: s.id, reason: '欠席の人数のまちがい', mode: 'creator' }).record;
    assert.strictEqual(re.status, 'draft');
    assert.strictEqual(re.approvedVersion, s.version, '確認した版が消えた');
    assert.strictEqual(re.reopenedAs, 'draft');
    assert.strictEqual(re.stamps.final, false);
    as('admin');
    assert(g.api('history.list', { entity: 'records', id: s.id }).some(h => h.action === '確認済みを開き直す'));
    // 直して出し直すと「再確認待ち」
    as('staff');
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: re.version, submit: true, content: Object.assign({}, re.content, { children: '直した姿' }) });
    assert.strictEqual(ed.status, 'recheck');
    assert.strictEqual(ed.cycle, 2);
    // ヒヤリハット（reopenBy=approver）：保育者は開き直せない
    const inc = submitNew('staff', 'incident');
    approve('director', inc.id);
    as('staff');
    assert.deepStrictEqual(get(inc.id).reopenModes, []);
    const f = throwsCode(() => g.api('records.reopen', { id: inc.id, reason: '場所のまちがい' }), 'FORBIDDEN');
    assert(/園長・主任/.test(f.message), f.message);
  });

  test('確認する人が直す：「自分で直す」は再確認待ち、「作成した人に直してもらう」は差し戻し（理由がコメントに）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    as('director');
    assert.deepStrictEqual(get(s.id).reopenModes, ['self', 'return']);
    const self = g.api('records.reopen', { id: s.id, reason: '天気の書きまちがい', mode: 'self' }).record;
    assert.strictEqual(self.status, 'recheck');
    assert.strictEqual(self.cycle, s.cycle + 1);
    const s2 = submitNew('staff', 'diary');
    approve('leader', s2.id);
    const mails0 = g.state.mails.length;
    as('director');
    const ret = g.api('records.reopen', { id: s2.id, reason: '健康の欄をもう少しくわしく', mode: 'return' }).record;
    assert.strictEqual(ret.status, 'returned');
    assert.strictEqual(ret.lastReturn.comment, '健康の欄をもう少しくわしく');
    const m = mailsSince(mails0);
    assert(m.length === 1 && m[0].to === USERS.staff && /差し戻されました/.test(m[0].subject), JSON.stringify(m.map(x => x.subject)));
    assert(!/健康の欄をもう少しくわしく/.test(m[0].body), 'コメントがメールに入った（notifyIncludeComment は FALSE）');
    // 変更の記録から元に戻すのも、確認済みには REOPEN_REQUIRED
    const s3 = submitNew('staff', 'diary');
    as('staff');
    const e3 = g.api('records.save', { id: s3.id, docType: 'diary', baseVersion: s3.version, content: Object.assign({}, s3.content, { weather: '雨' }) });
    assert(e3.version > s3.version);
    approve('leader', s3.id);
    as('staff');
    const h = g.api('history.list', { entity: 'records', id: s3.id }).find(x => x.action === '更新');
    throwsCode(() => g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.weather'] }), 'REOPEN_REQUIRED');
  });

  test('確認する人が直して確認：印は「修正して確認」（edited）。作った人が開くと1回だけ知らせ、書くのは1回。strict なら EDITED_BY_APPROVER', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    as('director');
    const re = g.api('records.reopen', { id: s.id, reason: '子どもの姿の書きまちがい', mode: 'self' }).record;
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: re.version, content: Object.assign({}, re.content, { children: '園長が直した姿' }) });
    assert.strictEqual(ed.status, 'recheck');
    const mails0 = g.state.mails.length;
    const ap = g.api('records.status', { id: s.id, action: 'approve', version: ed.version });
    assert.strictEqual(ap.status, 'approved');
    assert.strictEqual(ap.stamps.items[0].edited, true);
    assert(mailsSince(mails0).some(x => x.to === USERS.staff && /直して確認/.test(x.subject)), '作った人に知らせていない');
    as('staff');
    assert.strictEqual(g.api('home.counts', {}).edited, 1);
    g.resetIo();
    const first = get(s.id);
    assert.strictEqual(first.editedByApprover, true);
    assert.strictEqual(g.io('記録').writes, 1, '印を消す書きこみが1回でない');
    g.resetIo();
    const second = get(s.id);
    assert(!second.editedByApprover);
    assert.strictEqual(g.io('記録').writes, 0, '印がないのに書いた');
    assert.strictEqual(g.api('home.counts', {}).edited, 0);
    // strict：直した人は確認できない（ほかの確認者が要る）
    setting({ approverEdit: 'strict' });
    const s2 = submitNew('staff', 'diary');
    as('director');
    const e2 = g.api('records.save', { id: s2.id, docType: 'diary', baseVersion: s2.version, content: Object.assign({}, s2.content, { weather: '雪' }) });
    assert.strictEqual(get(s2.id).approveBlock, 'edited');
    throwsCode(() => g.api('records.status', { id: s2.id, action: 'approve', version: e2.version }), 'EDITED_BY_APPROVER');
    assert.strictEqual(approve('leader', s2.id).status, 'approved');
  });

  test('自動保管のPDF：開き直すと「前に保管したファイル」に移り、今の版のPDFではなくなる', () => {
    t.fresh();
    setting({ autoPdf: 'TRUE' });
    const s = submitNew('staff', 'diary');
    const ap = approve('director', s.id);
    assert(ap.hasPdf && ap.autoPdf && ap.autoPdf.ok);
    as('staff');
    const re = g.api('records.reopen', { id: s.id, reason: '人数のまちがい', mode: 'creator' }).record;
    assert.strictEqual(re.hasPdf, false);
    C().Db.reset();
    const files = C().Db.get('bodies', s.id).files;
    assert(files.length === 1 && files[0].kind === 'pdf' && files[0].final === true && files[0].version === s.version, JSON.stringify(files));
  });

  test('画面に渡す確かめること・差し戻し・確認の段にメールアドレスを入れない', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', {}, { checksAdd: ['欠席の理由（要確認）'] });
    assert.strictEqual(s.status, 'draft');
    as('staff');
    g.api('records.check', { id: s.id, checkId: s.checks[0].id, action: 'done' });
    g.api('records.status', { id: s.id, action: 'submit' });
    as('leader');
    g.api('records.status', { id: s.id, action: 'return', version: s.version, comment: '天気を書いてください' });
    as('staff');
    const r = get(s.id);
    const text = JSON.stringify({ checks: r.checks, lastReturn: r.lastReturn, route: r.route, candidates: r.candidates, stamps: r.stamps, pending: r.pending, readiness: r.readiness });
    assert(!/@example-hoiku\.jp/.test(text), text.slice(0, 300));
  });

  test('記録・記録の内容の行は、mutate の中でだけ書きかえる（実行中の確かめ。新しく作る行は RecordSave.insertNew）', () => {
    t.fresh();
    const bad = [];
    g.state.onWrite = [(w) => {
      if ((w.sheet === '記録の内容' || w.sheet === '記録') && w.op === 'update' && !C().RecordLife.inMutate()) bad.push(w.sheet + ':' + w.row);
    }];
    try {
      setting({ autoPdf: 'TRUE' });
      const s = submitNew('staff', 'diary', {}, { checksAdd: ['欠席の理由（要確認）'] });
      as('staff');
      g.api('records.check', { id: s.id, checkId: s.checks[0].id, action: 'done' });
      const sub = g.api('records.status', { id: s.id, action: 'submit' });
      const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: sub.version, content: Object.assign({}, sub.content, { weather: '雨' }) });
      approve('leader', s.id);
      as('staff');
      g.api('records.reopen', { id: s.id, reason: '天気のまちがい', mode: 'creator' });
      const h = g.api('history.list', { entity: 'records', id: s.id }).find(x => x.action === '更新');
      g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.weather'] });
      g.api('export.record', { id: s.id, format: 'drive' });
      g.api('export.record', { id: s.id, format: 'gdoc' });
      as('leader');
      const cur = get(s.id);
      g.api('records.save', { id: s.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { children: '主任' }) });
      as('staff');
      const c = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { children: '先生' }) });
      g.api('records.applyCopy', { id: c.id, originalVersion: cur.version + 1 });
      as('director');
      g.api('records.delete', { id: s.id, reason: 'テストのために削除' });
      g.api('trash.restore', { entity: 'records', id: s.id });
      assert(ed.version > sub.version);
    } finally { g.state.onWrite = []; }
    assert.deepStrictEqual(bad, [], 'mutate の外で書いた');
  });

  /* ===================== 6.4.3 提出前の確かめ ===================== */

  test('要確認の印（いろいろな書き方）：出欠と週案の表のマスで提出が止まる。「要確認事項を話し合った」は止まらない', () => {
    t.fresh();
    ['(要確認)', '【要確認】', '※要確認', '要確認：日程', '要確認:日程', '（要確認）'].forEach(v => {
      const s = submitNew('staff', 'diary', { attendance: '在籍12名／出席11名 ' + v });
      assert.strictEqual(s.status, 'draft', v + ' で提出できてしまった');
      const it = (s.submitBlocked || []).find(i => i.kind === 'marker');
      assert(it && it.key === 'attendance' && it.label === '出欠', v + ': ' + JSON.stringify(s.submitBlocked));
      as('staff');
      const e = throwsCode(() => g.api('records.status', { id: s.id, action: 'submit' }), 'NEEDS_CHECK');
      assert(e.detail.items.some(i => i.kind === 'marker' && i.label === '出欠'));
    });
    const days = fullContent('weekly').days.map((r, i) => i === 2 ? Object.assign({}, r, { note: '雨の日の代案（要確認：ホールの空き）' }) : r);
    const w = submitNew('staff', 'weekly', { days, reflection: '' });
    assert.strictEqual(w.status, 'draft');
    assert(w.submitBlocked.some(i => i.kind === 'marker' && i.label === '日ごとの活動（水）準備・配慮'), JSON.stringify(w.submitBlocked));
    assert(!w.submitBlocked.some(i => i.key === 'reflection'), '計画の段階で、振り返りの項目が必須になった');
    const ok = submitNew('staff', 'minutes', { summary: '・要確認事項を話し合った\n・要確認の点は次回に' });
    assert.strictEqual(ok.status, 'submitted', JSON.stringify(ok.submitBlocked));
    // 印を探す道具そのもの
    const A = C().Approval;
    assert.deepStrictEqual(Array.from(A.scanMarkers('（要確認：日程）と（確認中：受診結果待ち）').map(m => m.kind)), ['marker', 'pending']);
    assert.strictEqual(A.scanMarkers('要確認事項・要確認の点').length, 0);
  });

  test('かっこの形は保存のときに「（要確認）」「（要確認：○○）」にそろう', () => {
    t.fresh();
    const d = make('staff', 'diary', { attendance: '在籍12名 (要確認:日程)', children: '【要確認】砂場で遊んだ', weather: '※要確認：雲' });
    assert.strictEqual(d.content.attendance, '在籍12名 （要確認：日程）');
    assert.strictEqual(d.content.children, '（要確認）砂場で遊んだ');
    assert.strictEqual(d.content.weather, '※要確認：雲');
    assert.strictEqual(C().Approval.normalizeMarkers('（要確認：日程）'), '（要確認：日程）');
  });

  test('AIを通った印も止まる：文章を整える（【要確認】）・相談の答えから書類にする（AIの下書き）', () => {
    t.fresh();
    as('staff');
    g.state.fake.refineMarker = true;
    let refined;
    try { refined = g.api('ai.refine', { text: '砂場で山を作った', action: 'polish', facilityId: f1 }); } finally { g.state.fake.refineMarker = false; }
    const text = refined.text || refined.result || '';
    assert(/【要確認】/.test(text), JSON.stringify(refined).slice(0, 200));
    const d = submitNew('staff', 'diary', { children: text });
    assert.strictEqual(d.status, 'draft');
    assert(/（要確認）/.test(d.content.children), '印がそろっていない: ' + d.content.children);
    as('staff');
    const dr = g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, date: uniqDate(), input: '', refs: [{ kind: 'text', title: 'AIへの相談の答え', text: '午前は園庭で砂遊び。欠席は1名。' }] });
    const content = Object.assign(fullDiary({ date: uniqDate() }), dr.fields);
    const s = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, submit: true, content, checksAdd: dr.missing });
    assert.strictEqual(s.status, 'draft');
    assert(s.submitBlocked.some(i => i.kind === 'marker' && i.key === 'attendance'), JSON.stringify(s.submitBlocked));
    assert(s.submitBlocked.some(i => i.kind === 'check' && /欠席の理由/.test(i.text)), 'AIからの確認が入っていない');
  });

  test('AIからの確認（checksAdd）は NEEDS_CHECK（check）。records.check done で確かめた人の名前が残り、版は変わらない', () => {
    t.fresh();
    const d = make('staff', 'diary', {}, { checksAdd: ['欠席の理由（要確認）', '欠席の理由（要確認）'] });
    assert.strictEqual(d.checks.length, 1, '同じ確認が2つ');
    assert.strictEqual(d.checks[0].text, '欠席の理由');
    assert.strictEqual(d.openChecks, 1);
    as('staff');
    const e = throwsCode(() => g.api('records.status', { id: d.id, action: 'submit' }), 'NEEDS_CHECK');
    assert(e.detail.items.some(i => i.kind === 'check' && i.text === '欠席の理由'));
    const res = g.api('records.check', { id: d.id, checkId: d.checks[0].id, action: 'done' });
    assert.strictEqual(res.checks[0].done, true);
    assert.strictEqual(res.checks[0].doneName, '先生 一郎');
    assert.strictEqual(res.readiness.ok, true);
    assert.strictEqual(res.record.version, d.version, '版が変わった');
    as('admin');
    assert(g.api('history.list', { entity: 'records', id: d.id }).some(h => h.action === '確かめた'));
    as('staff');
    assert.strictEqual(g.api('records.status', { id: d.id, action: 'submit' }).status, 'submitted');
  });

  test('確認中：「いまは分からない」で（確認中：受診結果待ち）に → 提出できる → 確認には ackPending が要り、確認の記録に項目が残る', () => {
    t.fresh();
    const d = make('staff', 'diary', { attendance: '在籍12名／出席11名／欠席1名（要確認：欠席の理由）' });
    const mark = d.readiness.items.find(i => i.kind === 'marker');
    as('staff');
    throwsCode(() => g.api('records.check', { id: d.id, checkId: mark.id, action: 'pending' }), 'REASON_REQUIRED');
    const res = g.api('records.check', { id: d.id, checkId: mark.id, action: 'pending', reason: '受診結果待ち' });
    assert.strictEqual(res.record.content.attendance, '在籍12名／出席11名／欠席1名（確認中：受診結果待ち）');
    assert.strictEqual(res.record.version, d.version);
    assert.strictEqual(res.pending[0].label, '出欠');
    const sub = g.api('records.status', { id: d.id, action: 'submit' });
    assert.strictEqual(sub.status, 'submitted');
    as('leader');
    const e = throwsCode(() => g.api('records.status', { id: d.id, action: 'approve', version: sub.version }), 'NEEDS_CHECK');
    assert(e.detail.items.every(i => i.kind === 'pending') && e.detail.items[0].label === '出欠', JSON.stringify(e.detail));
    const ok = g.api('records.status', { id: d.id, action: 'approve', version: sub.version, ackPending: true });
    assert.strictEqual(ok.status, 'approved');
    C().Db.reset();
    const entry = C().Db.get('records', d.id).approvals.filter(a => a.type === 'approve').pop();
    assert.deepStrictEqual(Array.from(entry.pendingAtApproval), ['出欠']);
  });

  test('ヒヤリハットの第一報：受診が必要なけがの最初の保存で、f1 の園長・主任に1通ずつ（ほかの園・保育者には送らない）。2回目は送らない', () => {
    t.fresh();
    const mails0 = g.state.mails.length;
    const d = make('staff', 'incident', { level: '受診が必要なけが', situation: 'すべり台から落ちてひたいを切った（要確認：時刻）', child: 'うさぎ組（2歳）ひみつの名前' });
    assert.strictEqual(d.status, 'draft');
    assert(d.firstReport && d.firstReport.sent === 4, JSON.stringify(d.firstReport));
    const m = mailsSince(mails0);
    const to = m.map(x => x.to).sort();
    assert.deepStrictEqual(to, [USERS.director, USERS.director2, USERS.leader, USERS.leader2].sort());
    assert(m.every(x => /^【至急】受診が必要なけがの第一報：さくら保育園/.test(x.subject)), m[0].subject);
    assert(m.every(x => !/すべり台|ひたい|ひみつの名前/.test(x.body + x.subject)), '項目の文章がメールに入った');
    assert(d.escalatedAt);
    as('staff');
    throwsCode(() => g.api('records.status', { id: d.id, action: 'submit' }), 'NEEDS_CHECK');
    const mails1 = g.state.mails.length;
    g.api('records.save', { id: d.id, docType: 'incident', baseVersion: d.version, content: Object.assign({}, d.content, { response: '冷やして受診した' }) });
    assert.strictEqual(g.state.mails.length, mails1, '2回目の保存でも送った');
    // 軽いけがの下書きでも「園長・主任に知らせる（第一報）」で送れる（同じ程度は1回だけ）
    const light = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    assert(!light.firstReport || light.firstReport.sent === 0);
    as('staff');
    const a1 = g.api('records.alert', { id: light.id });
    assert.strictEqual(a1.sent, 4);
    assert.strictEqual(g.api('records.alert', { id: light.id }).sent, 0);
    as('staff2');
    throwsCode(() => g.api('records.alert', { id: light.id }), 'NOT_FOUND');
  });

  test('必須の空欄は required。提出中の記録に印が入ったら確認できない', () => {
    t.fresh();
    const d = submitNew('staff', 'diary', { reflection: '' });
    assert.strictEqual(d.status, 'draft');
    assert(d.submitBlocked.some(i => i.kind === 'required' && i.key === 'reflection' && i.label === '評価・反省'), JSON.stringify(d.submitBlocked));
    const s = submitNew('staff', 'diary');
    const X = C();
    X.Db.reset();
    const body = X.Db.get('bodies', s.id);
    X.Db.update('bodies', s.id, { content: Object.assign({}, body.content, { children: body.content.children + '（要確認）' }) });
    as('leader');
    const e = throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'NEEDS_CHECK');
    assert(e.detail.items.some(i => i.kind === 'marker' && i.key === 'children'));
  });

  test('提出中の書類を直して確かめが通らなくなったら下書きに戻る（submitBlocked）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    as('staff');
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: s.version, content: Object.assign({}, s.content, { health: '' }) });
    assert.strictEqual(ed.status, 'draft');
    assert.strictEqual(ed.reopened, true);
    assert(ed.submitBlocked.some(i => i.key === 'health'));
  });

  test('メールは操作を止めない：送れないときも確認できる（Notify.send は例外を投げない）', () => {
    t.fresh();
    const X = C();
    assert.strictEqual(X.Notify.send('test', null, null, 's', 'b', ''), 0);
    assert.strictEqual(X.Notify.send('test', null, 'not-a-list@example-hoiku.jp', 's', 'b', ''), 1);
    g.state.mailFail = '送れません（テスト）';
    const quiet = console.error; console.error = () => {};
    try {
      const s = submitNew('staff', 'incident');
      assert.strictEqual(s.status, 'submitted');
      assert.strictEqual(approve('director', s.id).status, 'approved');
    } finally { g.state.mailFail = null; console.error = quiet; }
  });
};
