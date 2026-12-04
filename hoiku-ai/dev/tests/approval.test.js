/**
 * 確認（承認）のテスト — 担当：WS-A（spec 6.4.1〜6.4.4：承認の決まり・封印と確認印・提出前の確かめ・計画と振り返り）
 *
 * このファイルは、お試しデータ（R1〜R8・USERS）を入れた直後の状態から始まります。
 * 使える道具：t.test, t.assert, t.g, t.USERS, t.f1/f2/f3, t.usagi/risu/hiyoko, t.R（R1〜R8 の記録ID）,
 *   t.fullDiary, t.fullContent, t.asUser, t.throwsCode, t.tryCode, t.snapshotState/restoreState, t.fresh（dev/tests/helpers.js）
 * モック：g.state.lockBusy・onLock・lockLog・failAfter・mailQuota・io（dev/gas-mock.js の説明）
 *
 * どのテストも t.fresh()（お試しデータの直後）から始め、日付は1件ずつ変える（同じクラス・同じ日の2つ目の日誌にしないため）。
 * 変更の記録の並び（History の hash chain）は作らない（リードの決定。spec 1.1-7 の最後）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, f1, f3, usagi, R, fullDiary, fullContent, throwsCode, tryCode } = t;
  const C = () => g.context;

  let seq = 0;
  /** 1件ずつちがう日付（2026年の春〜秋） */
  const uniqDate = () => { seq++; const m = 3 + Math.floor(seq / 27); return '2026-' + String(m).padStart(2, '0') + '-' + String(1 + (seq % 27)).padStart(2, '0'); };
  /**
   * 書類の枠が重ならない日付（WS-E と合わせたとき：同じクラスの同じ週の週案・同じ月の月案は、2つ目が「別保存」になって提出できない。
   * そのため週案は週ごと（月曜）、月案は月ごとにずらす。ほかの書類は uniqDate）
   */
  let wseq = 0, mseq = 0;
  const uniqSlotDate = (docType) => {
    if (docType === 'weekly') { wseq++; return C().U.addDays('2025-01-06', 7 * (wseq % 100)); }
    if (docType === 'monthly') { mseq++; const n = mseq % 120; return (2016 + Math.floor(n / 12)) + '-' + String(1 + (n % 12)).padStart(2, '0') + '-01'; }
    return uniqDate();
  };
  const as = (who) => g.as(USERS[who] || who);
  const get = (id) => g.api('records.get', { id });
  /** その人で作る（submit: true なら提出も） */
  const make = (who, docType, over, extra) => {
    as(who);
    const dt = C().DOC_TYPES[docType];
    const date = uniqSlotDate(docType);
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

  test('不在のあいだの代理と段の選び方：「両方」で主任が園長に任せ、園長が2人いても止まらない。「どちらか」では任された主任も自分の役割で確認', () => {
    t.fresh();
    const X = C();
    const today = X.U.today();
    // 「両方」の流れ・主任は1人（もう1人の主任は利用停止）で、その主任が園長に任せている。園長は 園長 と 副園長 の2人
    setting({ 'approveRoute.diary': 'both' });
    X.Db.update('users', USERS.leader2, { status: 'stopped' });
    X.Db.update('users', USERS.leader, { away: [{ to: USERS.director, from: today, until: today, reason: '研修' }] });
    const a = submitNew('staff', 'diary');
    // 先に確認した園長は、主任の段（主任代理）を埋める。園長の段は副園長が埋められる
    const r1 = approve('director', a.id);
    assert.strictEqual(r1.status, 'submitted');
    const steps = r1.route.steps.map(x => x.step + ':' + x.state);
    assert.deepStrictEqual(steps, ['leader:done', 'director:waiting'], JSON.stringify(r1.route.steps));
    assert(/主任代理/.test(r1.route.steps[0].names[0]), r1.route.steps[0].names[0]);
    as('director2');
    assert.strictEqual(get(a.id).canApprove, true, '副園長が確認できない（止まった）');
    const r2 = approve('director2', a.id);
    assert.strictEqual(r2.status, 'approved');
    assert.strictEqual(r2.stamps.final, true);
    // 副園長が先に確認しても同じように完了する（園長の段 → 園長は主任代理）
    const b = submitNew('staff', 'diary');
    assert.strictEqual(approve('director2', b.id).status, 'submitted');
    assert.strictEqual(approve('director', b.id).status, 'approved');

    // 「どちらか」：園長が主任に任せていても、主任のふつうの確認は主任の欄（園長代理にしない）
    t.fresh();
    C().Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: today, until: today, reason: '出張' }] });
    const c = submitNew('staff', 'diary');
    const done = approve('leader', c.id);
    assert.strictEqual(done.status, 'approved');
    assert.deepStrictEqual(done.stamps.items.map(i => [i.step, i.proxy || '']), [['leader', '']], JSON.stringify(done.stamps.items));
    assert.strictEqual(done.stamps.cells.director.length, 0, '園長の欄に主任の印が出た');
    // 「両方」で園長の段を任された主任は、主任の段はほかの主任に残して、園長の段（園長代理）を埋める
    t.fresh();
    setting({ 'approveRoute.diary': 'both' });
    C().Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: today, until: today, reason: '出張' }] });
    C().Db.update('users', USERS.director2, { status: 'stopped' });
    const d = submitNew('staff', 'diary');
    const d1 = approve('leader', d.id);
    assert.strictEqual(d1.status, 'submitted');
    assert.deepStrictEqual(d1.route.steps.map(x => x.step + ':' + x.state), ['leader:waiting', 'director:done']);
    assert.strictEqual(approve('leader2', d.id).status, 'approved');
  });

  test('共有アカウント（クラスのiPad）で書いた書類：記入者として名前を選んだ人は、自分の書類として確認できない（WS-E の writerName）', () => {
    t.fresh();
    const X = C();
    const s = submitNew('staff', 'diary');
    X.Db.reset();
    const ctx = X.Auth.build(X.Db.get('users', USERS.leader));
    const rec = X.Db.get('records', s.id);
    assert.strictEqual(X.Approval.canApprove(ctx, rec), true);
    // 記入者が「主任 美香」（空白のちがいは同じとみなす）
    ['主任 美香', '主任　美香', '主任美香'].forEach(w => {
      const r = Object.assign({}, rec, { writerName: w });
      assert.strictEqual(X.Approval.writtenBy(r, ctx), true, w);
      assert.strictEqual(X.Approval.canApprove(ctx, r), false, w + ' の書類を確認できた');
    });
    assert.strictEqual(X.Approval.writtenBy(Object.assign({}, rec, { writerName: '小林 ゆり' }), ctx), false);
    // 確認する人の候補（名前・メール・確認する人がいるか）にも入れない
    const withWriter = Object.assign({}, rec, { writerName: '主任 美香' });
    assert(X.Approval.candidates(withWriter).indexOf('主任 美香') < 0, X.Approval.candidates(withWriter).join('・'));
    assert(X.Approval.candidates(rec).indexOf('主任 美香') >= 0);
    assert.strictEqual(X.Approval.writtenBy(Object.assign({}, rec, { writerName: '' }), ctx), false);
    // 確認の入口（records.status approve）でも断る：記録の行に記入者がある形にして確かめる
    const orig = X.Db.get;
    X.Db.get = function (table, id) { const r = orig.apply(this, arguments); return table === 'records' && id === s.id && r ? Object.assign(r, { writerName: '主任 美香' }) : r; };
    try {
      as('leader');
      const e = throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: s.version }), 'SELF_APPROVE');
      assert(/記入者/.test(e.message), e.message);
      assert.strictEqual(get(s.id).approveBlock, 'own');
    } finally { X.Db.get = orig; }
    assert.strictEqual(approve('leader', s.id).status, 'approved');
  });

  test('共有の端末の記入者（見直し1）：名前の一部・ちがう書き方（「美香」「小林」「主任 美香先生」）でも、あとから別の人が記入者を選んで保存しても、前に書いた人は自分の書類として確認できない', () => {
    t.fresh();
    const ipad = (content, writerName, id, extra) => { as('ipadUsagi'); return g.api('records.save', Object.assign({ id: id || '', docType: 'diary', facilityId: f1, classId: usagi, writerName, content }, extra || {})); };
    // 名前の一部・ちがう書き方
    [['美香', 'leader'], ['主任 美香先生', 'leader'], ['小林', 'leader2'], ['ゆり先生', 'leader2']].forEach(([w, who]) => {
      const r = ipad(fullDiary({ date: uniqDate() }), w, '', { submit: true });
      assert.strictEqual(get(r.id).status, 'submitted', w);
      as(who);
      const v = get(r.id);
      assert.strictEqual(v.canApprove, false, w + ' と書いた書類を本人が確認できる');
      assert.strictEqual(v.approveBlock, 'own', w);
      throwsCode(() => g.api('records.status', { id: r.id, action: 'approve', version: v.version }), 'SELF_APPROVE');
    });
    // 主任が記入者で書く → 同じ回のうちに、ほかの先生が記入者を選んで直す：主任はまだ確認できない（確認の候補にも出ない）
    const a = ipad(fullDiary({ date: uniqDate() }), '主任 美香');
    const b = ipad(Object.assign({}, a.content, { weather: '雨' }), '先生 一郎', a.id, { baseVersion: a.version, submit: true });
    assert.strictEqual(b.writerName, '先生 一郎');
    as('leader');
    const lv = get(a.id);
    assert.strictEqual(lv.canApprove, false, '前の記入者（主任）が確認できる');
    throwsCode(() => g.api('records.status', { id: a.id, action: 'approve', version: lv.version }), 'SELF_APPROVE');
    assert(lv.candidates.indexOf('主任 美香') < 0, '前の記入者が確認の候補に出る：' + lv.candidates.join('・'));
    assert(lv.candidates.indexOf('先生 一郎') < 0);
    // 一覧の確認待ち（記録の行だけで決める）にも出さない
    as('leader');
    assert(!g.api('records.review', {}).items.some(x => x.id === a.id), '前の記入者の確認待ちの一覧に出る');
    // ほかの確認する人は確認できる
    assert.strictEqual(approve('director', a.id).status, 'approved');
    // 共有の端末には、この園の職員の名前を記入者の候補として渡す（名前だけ・共有のアカウントは入れない）
    as('ipadUsagi');
    const boot = g.api('boot', {});
    assert(boot.writers.indexOf('主任 美香') >= 0 && boot.writers.indexOf('先生 一郎') >= 0, JSON.stringify(boot.writers));
    assert(!boot.writers.some(n => /iPad/.test(n)), '共有のアカウントが候補に出る');
    assert(!JSON.stringify(boot.writers).includes('@'), 'メールアドレスを渡した');
    as('leader');
    assert.deepStrictEqual(g.api('boot', {}).writers, [], '共有でないアカウントに職員の名前の一覧を渡した');
  });

  test('直した人は確認できない設定（strict・見直し1）：園長が1人の園で園長が下書きを直した → 園長は候補から外れ、主任の「確認（園長が直したため）」で確認できる（止まったままにならない）。だれもいなければ「確認できる人なし」', () => {
    t.fresh();
    setting({ approverEdit: 'strict' });
    C().Db.update('users', USERS.director2, { status: '停止' });
    C().Db.reset(); C().Approval._people = null;
    const r = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('director');
    const d0 = get(r.id);
    g.api('records.save', { id: r.id, docType: 'incident', facilityId: d0.facilityId, classId: d0.classId, content: Object.assign({}, d0.content, { situation: d0.content.situation + '（誤字を直しました）' }), baseVersion: d0.version });
    as('staff');
    const s = g.api('records.status', { id: r.id, action: 'submit' });
    assert.strictEqual(s.status, 'submitted');
    assert(s.candidates.indexOf('園長 花子') < 0, '直した園長が確認する人に出る：' + s.candidates.join('・'));
    assert(s.candidates.indexOf('主任 美香') >= 0, s.candidates.join('・'));
    assert.strictEqual(s.noApprover, false);
    as('director');
    const dv = get(r.id);
    assert.strictEqual(dv.canApprove, false);
    assert.strictEqual(dv.approveBlock, 'edited');
    const e = throwsCode(() => g.api('records.status', { id: r.id, action: 'approve', version: dv.version }), 'EDITED_BY_APPROVER');
    assert(e.detail && e.detail.candidates.indexOf('主任 美香') >= 0, JSON.stringify(e.detail));
    assert(!g.api('records.review', {}).items.some(x => x.id === r.id), '直した園長の確認待ちに出る');
    as('leader');
    assert(g.api('records.review', {}).items.some(x => x.id === r.id), '主任の確認待ちに出ない');
    const lv = get(r.id);
    assert(lv.route.steps.some(x => /園長が直したため/.test(x.label)), JSON.stringify(lv.route.steps));
    assert.strictEqual(approve('leader', r.id).status, 'approved');
    // 主任も直していて、ほかにだれもいない：確認できる人なし（管理者に知らせる）として出る
    C().Db.update('users', USERS.leader2, { status: '停止' });
    C().Db.reset(); C().Approval._people = null;
    const r2 = make('staff', 'notice');
    ['director', 'leader'].forEach(who => {
      as(who);
      const v = get(r2.id);
      g.api('records.save', { id: r2.id, docType: 'notice', facilityId: v.facilityId, content: Object.assign({}, v.content, { body: v.content.body + '（' + who + '）' }), baseVersion: v.version });
    });
    as('staff');
    const s2 = g.api('records.status', { id: r2.id, action: 'submit' });
    assert.deepStrictEqual(s2.candidates.filter(n => /園長 花子|主任 美香/.test(n)), [], s2.candidates.join('・'));
  });

  test('書式から消した項目・列に残った「要確認」も、提出・確認を止める（見直し1）。「この項目を消す」（dropOrphans）で消せば提出できる', () => {
    t.fresh();
    const d = make('staff', 'diary', { contact: 'あすの持ち物（要確認：水着かタオルか）' });
    const d2 = make('staff', 'diary', { contact: '連絡です' });
    as('admin');
    const tid = get(d.id).templateId;
    const cur = g.api('templates.get', { id: tid });
    g.api('templates.save', { template: Object.assign({}, cur, { fields: cur.fields.filter(f => f.key !== 'contact') }) });
    as('staff');
    const v = get(d.id);
    assert.strictEqual(v.readiness.ok, false, '消した項目の「要確認」を見ていない');
    assert(v.readiness.items.some(i => i.kind === 'marker' && /今の書式にない項目/.test(i.label)), JSON.stringify(v.readiness.items));
    assert.strictEqual(C().Db.get('records', d.id).openChecks >= 0, true);
    const e = throwsCode(() => g.api('records.status', { id: d.id, action: 'submit' }), 'NEEDS_CHECK');
    assert(e.detail.items.some(i => /連絡・引き継ぎ/.test(i.label)), JSON.stringify(e.detail.items));
    // 「この項目を消す」：dropOrphans で消すと決めて保存 → 提出できる。変更の記録に残る
    const sv = g.api('records.save', { id: d.id, docType: 'diary', baseVersion: v.version, content: v.content, dropOrphans: [{ key: 'contact' }] });
    assert.strictEqual(C().Db.get('bodies', d.id).content.contact, undefined, '消すと決めたのに残った');
    assert.strictEqual(g.api('records.status', { id: d.id, action: 'submit' }).status, 'submitted');
    assert(g.api('history.list', { entity: 'records', id: d.id }).some(h => /今の書式にない項目/.test(JSON.stringify(h))), '消したことが変更の記録に出ない');
    assert(sv.version > v.version);
    // 消すと決めていない保存では、書式にない項目は残る（前からの決まり）
    as('staff');
    const v2 = get(d2.id);
    g.api('records.save', { id: d2.id, docType: 'diary', baseVersion: v2.version, content: Object.assign({}, v2.content, { weather: '雨' }) });
    assert.strictEqual(C().Db.get('bodies', d2.id).content.contact, '連絡です');
  });

  test('書式から消した項目・列・行に残った「要確認」：提出の前の確かめの印に「今の書式にない」（orphan）と、その場で消すもの（drop）を付ける。drop をそのまま消すと提出できる（見直し2・G1）', () => {
    t.fresh();
    // 項目：日誌の「連絡・引き継ぎ」を書式から消す。ふつうの項目の「要確認」には付けない
    const d = make('staff', 'diary', { contact: 'あすの持ち物（要確認：水着かタオルか）', health: '（要確認：熱）特になし' });
    as('admin');
    const tid = get(d.id).templateId;
    const cur = g.api('templates.get', { id: tid });
    g.api('templates.save', { template: Object.assign({}, cur, { fields: cur.fields.filter(f => f.key !== 'contact') }) });
    as('staff');
    const v = get(d.id);
    const oi = v.readiness.items.find(i => i.kind === 'marker' && i.key === 'contact');
    assert(oi && oi.orphan === true, '今の書式にない項目の印に orphan がない：' + JSON.stringify(v.readiness.items));
    assert.deepStrictEqual(oi.drop, { key: 'contact' });
    const ni = v.readiness.items.find(i => i.kind === 'marker' && i.key === 'health');
    assert(ni && !ni.orphan && !ni.drop, 'ふつうの項目の印に orphan が付いた：' + JSON.stringify(ni));
    // 提出で止めたときの items（NEEDS_CHECK の detail）にも付く
    const e = throwsCode(() => g.api('records.status', { id: d.id, action: 'submit' }), 'NEEDS_CHECK');
    assert(e.detail.items.some(i => i.key === 'contact' && i.orphan && i.drop && i.drop.key === 'contact'), JSON.stringify(e.detail.items));
    // drop をそのまま dropOrphans に渡して保存 → 今の書式にない項目の印はなくなる（ふつうの項目の印は残る）
    g.api('records.save', { id: d.id, docType: 'diary', baseVersion: v.version, content: v.content, dropOrphans: [oi.drop] });
    const v1 = get(d.id);
    assert(!v1.readiness.items.some(i => i.key === 'contact'), JSON.stringify(v1.readiness.items));
    assert(v1.readiness.items.some(i => i.key === 'health'));

    // 列：会議録の「担当」の列を書式から消す → drop は { key, col }
    as('leader');
    const b = g.api('templates.get', { id: 'builtin-minutes' });
    let tpl = g.api('templates.save', { template: { docType: 'minutes', facilityId: f1, name: '見直し2の会議録', fields: JSON.parse(JSON.stringify(b.fields)), print: b.print, isDefault: false } });
    const m = g.api('records.save', { docType: 'minutes', facilityId: f1, templateId: tpl.id, content: { date: '2026-11-20', kind: '職員会議', attendees: '全員', agenda: '発表会', summary: '話し合った', decisions: '決めた',
      todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組（要確認：人数）', due: '12/11' }, { task: 'プログラム印刷', owner: '主任', due: '12/9' }] } });
    const fields = JSON.parse(JSON.stringify(tpl.fields));
    fields.find(f => f.key === 'todo').columns = fields.find(f => f.key === 'todo').columns.filter(c => c.key !== 'owner');
    tpl = g.api('templates.save', { template: Object.assign({}, tpl, { fields }) });
    const mv = get(m.id);
    const ci = mv.readiness.items.find(i => i.kind === 'marker' && i.key === 'todo.0.owner');
    assert(ci && ci.orphan === true, JSON.stringify(mv.readiness.items));
    assert.deepStrictEqual(ci.drop, { key: 'todo', col: 'owner' });
    g.api('records.save', { id: m.id, docType: 'minutes', baseVersion: mv.version, content: mv.content, dropOrphans: [ci.drop] });
    assert.strictEqual(get(m.id).readiness.ok, true, JSON.stringify(get(m.id).readiness.items));

    // 行：週案の日ごとの表から「土」の行を書式で消す → drop は { key, row }
    as('leader');
    const wb = g.api('templates.get', { id: 'builtin-weekly' });
    let wt = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '見直し2の週案', fields: JSON.parse(JSON.stringify(wb.fields)), print: wb.print, isDefault: false } });
    const days = '月火水木金土'.split('').map(r => ({ row: r, activity: r === '土' ? '土曜保育（要確認：人数）' : r + '曜：劇あそび', note: '' }));
    const wk = make('leader', 'weekly', { days }, { templateId: wt.id });
    const wf = JSON.parse(JSON.stringify(wt.fields));
    wf.find(f => f.key === 'days').rows = ['月', '火', '水', '木', '金'];
    as('leader');
    wt = g.api('templates.save', { template: Object.assign({}, wt, { fields: wf }) });
    const wv2 = get(wk.id);
    const ri = wv2.readiness.items.find(i => i.kind === 'marker' && /^days\./.test(i.key) && /今の書式にない行/.test(i.label));
    assert(ri && ri.orphan === true, JSON.stringify(wv2.readiness.items));
    assert.deepStrictEqual(ri.drop, { key: 'days', row: '土' });
  });

  test('職員の手続き（止める・退職・異動）で、確認する人がいなくなる書類ができるときは、先に（dryRun の preview）とあとに（coverageWarnings）知らせる（spec 1.1-4・見直し1）', () => {
    t.fresh();
    as('admin');
    const before = C().Approval.coverage(f3).length;
    const dry = g.api('master.transition', { email: USERS.director3, kind: 'stop', dryRun: true });
    assert(dry.coverageWarnings.length > 0, '止める前の確かめに、確認する人がいなくなる書類がない');
    assert(dry.preview.some(x => /利用を止めると、確認（承認）できる人がいなくなる書類があります：こすもす保育園：保育者が作った保育日誌・/.test(x)), JSON.stringify(dry.preview));
    assert.strictEqual(C().Approval.coverage(f3).length, before, 'dryRun で職員を変えた');
    assert.strictEqual(C().Db.get('users', USERS.director3).status, '利用中');
    // 退職の日が先でも、その日のあとの形で知らせる
    const later = g.api('master.transition', { email: USERS.director3, kind: 'leave', leftAt: C().U.addDays(C().U.today(), 10), dryRun: true });
    assert(later.preview.some(x => /^退職すると、確認（承認）できる人がいなくなる書類があります/.test(x)), JSON.stringify(later.preview));
    const res = g.api('master.transition', { email: USERS.director3, kind: 'stop' });
    assert(res.coverageWarnings.some(x => /こすもす保育園：保育者が作った保育日誌/.test(x)), JSON.stringify(res.coverageWarnings));
    // 確認する人が変わらない手続き（ほかに園長・主任のいる園の保育者）では知らせない
    const quiet = g.api('master.transition', { email: USERS.staff2, kind: 'stop', dryRun: true });
    assert.deepStrictEqual(quiet.coverageWarnings, []);
    assert(!quiet.preview.some(x => /確認（承認）できる人がいなくなる/.test(x)));
  });

  test('差し戻された下書き・取り消した下書きは、その回の確認印（主任の印）も段の「済み」も出さない（画面・印刷。数えない印を確認済みに見せない。見直し1）', () => {
    t.fresh();
    setting({ 'approveRoute.minutes': 'both' });
    const m = make('staff', 'minutes', {}, { submit: true });
    approve('leader', m.id);
    as('director');
    g.api('records.status', { id: m.id, action: 'return', version: get(m.id).version, comment: '決まったことを書き足してください' });
    as('staff');
    const r = get(m.id);
    assert.strictEqual(r.status, 'returned');
    assert.deepStrictEqual(r.stamps.items, [], '差し戻された下書きに主任の印');
    assert.deepStrictEqual(r.stamps.cells.leader || [], []);
    assert(!r.route.steps.some(x => x.state === 'done'), '差し戻された下書きの段に「済み」：' + JSON.stringify(r.route.steps));
    const html = g.call('doGet', { parameter: { page: 'print', id: m.id } }).getContent();
    const d = JSON.parse(/window\.DATA = (\{[\s\S]*?\});<\/script>/.exec(html)[1]);
    assert.deepStrictEqual(d.record.stamps.cells.leader || [], [], '差し戻された下書きの印刷に主任の印');
    // 提出の取り消しも同じ
    const m2 = make('staff', 'minutes', {}, { submit: true });
    approve('leader', m2.id);
    as('staff');
    g.api('records.status', { id: m2.id, action: 'withdraw' });
    assert.deepStrictEqual(get(m2.id).stamps.items, [], '取り消した下書きに主任の印');
    // 出し直すと、主任の段は待ちから（前の回の確認は数えない）
    const re = g.api('records.status', { id: m2.id, action: 'submit' });
    assert.deepStrictEqual(get(m2.id).route.steps.map(x => x.step + ':' + x.state), ['leader:waiting', 'director:waiting'], JSON.stringify(re));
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

  test('段の確認が済んだら、残りの段の人にだけ「次の確認をお願いします」（本文に書いた文は入れない。提出のメールがオフなら送らない）', () => {
    t.fresh();
    setting({ notifySubmit: 'TRUE', 'approveRoute.diary': 'both', 'approveRoute.notice': 'director' });
    const to = (list) => [].concat.apply([], list.map(m => [].concat(m.to))).join(',').split(',').filter(Boolean).sort();
    // 両方（主任と園長）：主任が確認 → 園長の段の人（園長・副園長）にだけ。確認した主任・作った人・ほかの主任には送らない
    const s = submitNew('staff', 'diary', { children: 'ひみつZ9の姿' });
    assert.strictEqual(s.route.key, 'both');
    let n = g.state.mails.length;
    const a1 = approve('leader', s.id);
    assert.strictEqual(a1.status, 'submitted');
    let m = mailsSince(n);
    assert(m.length >= 1 && m.every(x => /次の確認をお願いします/.test(x.subject)), JSON.stringify(m.map(x => x.subject)));
    assert.deepStrictEqual(to(m), [USERS.director, USERS.director2].sort(), '次の確認のメールの宛先');
    [USERS.leader, USERS.leader2, USERS.staff].forEach(e => assert(to(m).indexOf(e) < 0, e + ' に次の確認のメールを送った'));
    m.forEach(x => {
      assert(x.subject.indexOf('ひみつZ9') < 0 && String(x.body).indexOf('ひみつZ9') < 0, '次の確認のメールに書いた文が入った');
      assert(/主任|さんが確認しました/.test(x.body), '確認した人の名前がない：' + x.body);
    });
    // 最後の段（園長）が確認したら、もう「次の確認」は送らない
    n = g.state.mails.length;
    assert.strictEqual(approve('director', s.id).status, 'approved');
    assert(!mailsSince(n).some(x => /次の確認/.test(x.subject)), '確認が終わったのに次の確認のメール：' + JSON.stringify(mailsSince(n).map(x => x.subject)));
    // 園長の流れで主任が先に確かめた（途中の確認）：園長の段の人にだけ
    const nt = submitNew('staff', 'notice');
    n = g.state.mails.length;
    assert.strictEqual(approve('leader', nt.id).status, 'submitted');
    m = mailsSince(n);
    assert(m.length >= 1 && m.every(x => /次の確認をお願いします/.test(x.subject)), JSON.stringify(m.map(x => x.subject)));
    assert.deepStrictEqual(to(m), [USERS.director, USERS.director2].sort(), '園長の流れの次の確認のメールの宛先');
    // 提出のメールがオフ（はじめの設定）なら、提出でも段の確認でも送らない
    setting({ notifySubmit: 'FALSE' });
    n = g.state.mails.length;
    const s2 = submitNew('staff', 'diary');
    approve('leader', s2.id);
    assert.strictEqual(mailsSince(n).length, 0, '提出のメールがオフなのに送った：' + JSON.stringify(mailsSince(n).map(x => x.subject)));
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
      // 作った人のメールアドレスは画面に送らない（自分のものかは mine）
      list.items.forEach(x => assert(x.mine === false && !('createdBy' in x), k + ' の一覧に自分の書類（または作った人のメールアドレス）'));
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

  test('開いているあいだに「直して確認」された：保存は REOPEN_REQUIRED（内容も直したと知らせる）。開き直して開いた版のまま送ると別保存になり、確認した人の直しは残る', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { children: 'プールで遊んだ。' });
    as('staff');
    const view = get(s.id);                       // 保育者の画面（開いた版）
    as('leader');
    const lv = get(s.id);
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: lv.version, content: Object.assign({}, lv.content, { children: '【主任が訂正】水遊び（たらい）。' }) });
    assert.strictEqual(g.api('records.status', { id: s.id, action: 'approve', version: ed.version }).status, 'approved');
    as('staff');
    const payload = { id: s.id, docType: 'diary', baseVersion: view.version, content: Object.assign({}, view.content, { health: '午後に37.4℃' }) };
    const e = throwsCode(() => g.api('records.save', payload), 'REOPEN_REQUIRED');
    assert.strictEqual(e.detail.contentChanged, true, '内容も直されたことを画面に知らせていない: ' + JSON.stringify(e.detail));
    assert(/主任/.test(e.detail.contentByName), JSON.stringify(e.detail));
    // 画面は開き直して、開いた版（baseVersion）のまま送り直す（js_review.html approvedWhileEditing）
    const ro = g.api('records.reopen', { id: s.id, reason: '健康の欄を直すため', mode: 'creator' }).record;
    assert.strictEqual(ro.version, ed.version, '開き直しで版が変わった');
    const saved = g.api('records.save', Object.assign({}, payload, { untouched: false }));
    assert.strictEqual(saved.conflictOf, s.id, '別保存にならなかった（確認した人の直しを上書きする）');
    assert(/午後に37.4/.test(saved.content.health));
    assert(/主任が訂正/.test(get(s.id).content.children), '主任の直しが消えた');
    // 確認だけ（内容は直していない）なら、開き直したあと、開いた版のまま、ふつうに保存できる（別保存にならない）
    const s2 = submitNew('staff', 'diary');
    as('staff');
    const v2 = get(s2.id);
    approve('leader', s2.id);
    as('staff');
    const p2 = { id: s2.id, docType: 'diary', baseVersion: v2.version, content: Object.assign({}, v2.content, { health: '元気' }) };
    const e2 = throwsCode(() => g.api('records.save', p2), 'REOPEN_REQUIRED');
    assert(!e2.detail.contentChanged, JSON.stringify(e2.detail));
    g.api('records.reopen', { id: s2.id, reason: '健康の欄を直すため', mode: 'creator' });
    const sv2 = g.api('records.save', Object.assign({}, p2, { untouched: false }));
    assert.strictEqual(sv2.id, s2.id);
    assert(!sv2.conflictOf, JSON.stringify(sv2.conflictOf));
    assert.strictEqual(sv2.content.health, '元気');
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
    // 差し戻しのメールは、画面のボタンと同じ名前（差し戻された書類のボタンは「直して再提出」。見直し1・G3）
    assert(/「直して再提出」を押してください/.test(m[0].body) && !/「提出する」を押して/.test(m[0].body), '差し戻しのメールのボタンの名前: ' + m[0].body);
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

  test('確認の前に作った別保存の「反映する」も、確認済みの元には REOPEN_REQUIRED（内容・版・封印・確認印は変わらない。直す（確認をやり直す）のあとは反映できる）', () => {
    t.fresh();
    const a = make('staff', 'diary', { children: '先生の1回め' });
    as('staff');
    const a2 = g.api('records.save', { id: a.id, docType: 'diary', baseVersion: a.version, content: Object.assign({}, a.content, { children: '先生の2回め' }) });
    assert(a2.version > a.version);
    // 主任が古い版から保存 → 別保存
    as('leader');
    const cp = g.api('records.save', { id: a.id, docType: 'diary', baseVersion: a.version, content: Object.assign({}, a.content, { children: '主任の古い版からの直し' }) });
    assert(cp.id !== a.id && cp.conflictOf === a.id, '別保存にならなかった：' + JSON.stringify({ id: cp.id, conflictOf: cp.conflictOf }));
    // 元の記録を提出 → 園長が確認
    as('staff');
    g.api('records.status', { id: a.id, action: 'submit' });
    const ap = approve('director', a.id);
    assert.strictEqual(ap.status, 'approved');
    C().Db.reset();
    const row0 = C().Db.get('records', a.id), body0 = C().Db.get('bodies', a.id);
    assert(body0.approvedSeal, '確認の封印がない');
    // 主任が別保存を反映しようとする → 確認済みなので断る
    as('leader');
    const e = throwsCode(() => g.api('records.applyCopy', { id: cp.id, originalVersion: ap.version }), 'REOPEN_REQUIRED');
    assert(/確認済みの書類です/.test(e.message), e.message);
    C().Db.reset();
    const row1 = C().Db.get('records', a.id), body1 = C().Db.get('bodies', a.id);
    assert.strictEqual(row1.version, row0.version, '版が変わった');
    assert.strictEqual(body1.approvedSeal, body0.approvedSeal, '封印が変わった');
    assert.strictEqual(body1.contentHash, body0.contentHash, '内容の指紋が変わった');
    assert.strictEqual(row1.status, 'approved');
    const after = get(a.id);
    assert.strictEqual(after.content.children, '先生の2回め', '確認済みの内容が別保存で書きかわった');
    assert.strictEqual(after.stamps.final, true, '確認印が消えた');
    assert.strictEqual(after.integrity || 'ok', 'ok');
    assert(!C().Db.get('records', cp.id).deleted, '反映できなかった別保存が「削除したもの」へ移った');
    // 確認をやり直すと決めて（理由つき）開き直したら、反映できる。確認のやり直しが要る状態のまま（確認済みにはもどらない）
    as('director');
    const ro = g.api('records.reopen', { id: a.id, reason: '主任の直しを入れるため', mode: 'self' }).record;
    assert.strictEqual(ro.status, 'recheck');
    as('leader');
    const done = g.api('records.applyCopy', { id: cp.id, originalVersion: ro.version });
    assert.strictEqual(done.content.children, '主任の古い版からの直し');
    assert.strictEqual(done.status, 'recheck');
    assert.strictEqual(done.stamps.final, false, '反映したあとも確認済みの印');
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
    // 確認できない書類は、直した園長の確認待ちの一覧・ホームの件数にも出さない（A の3回目の見直し：前は出ていた）
    as('director');
    assert(!g.api('records.review', {}).items.some(x => x.id === s2.id), 'strict で直した園長の確認待ちの一覧に出る');
    const cntDir = g.api('home.counts', {}).review;
    as('director2');
    assert(g.api('records.review', {}).items.some(x => x.id === s2.id), '直していない副園長の一覧に出ない');
    assert.strictEqual(g.api('home.counts', {}).review, cntDir + 1, '直した園長の件数に入っている（副園長より1件少なくない）');
    // 記録の行の印（facets.ed）は画面に送らない
    as('director');
    assert(!g.api('records.review', {}).items.concat(g.api('records.list', {}).items || []).some(x => x.facets && x.facets.ed), 'facets.ed を画面に送った');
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

  /* ===================== 6.4.2 封印・確認印・訂正（封印・確認した版・印刷と書き出し・v6 への更新） ===================== */

  const crypto = require('crypto');
  const b64 = s => Buffer.from(String(s || ''), 'base64').toString('utf8');
  const keyOf = () => JSON.parse(g.state.props.INTEGRITY_KEY).key;
  const dbRec = (id) => { C().Db.reset(); return C().Db.get('records', id); };
  const dbBody = (id) => { C().Db.reset(); return C().Db.get('bodies', id); };
  const fileIdOf = (url) => t.fileIdOf(url);
  const opsCount = (action) => { C().Db.reset(); return C().Db.all('opLog', C().Db.partName('opLog', C().U.month())).filter(o => o.action === action).length; };
  /** 印刷画面（doGet page=print）に渡したデータ */
  const printData = (id, params) => {
    const html = g.call('doGet', { parameter: Object.assign({ page: 'print', id }, params || {}) }).getContent();
    const m = /window\.DATA = (\{[\s\S]*?\});<\/script>/.exec(html);
    if (!m) throw new Error('印刷画面のデータがない: ' + html.slice(-400));
    return JSON.parse(m[1]);
  };
  /** spec 1.1-6 の並べかえた JSON（Util の canonicalJson とは別に、テストの側で作る） */
  const canon = (x) => {
    if (x === null || x === undefined) return 'null';
    if (typeof x === 'string') return JSON.stringify(x.normalize('NFC'));
    if (typeof x === 'number' || typeof x === 'boolean') return JSON.stringify(x);
    if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
    const keys = Object.keys(x).filter(k => x[k] !== undefined).map(k => [k.normalize('NFC'), x[k]]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    return '{' + keys.map(p => JSON.stringify(p[0]) + ':' + canon(p[1])).join(',') + '}';
  };
  const approveAll = (who, docType, over) => { const s = submitNew('staff', docType, over); approve(who, s.id); return s.id; };

  test('確認の封印：v1:＋64桁・確認コード（4-4）・確認した版の行（rowSeal が合う・内容が同じ・メールアドレスなし）・一覧は記録の行だけで final', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    const ap = approve('leader', s.id);
    assert.strictEqual(ap.stamps.final, true);
    assert.strictEqual(ap.integrity, 'ok');
    assert(/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(ap.stamps.code), ap.stamps.code);
    const b = dbBody(s.id);
    assert(/^v1:[0-9a-f]{64}$/.test(b.approvedSeal), b.approvedSeal);
    assert.strictEqual(ap.stamps.code, (b.approvedSeal.slice(3, 7) + '-' + b.approvedSeal.slice(7, 11)).toUpperCase());
    assert.strictEqual(ap.stamps.footer, '版' + ap.version + '・確認コード ' + ap.stamps.code);
    assert.strictEqual(ap.stamps.watermark, '');
    const rows = C().Approval.snapshotRows(s.id);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(C().Approval.verifyRow(rows[0]), 'ok');
    assert.strictEqual(canon(rows[0].content), canon(b.content));
    assert.strictEqual(rows[0].seal, b.approvedSeal);
    assert.strictEqual(rows[0].version, ap.version);
    assert(!/@example-hoiku\.jp/.test(JSON.stringify(rows[0])), '確認した版の行にメールアドレス');
    // 一覧：記録の内容を読まずに final とコード
    as('staff');
    g.resetIo();
    const it = g.api('records.list', { limit: 200 }).items.find(x => x.id === s.id);
    assert.deepStrictEqual(it.stamps, { final: true, code: ap.stamps.code, by: '主任 美香' });
    assert.strictEqual(g.io('記録の内容').reads, 0, '一覧が記録の内容を読んだ');
    assert.strictEqual(it.approvals, undefined, '一覧に確認の記録（メールアドレスつき）が出た');
    // 確認した版を開く
    const v = g.api('records.version', { id: s.id, version: ap.version });
    assert.strictEqual(v.integrity, 'ok');
    assert.strictEqual(v.code, ap.stamps.code);
    assert.strictEqual(canon(v.content), canon(b.content));
  });

  test('封印は Node の HMAC と同じ（はなちゃん🌸・ＡＢＣ１２３・=SUM(A1)・先頭の \' がシートを通っても変わらない）', () => {
    t.fresh();
    const over = { children: 'はなちゃん🌸が笑った', activities: 'ＡＢＣ１２３', support: '=SUM(A1)', health: "'特になし" };
    const s = submitNew('staff', 'diary', over);
    approve('leader', s.id);
    const r = dbRec(s.id), b = dbBody(s.id);
    Object.keys(over).forEach(k => assert.strictEqual(b.content[k], over[k], k + ' がシートを通って変わった'));
    const entries = r.approvals.filter(a => a.type === 'approve' && a.version === r.version && a.cycle === r.cycle).map(a => ({
      step: a.step, role: a.role, roleLabel: a.roleLabel, title: a.title || '', name: a.name, at: a.at, comment: a.comment || '', edited: !!a.edited,
      proxy: a.proxy || '', delegateOf: a.delegateOf || '', pendingAtApproval: a.pendingAtApproval || []
    }));
    assert.strictEqual(entries.length, 1);
    const payload = { v: 1, id: r.id, docType: 'diary', facilityId: r.facilityId, classId: r.classId, templateId: r.templateId || '', stage: '',
      content: b.content, approvedVersion: r.version, approvals: entries, reopen: null, planSeal: null };
    const want = 'v1:' + crypto.createHmac('sha256', keyOf()).update(canon(payload), 'utf8').digest('hex');
    assert.strictEqual(b.approvedSeal, want);
    assert.strictEqual(C().Approval.SEAL_VECTOR, C().Approval.selfCheck().find(x => x.key === 'sealVector').ok ? C().Approval.SEAL_VECTOR : 'ちがう');
  });

  test('アプリの外での書きかえに気づく：内容のセル・確認した人の名前・確認した版の数・確認した版の行（印は出さず、一覧も final でなくなる）', () => {
    t.fresh();
    // 1) 内容のセルをシートで書きかえた
    const a = approveAll('leader', 'diary');
    C().Db.update('bodies', a, { content: Object.assign({}, dbBody(a).content, { children: 'シートで書きかえた' }) });
    C().Db.reset();
    as('staff');
    const before = g.api('records.list', { limit: 200 }).items.find(x => x.id === a);
    assert.strictEqual(before.stamps.final, true, '開く前の一覧は、記録の行の値だけで決める');
    const ops0 = opsCount('確認後にアプリの外で内容が変わっていた');
    const got = get(a);
    assert.strictEqual(got.integrity, 'changed-outside');
    assert.strictEqual(got.stamps.final, false);
    assert.deepStrictEqual(got.stamps.items, [], '確認印を出した');
    assert.strictEqual(got.stamps.code, '');
    get(a);
    assert.strictEqual(opsCount('確認後にアプリの外で内容が変わっていた') - ops0, 1, '操作記録は1日1回');
    g.resetIo();
    assert.strictEqual(g.api('records.list', { limit: 200 }).items.find(x => x.id === a).stamps.final, false, '開いたあとの一覧が final のまま');
    assert.strictEqual(g.io('記録の内容').reads, 0);
    const docx = b64(g.api('export.record', { id: a, format: 'docx' }).data);
    assert(docx.indexOf('確認：') < 0 && docx.indexOf('確認コード') < 0, 'Word に確認印が出た');
    as('admin');
    assert.strictEqual(g.api('home.counts', {}).integrity, 1, '管理者のホームのお知らせ');
    // 2) 確認した人の名前
    const b = approveAll('leader', 'diary');
    const rb = dbRec(b);
    rb.approvals[rb.approvals.length - 1].name = '別の人';
    C().Db.update('records', b, { approvals: rb.approvals });
    as('staff');
    assert.strictEqual(get(b).integrity, 'changed-outside', '確認した人の名前の書きかえ');
    // 3) 確認した版の数
    const c = approveAll('leader', 'diary');
    C().Db.update('records', c, { approvedVersion: dbRec(c).version + 1 });
    assert.strictEqual(get(c).integrity, 'changed-outside', '確認した版の書きかえ');
    // 4) 確認した版の行
    const d = approveAll('leader', 'diary');
    const row = C().Approval.snapshotRows(d)[0];
    C().Db.update('approvedVersions', row.id, { content: Object.assign({}, row.content, { weather: '雪' }) }, C().Db.partName('approvedVersions', row.at.slice(0, 4)));
    C().Db.reset();
    as('staff');
    assert.strictEqual(g.api('records.version', { id: d, version: row.version }).integrity, 'changed-outside', '確認した版の行の書きかえ');
    // 今の版がその確認した版なので、開いた画面・印刷も確認した版の行の封印を確かめる（書きかえられたタイトル・書式を出さない。
    // 統合のときの見直し：前は記録だけを見て ok だった）
    const gd = get(d);
    assert.strictEqual(gd.integrity, 'changed-outside', '確認した版の行の書きかえに、開いた画面が気づかない');
    assert.strictEqual(gd.stamps.final, false, '書きかえられた確認した版の行で、確認印を出した');
    // 元に戻したら、また確認印が出る
    C().Db.update('bodies', a, { content: rows0Content(a) });
    as('staff');
    assert.strictEqual(get(a).stamps.final, true, '元に戻したのに final にならない');
    as('admin');
    assert.strictEqual(g.api('home.counts', {}).integrity, 2);
    function rows0Content(id) { return C().Approval.snapshotRows(id)[0].content; }
  });

  test('保存の途中で止まった：次に開くと直る（repaired・管理者へのお知らせなし）。同じ saveId は別保存にならない。確認済みなら再確認待ち（保存の途中で止まったため）', () => {
    t.fresh();
    const s = make('staff', 'diary');
    as('staff');
    const content = Object.assign({}, s.content, { children: '途中で止まった保存' });
    g.state.failAfter = { table: 'bodies', op: 'update' };
    const quiet = console.error; console.error = () => {};
    try {
      assert.notStrictEqual(tryCode(() => g.api('records.save', { id: s.id, docType: 'diary', baseVersion: s.version, saveId: 'S-torn-1', content })), 'OK');
    } finally { console.error = quiet; g.state.failAfter = null; }
    assert.strictEqual(dbRec(s.id).version, s.version, '記録の行は前の版のまま（止まった）');
    assert.strictEqual(dbBody(s.id).bodyVersion, s.version + 1);
    const ops0 = opsCount('確認後にアプリの外で内容が変わっていた');
    const fixed = get(s.id);
    assert.strictEqual(fixed.integrity, 'repaired');
    assert.strictEqual(fixed.version, s.version + 1);
    assert.strictEqual(fixed.content.children, '途中で止まった保存');
    assert.strictEqual(opsCount('確認後にアプリの外で内容が変わっていた'), ops0, '外での書きかえとして記録した');
    assert(opsCount('保存の途中で止まった記録を直した') >= 1);
    assert.strictEqual(get(s.id).integrity, 'ok');
    const again = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: s.version, saveId: 'S-torn-1', content });
    assert(!again.conflict, '同じ保存のやり直しが別保存になった');
    assert.strictEqual(again.version, s.version + 1);
    as('admin');
    assert.strictEqual(g.api('home.counts', {}).integrity, 0);
    // 確認済みの記録で、内容だけ新しい版になっていた → 再確認待ち
    const ap = approveAll('leader', 'diary');
    const v = dbRec(ap).version;
    const c2 = Object.assign({}, dbBody(ap).content, { weather: '雨' });
    C().Db.update('bodies', ap, { content: c2, bodyVersion: v + 1, contentHash: C().RecordLife.hashOf(c2) });
    as('staff');
    const r = get(ap);
    assert.strictEqual(r.integrity, 'repaired');
    assert.strictEqual(r.status, 'recheck');
    assert.strictEqual(r.version, v + 1);
    assert(g.api('history.list', { entity: 'records', id: ap }).some(x => /保存の途中で止まったため/.test(x.action)), '変更の記録に理由がない');
  });

  test('保存の途中で止まった（ほかの先生が日付も直した保存）：直すときに件名・書類の枠・保存した人も前に進める。その先生が同じ保存を送り直しても、自分の別保存にならない', () => {
    t.fresh();
    const s = make('staff', 'diary');
    const d2 = C().U.addDays(s.content.date, 1);
    as('staffAll');
    const p = { id: s.id, docType: 'diary', baseVersion: s.version, saveId: 'S-torn-other-1', content: Object.assign({}, s.content, { date: d2, children: '日付を直して、書き足した' }) };
    g.state.failAfter = { table: 'bodies', op: 'update' };
    const quiet = console.error; console.error = () => {};
    try { assert.notStrictEqual(tryCode(() => g.api('records.save', p)), 'OK'); } finally { console.error = quiet; g.state.failAfter = null; }
    assert.strictEqual(dbRec(s.id).version, s.version, '記録の行は前の版のまま（止まった）');
    // 主任が開く → 直る
    as('leader');
    const fixed = get(s.id);
    assert.strictEqual(fixed.integrity, 'repaired');
    assert.strictEqual(fixed.date, d2);
    const row = dbRec(s.id);
    assert(row.title.indexOf(C().U.md(d2)) >= 0, '件名が前の日付のまま: ' + row.title);
    assert(String(row.slotKey).indexOf(d2) >= 0, '書類の枠が前の日付のまま: ' + row.slotKey);
    assert.strictEqual(row.lastSaveBy, USERS.staffAll, '保存した人が前のまま');
    assert.strictEqual(row.contentBy, USERS.staffAll);
    // その先生が「もう一度保存する」（同じ saveId）→ 同じ保存として扱う（別保存を作らない）
    as('staffAll');
    const again = g.api('records.save', p);
    assert.strictEqual(again.id, s.id);
    assert(!again.conflict && !again.conflictOf, '自分の保存のやり直しが別保存になった');
    C().Db.reset();
    assert(!C().Db.all('records').some(r => r.conflictOf === s.id && !r.deleted), '別保存ができた');
  });

  test('タイトル・日付の書きかえでは封印は外れない（クラスの名前・自動のタイトル）。開く・印刷は確認したときのタイトル', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    const ap = approve('leader', s.id);
    C().Db.update('classes', usagi, { name: 'うさぎ2組' });
    C().Db.update('records', s.id, { title: 'うさぎ2組 の日誌（自動のタイトルをやり直した）', summary: 'ちがう要約', date: '2020-01-01' });
    C().Db.reset();
    as('staff');
    const r = get(s.id);
    assert.strictEqual(r.integrity, 'ok');
    assert.strictEqual(r.stamps.final, true);
    assert.strictEqual(r.title, ap.title, '確認したときのタイトル');
    assert.strictEqual(printData(s.id).record.title, ap.title);
    assert.strictEqual(g.api('records.list', { limit: 300, from: '2000-01-01' }).items.find(x => x.id === s.id).stamps.final, true);
  });

  test('訂正のあと：前に確認した版から変わったところ（sinceApproved）・再確認待ち・次の final の下に「版N を訂正：理由」', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    const ap = approve('leader', s.id);
    as('staff');
    const re = g.api('records.reopen', { id: s.id, reason: '欠席の人数のまちがい', mode: 'creator' }).record;
    assert.strictEqual(re.stamps.watermark, '下書き');
    const ed = g.api('records.save', { id: s.id, docType: 'diary', baseVersion: re.version, content: Object.assign({}, re.content, { attendance: '在籍12名／出席10名／欠席2名（発熱）' }) });
    assert(ed.sinceApproved.some(x => x.key === 'attendance' && x.label === '出欠' && /出席10名/.test(x.after)), JSON.stringify(ed.sinceApproved));
    assert.strictEqual(ed.previous.version, ap.version);
    assert.strictEqual(ed.reopenReason, '欠席の人数のまちがい');
    const sub = g.api('records.status', { id: s.id, action: 'submit' });
    assert.strictEqual(sub.status, 'recheck');
    assert.strictEqual(sub.stamps.watermark, '確認前');
    const fin = approve('leader', s.id);
    assert.strictEqual(fin.stamps.final, true);
    assert(fin.stamps.footer.indexOf('版' + fin.version + '（版' + ap.version + 'を訂正：欠席の人数のまちがい）') === 0, fin.stamps.footer);
    assert(printData(s.id).record.stamps.footer.indexOf('を訂正：欠席の人数のまちがい') >= 0);
    assert.strictEqual(C().Approval.snapshotRows(s.id).length, 2);
  });

  test('保護者向けの連絡：確認済みは手紙の形で確認コード・確認印なし、確認前は透かし。園の控えは確認印と確認コード。ドキュメントは手紙の文から始まり、説明に「編集用のコピー」', () => {
    t.fresh();
    const s = submitNew('staff', 'notice');
    as('staff');
    const pre = printData(s.id);
    assert.strictEqual(pre.record.stamps.watermark, '確認前');
    assert.strictEqual(pre.record.stamps.parents, true);
    const ap = approve('director', s.id);
    assert.strictEqual(ap.stamps.final, true);
    as('staff');
    const pd = printData(s.id);
    assert.strictEqual(pd.printStyle, 'letter');
    assert.strictEqual(pd.record.stamps.watermark, '');
    assert(!pd.archive, '園の控えではない');
    const ar = printData(s.id, { mode: 'archive' });
    assert.strictEqual(ar.archive, true);
    assert.strictEqual(ar.mode, 'sheet');
    assert(ar.record.stamps.footer.indexOf('確認コード ' + ap.stamps.code) >= 0);
    assert.strictEqual(ar.record.stamps.cells.director.length, 1);
    const docx = b64(g.api('export.record', { id: s.id, format: 'docx' }).data);
    assert(docx.indexOf('確認コード') < 0 && docx.indexOf('確認：') < 0, '保護者向けの Word に確認印');
    const gd = g.api('export.record', { id: s.id, format: 'gdoc' });
    const f = g.drive.peek(fileIdOf(gd.url));
    const text = g.drive.docText(f.doc);
    assert.strictEqual(text.split('\n')[0], C().U.dateJa(s.content.date), text.slice(0, 80));
    assert(/編集用のコピー/.test(f.description || ''), f.description);
    // 確認前の連絡文の Word・PDF の名前は「_確認前」
    const s2 = submitNew('staff', 'notice');
    as('staff');
    assert(/_確認前\.pdf$/.test(g.api('export.record', { id: s2.id, format: 'pdf' }).name));
    assert(/_版\d+_確認済み\.pdf$/.test(g.api('export.record', { id: s.id, format: 'pdf' }).name));
  });

  test('確認したときの書式で出す：書式から天気を消し、子どもの姿の名前を変えても、画面・印刷・Word・CSV に天気と子どもの姿。下書きは（今の書式にない項目）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { weather: '晴れのち雨' });
    approve('leader', s.id);
    const d = make('staff', 'diary', { weather: 'くもり' });
    // この記録が使っている書式（標準なら、園のいつも使う書式を作る）から天気を消し、子どもの姿の名前を変える（法人共通の書式は管理者）
    as('admin');
    const tid = get(s.id).templateId;
    assert.strictEqual(get(d.id).templateId, tid);
    const cur = String(tid).indexOf('builtin-') === 0 ? null : g.api('templates.get', { id: tid });
    const fields = JSON.parse(JSON.stringify(cur ? cur.fields : C().DOC_TYPES.diary.fields)).filter(f => f.key !== 'weather')
      .map(f => f.key === 'children' ? Object.assign(f, { label: '子どもの様子' }) : f);
    g.api('templates.save', { template: cur ? Object.assign({}, cur, { fields }) : { docType: 'diary', facilityId: f1, name: '園の日誌', fields, isDefault: true } });
    as('staff');
    assert(!get(d.id).template.fields.some(f => f.key === 'weather'), '書式から天気が消えていない');
    const r = get(s.id);
    assert.strictEqual(r.templatePinned, true);
    assert.strictEqual(r.stamps.final, true);
    const lab = (rec, k) => (rec.template.fields.find(f => f.key === k) || {}).label;
    assert.strictEqual(lab(r, 'weather'), '天気');
    assert.strictEqual(lab(r, 'children'), '子どもの姿');
    const pd = printData(s.id);
    assert.strictEqual(lab(pd, 'weather') || lab({ template: pd.template }, 'weather'), '天気');
    assert.strictEqual(pd.record.content.weather, '晴れのち雨');
    const docx = b64(g.api('export.record', { id: s.id, format: 'docx' }).data);
    assert(docx.indexOf('天気') >= 0 && docx.indexOf('晴れのち雨') >= 0 && docx.indexOf('子どもの姿') >= 0, 'Word に確認したときの項目がない');
    const csv = g.api('export.list', { format: 'csv', docType: 'diary' });
    const csvText = b64(csv.data);
    assert(csvText.indexOf('天気') >= 0 && csvText.indexOf('晴れのち雨') >= 0 && csvText.indexOf('子どもの姿') >= 0, 'CSV に天気・子どもの姿がない');
    // 下書き：今の書式にない項目も落とさない
    const dr = get(d.id);
    assert.strictEqual(dr.templatePinned, false);
    assert(dr.orphans.some(f => f.key === 'weather' && f.label === '（今の書式にない項目）天気'), JSON.stringify(dr.orphans));
    const dp = printData(d.id);
    assert(dp.template.fields.some(f => f.key === 'weather' && /今の書式にない項目/.test(f.label)), '印刷に今の書式にない項目がない');
    assert(b64(g.api('export.record', { id: d.id, format: 'docx' }).data).indexOf('（今の書式にない項目）天気') >= 0);
  });

  test('確認した版を印刷：再確認待ちのあいだも、版N を確認印と確認コードつきで（いまの版は訂正中）。今の版は透かし「確認前」。見られない人は NOT_FOUND', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { weather: '晴れ' });
    const ap = approve('leader', s.id);
    as('director');
    const re = g.api('records.reopen', { id: s.id, reason: '天気のまちがい', mode: 'self' }).record;
    assert.strictEqual(re.status, 'recheck');
    g.api('records.save', { id: s.id, docType: 'diary', baseVersion: re.version, content: Object.assign({}, re.content, { weather: '雪' }) });
    as('staff');
    const pv = printData(s.id, { version: ap.version });
    assert.strictEqual(pv.record.stamps.final, true);
    assert.strictEqual(pv.record.stamps.code, ap.stamps.code);
    assert(/版\d+（確認済み）・いまの版は訂正中/.test(pv.record.stamps.band), pv.record.stamps.band);
    assert.strictEqual(pv.record.content.weather, '晴れ');
    assert.strictEqual(pv.record.stamps.watermark, '');
    const now = printData(s.id);
    assert.strictEqual(now.record.stamps.watermark, '確認前');
    assert.strictEqual(now.record.content.weather, '雪');
    const vdocx = g.api('export.record', { id: s.id, format: 'docx', version: ap.version });
    assert(/_確認した版\.docx$/.test(vdocx.name) && b64(vdocx.data).indexOf('確認コード ' + ap.stamps.code) >= 0 && b64(vdocx.data).indexOf('晴れ') >= 0);
    as('staff2');
    throwsCode(() => g.api('records.version', { id: s.id, version: ap.version }), 'NOT_FOUND');
    assert(/見つからないか/.test(g.call('doGet', { parameter: { page: 'print', id: s.id, version: String(ap.version) } }).getContent()));
  });

  test('画面に渡すものに確認した人のメールアドレス・封印の鍵が入らない（開く・一覧・確認待ち・確認した版・印刷・件数・設定・点検）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    const s2 = submitNew('staff', 'diary');
    as('leader');
    g.api('records.status', { id: s2.id, action: 'return', version: s2.version, comment: '理由' });
    const key = keyOf();
    const emails = /(shunin|encho|leader|director|admin|hq)[^"]*@example-hoiku\.jp/;
    const look = (label, x) => {
      const text = JSON.stringify(x);
      assert(text.indexOf(key) < 0, label + ' に封印の鍵');
      const y = JSON.parse(text);
      const strip = (o) => { if (o && typeof o === 'object') { delete o.createdBy; delete o.updatedBy; Object.keys(o).forEach(k => strip(o[k])); } };
      strip(y);
      if (y && y.template) delete y.template;
      assert(!emails.test(JSON.stringify(y)), label + ' に確認した人のメールアドレス: ' + (emails.exec(JSON.stringify(y)) || [])[0]);
    };
    ['staff', 'leader', 'director', 'admin'].forEach(who => {
      as(who);
      look(who + ' get', get(s.id));
      look(who + ' get（差し戻し）', get(s2.id));
      look(who + ' list', g.api('records.list', { limit: 200 }));
      look(who + ' review', g.api('records.review', {}));
      look(who + ' version', g.api('records.version', { id: s.id }));
      look(who + ' print', printData(s.id));
      look(who + ' counts', g.api('home.counts', {}));
      // 変更の記録（確認・差し戻しも入る）も名前だけ
      look(who + ' history', g.api('history.list', { entity: 'records', id: s.id }));
      look(who + ' history（差し戻し）', g.api('history.list', { entity: 'records', id: s2.id }));
    });
    as('admin');
    assert(JSON.stringify(g.api('settings.get', {})).indexOf(key) < 0, '設定に封印の鍵');
    assert(JSON.stringify(C().SelfTest.run()).indexOf(key) < 0, '点検の結果に封印の鍵');
    C().Db.reset();
    const sheets = g.db().getSheets().map(sh => JSON.stringify(sh.data)).join('\n');
    assert(sheets.indexOf(key) < 0, 'シートに封印の鍵');
  });

  test('動作の点検（Approval.selfCheck）：鍵・封印の既知の値・確認した版の行。行を書きかえると見つかる', () => {
    t.fresh();
    approveAll('leader', 'diary');
    let res = C().Approval.selfCheck();
    assert(res.every(x => x.ok), JSON.stringify(res));
    const row = C().Db.all('approvedVersions', C().Db.partName('approvedVersions', C().U.today().slice(0, 4))).slice(-1)[0];
    C().Db.update('approvedVersions', row.id, { meta: Object.assign({}, row.meta, { title: '書きかえ' }) }, C().Db.partName('approvedVersions', C().U.today().slice(0, 4)));
    C().Db.reset();
    res = C().Approval.selfCheck();
    const sn = res.find(x => x.key === 'snapshots');
    assert(!sn.ok && /合わない行 1/.test(sn.detail), JSON.stringify(sn));
  });

  test('v6への更新（確認のしるし）：前の版の確認済みは封印して final（前の版での確認）。管理者が自分で・管理者だけ・確認のあとに直した → 再確認待ち。振り返りの空の週案は計画の確認。2回動かしても変わらない・シートの保護', () => {
    const { createGas } = require('../gas-mock');
    const V5 = require('../fixtures/v5-snapshot.json');
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    const quiet = console.log; console.log = () => {};
    try { h.call('setup'); } finally { console.log = quiet; }
    t.loadSheets(h, JSON.parse(JSON.stringify(V5.sheets)));
    ['INTEGRITY_KEY', 'OWNER_EMAIL', 'MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.context.Setup.dropTriggers();
    const X = h.context;
    const run = () => h.withContext({ call: 'menu', user: USERS.admin }, () => X.Setup.migrateV6());
    assert.strictEqual(run().state, 'done');
    X.Db.reset();
    const rec = id => X.Db.get('records', id);
    const body = id => X.Db.get('bodies', id);
    // 前の版の確認済み（先生 → 主任）：封印して final
    const L = rec('R-v5-legacy');
    assert.strictEqual(L.status, 'approved');
    assert.strictEqual(L.approvedVersion, 1);
    assert.strictEqual(L.sealState, 'ok');
    assert(/^v1:[0-9a-f]{64}$/.test(body('R-v5-legacy').approvedSeal));
    h.as('sensei@example-hoiku.jp');
    const lg = h.api('records.get', { id: 'R-v5-legacy' });
    assert.strictEqual(lg.integrity, 'ok');
    assert.strictEqual(lg.stamps.final, true);
    assert(lg.stamps.items.length === 1 && lg.stamps.items[0].legacy === true && /主任 美香/.test(lg.stamps.items[0].label), JSON.stringify(lg.stamps.items));
    assert.strictEqual(lg.stamps.code, L.approvedCode);
    assert.strictEqual(h.api('records.get', { id: 'R-v5-incident' }).stamps.final, true);
    // 自分で確認・管理者だけ・確認のあとに直した → 再確認待ち
    ['R-v5-admin-self', 'R-v5-admin-only', 'R-v5-edited'].forEach(id => assert.strictEqual(rec(id).status, 'recheck', id));
    const hist = X.Db.all('history', X.Db.partName('history', X.U.today().slice(0, 4))).filter(x => x.entityId === 'R-v5-admin-self').map(x => x.action);
    assert(hist.indexOf('確認のやり直しが必要（自分で確認していたため）') >= 0, hist.join(' / '));
    // 管理者が作って自分で確認した日誌：管理者は確認できない（再確認待ちのまま、ほかの人が確認する）
    h.as(USERS.admin);
    const self = h.api('records.get', { id: 'R-v5-admin-self' });
    assert.strictEqual(self.canApprove, false);
    assert.strictEqual(self.stamps.final, false);
    // 振り返りが空の週案：計画の確認（stage=plan・planSeal）
    const W = rec('R-v5-weekly');
    assert.strictEqual(W.stage, 'plan');
    assert(X.Approval.planSealOf(body('R-v5-weekly')), '計画の確認がない');
    h.as('sensei@example-hoiku.jp');
    const wk = h.api('records.get', { id: 'R-v5-weekly' });
    assert.strictEqual(wk.integrity, 'ok');
    assert.strictEqual(wk.stageStatus.plan, 'approved');
    assert.strictEqual(wk.stamps.final, false);
    assert.strictEqual(wk.canEdit, true, '振り返りは書ける');
    // 確認待ちは提出の回1（前の版の確認はもう数えない）
    assert.strictEqual(rec('R-v5-submitted').cycle, 1);
    const snaps = () => { X.Db.reset(); return X.Db.parts('approvedVersions').reduce((n, p) => n + X.Db.all('approvedVersions', X.Db.partName('approvedVersions', p)).length, 0); };
    assert.strictEqual(snaps(), 3, '確認した版の行（前の版の確認済み・ヒヤリハット・週案の計画）');
    // シートの保護（警告だけ）
    const pr = h.db().getSheetByName('記録').getProtections('SHEET');
    assert(pr.length === 1 && pr[0].isWarningOnly(), '記録のシートの保護');
    assert(h.db().getSheetByName('確認した版_' + X.U.today().slice(0, 4)).getProtections('SHEET').length === 1);
    // もう一度動かしても変わらない
    const dump = () => ['記録', '記録の内容'].map(n => JSON.stringify(h.db().getSheetByName(n).data)).join('\n');
    const once = dump();
    assert.strictEqual(run().state, 'done');
    assert.strictEqual(dump(), once, 'もう一度動かしたら変わった');
    assert.strictEqual(snaps(), 3, '確認した版の行がふえた');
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

  /* ===================== 6.4.4 計画と振り返り ===================== */

  /** 計画を書いて（振り返りは空）提出し、主任が確認する → 確認したあとの記録（主任が開いた形） */
  const planApproved = (docType, over) => {
    as('staff');
    const dt = C().DOC_TYPES[docType];
    const date = uniqSlotDate(docType);
    const content = fullContent(docType, Object.assign({ [dt.dateKey]: docType === 'monthly' ? date.slice(0, 7) : date }, over || {}), { plan: true });
    const s = g.api('records.save', { docType, facilityId: f1, classId: dt.perClass ? usagi : '', content, submit: true });
    assert.strictEqual(s.status, 'submitted', docType + ' の計画を提出できない: ' + JSON.stringify(s.submitBlocked || s.readiness));
    assert.strictEqual(s.stage, 'plan');
    return approve('leader', s.id);
  };
  const saveAs = (who, rec, over) => { as(who); return g.api('records.save', { id: rec.id, docType: rec.docType, baseVersion: rec.version, content: Object.assign({}, rec.content, over) }); };

  test('週案：計画を確認すると計画の確認（planSeal）。振り返りだけ、または「実際・変更」（水）だけを書くと、計画の印はそのまま振り返りの段階（下書き）へ', () => {
    t.fresh();
    const p = planApproved('weekly');
    assert.strictEqual(p.status, 'approved');
    assert.strictEqual(p.stage, 'plan');
    assert.strictEqual(p.stamps.final, false, '計画だけの確認は final ではない');
    assert.deepStrictEqual(p.stamps.rows.map(r => [r.label, r.done]), [['計画の確認', true], ['振り返りの確認', false]]);
    assert(/振り返り/.test(p.stamps.band) && !p.stamps.watermark, JSON.stringify([p.stamps.band, p.stamps.watermark]));
    assert.deepStrictEqual(p.stageStatus, { plan: 'approved', review: 'notyet' });
    assert.strictEqual(p.locked, false);
    assert.strictEqual(p.planLocked, true);
    const ps = C().Approval.planSealOf(dbBody(p.id));
    assert(ps && /^v1:[0-9a-f]{64}$/.test(ps.seal) && ps.version === p.version, JSON.stringify(ps));
    assert.strictEqual(JSON.stringify(ps.parts.cols), JSON.stringify({ days: ['actual'] }));
    as('staff');
    assert.strictEqual(get(p.id).canEdit, true, '振り返りを書けない');
    // 「実際・変更」の列（水）だけ
    const days = p.content.days.map(r => r.row === '水' ? Object.assign({}, r, { actual: '雨のため室内でリズム遊び' }) : r);
    const e1 = saveAs('staff', p, { days });
    assert.strictEqual(e1.status, 'draft');
    assert.strictEqual(e1.stage, 'review');
    assert.strictEqual(e1.stageMoved, true);
    assert.strictEqual(e1.integrity, 'ok');
    assert.strictEqual(e1.stamps.rows[0].done, true, '計画の確認印が外れた');
    assert.deepStrictEqual(e1.stageStatus, { plan: 'approved', review: 'draft' });
    assert(g.api('history.list', { entity: 'records', id: p.id }).some(h => h.action === '振り返りを書きはじめる'));
    // 振り返り（評価・反省）だけ：別の週案
    const q = planApproved('weekly');
    const e2 = saveAs('staff', q, { reflection: '雨の日の過ごし方を見直したい。' });
    assert.strictEqual(e2.stage, 'review');
    assert.strictEqual(e2.stamps.rows[0].done, true);
    // 振り返りが空のまま提出 → NEEDS_CHECK（評価・反省）
    as('staff');
    const nc = throwsCode(() => g.api('records.status', { id: p.id, action: 'submit' }), 'NEEDS_CHECK');
    assert(nc.detail.items.some(i => i.kind === 'required' && i.key === 'reflection'), JSON.stringify(nc.detail.items));
    // ねらい（計画の部分）を直す → REOPEN_REQUIRED（計画）
    const rr = throwsCode(() => saveAs('staff', e1, { aim: 'ねらいを変えた' }), 'REOPEN_REQUIRED');
    assert.strictEqual(rr.detail.stage, 'plan');
    assert(/計画を直す/.test(rr.message), rr.message);
    // 振り返りを書いて提出 → 確認待ち（再確認待ちではない）→ 確認で final・2段の印
    const e3 = saveAs('staff', e1, { reflection: '室内での遊びも楽しめた。' });
    const sub = g.api('records.status', { id: p.id, action: 'submit' });
    assert.strictEqual(sub.status, 'submitted');
    assert.strictEqual(sub.stage, 'review');
    const fin = approve('leader', p.id);
    assert.strictEqual(fin.status, 'approved');
    assert.strictEqual(fin.stamps.final, true);
    assert.deepStrictEqual(fin.stamps.rows.map(r => r.done), [true, true]);
    assert(/^版\d+・確認コード [0-9A-F]{4}-[0-9A-F]{4}$/.test(fin.stamps.footer), fin.stamps.footer);
    assert.deepStrictEqual(fin.stageStatus, { plan: 'approved', review: 'approved' });
    assert.strictEqual(fin.version, e3.version);
    const b = dbBody(p.id);
    assert(b.approvedSeal !== b.planSeal.seal, '振り返りの封印が計画の封印と同じ');
    assert.strictEqual(C().Approval.snapshotRows(p.id).map(r => r.stage).sort().join(','), 'plan,review');
    // final のあとは、振り返りも直せない
    throwsCode(() => saveAs('staff', fin, { reflection: '直したい' }), 'REOPEN_REQUIRED');
    // 一覧：final
    assert.strictEqual(g.api('records.list', { limit: 300, from: '2000-01-01' }).items.find(x => x.id === p.id).stamps.final, true);
    // 計画の部分をシートで書きかえると気づく
    const c3 = Object.assign({}, dbBody(q.id).content, { aim: 'シートで変えたねらい' });
    C().Db.update('bodies', q.id, { content: c3, contentHash: C().RecordLife.hashOf(c3) });
    as('staff');
    assert.strictEqual(get(q.id).integrity, 'changed-outside', '計画の部分の書きかえに気づかない');
  });

  test('月案・行事（当日の変更）も同じ：振り返りの部分だけなら計画の印はそのまま。振り返りを書いて確認すると final。計画の部分は開き直しが要る', () => {
    t.fresh();
    [['monthly', { reflection: '' }, { reflection: '月の終わりの評価・反省。' }, 'aim'],
      ['event', { changes: '雨のため体育館で行った。' }, { review: '子どもたちが楽しめた。' }, 'purpose']].forEach(([docType, first, rest, planKey]) => {
      const p = planApproved(docType);
      assert.strictEqual(p.stamps.rows[0].done, true, docType);
      const e1 = saveAs('staff', p, Object.assign({}, first, docType === 'monthly' ? { reflection: '途中まで書いた反省。' } : {}));
      assert.strictEqual(e1.stage, 'review', docType);
      assert.strictEqual(e1.status, 'draft', docType);
      assert.strictEqual(e1.stamps.rows[0].done, true, docType + ' の計画の印');
      if (docType === 'event') {
        // 当日の変更だけでは出せない（振り返りが要る）
        const nc = throwsCode(() => g.api('records.status', { id: p.id, action: 'submit' }), 'NEEDS_CHECK');
        assert(nc.detail.items.some(i => i.key === 'review'), JSON.stringify(nc.detail.items));
      }
      throwsCode(() => saveAs('staff', e1, { [planKey]: '変えた' }), 'REOPEN_REQUIRED');
      const e2 = saveAs('staff', e1, rest);
      assert.strictEqual(g.api('records.status', { id: p.id, action: 'submit' }).status, 'submitted', docType);
      const fin = approve('leader', p.id);
      assert.strictEqual(fin.stamps.final, true, docType);
      assert.deepStrictEqual(fin.stamps.rows.map(r => r.done), [true, true], docType);
      assert.strictEqual(fin.version, e2.version);
    });
  });

  test('振り返りを計画と一緒に書いてあった週案：計画の確認のあと、直さずにそのまま振り返りを提出でき、確認で final。振り返りが空なら NEEDS_CHECK', () => {
    t.fresh();
    const p = planApproved('weekly', { reflection: 'まとめて書いた評価・反省。' });
    assert.strictEqual(p.stage, 'plan');
    assert.strictEqual(p.stamps.final, false);
    assert.strictEqual(p.canSubmitReview, true);
    const sub = g.api('records.status', { id: p.id, action: 'submit' });
    assert.strictEqual(sub.status, 'submitted');
    assert.strictEqual(sub.stage, 'review');
    assert.strictEqual(sub.version, p.version, '提出で版が変わった');
    assert.strictEqual(sub.stamps.rows[0].done, true, '計画の確認印が外れた');
    assert(g.api('history.list', { entity: 'records', id: p.id }).some(h => h.action === '提出（振り返り）'));
    // もう一度送っても同じ（already）
    assert.strictEqual(g.api('records.status', { id: p.id, action: 'submit' }).already, true);
    // 計画を確認した主任が、同じ版の振り返りも確認できる（提出の回がちがう）
    const fin = approve('leader', p.id);
    assert.strictEqual(fin.status, 'approved');
    assert.strictEqual(fin.stamps.final, true);
    assert.deepStrictEqual(fin.stamps.rows.map(r => r.done), [true, true]);
    assert.strictEqual(fin.canSubmitReview, false);
    assert.strictEqual(fin.integrity, 'ok');
    assert.strictEqual(C().Approval.snapshotRows(p.id).map(r => r.stage).sort().join(','), 'plan,review');
    assert.strictEqual(g.api('records.version', { id: p.id, version: fin.version }).stage, 'review');
    // final のあとは提出できない
    as('staff');
    throwsCode(() => g.api('records.status', { id: p.id, action: 'submit' }), 'INVALID_STATE');
    // 振り返りが空の計画（確認済み）は、そのままでは出せない
    const q = planApproved('weekly');
    assert.strictEqual(q.canSubmitReview, true);
    const nc = throwsCode(() => g.api('records.status', { id: q.id, action: 'submit' }), 'NEEDS_CHECK');
    assert(nc.detail.items.some(i => i.kind === 'required' && i.key === 'reflection'), JSON.stringify(nc.detail.items));
    assert.strictEqual(get(q.id).status, 'approved', '断ったのに状態が変わった');
    assert.strictEqual(get(q.id).stage, 'plan');
  });

  test('計画の確認のあとに別の書式を選んで保存しても：書式は計画を確認したときのまま、計画の確認もそのまま。確認すると final', () => {
    t.fresh();
    const p = planApproved('weekly');
    const tid = p.templateId;
    // 管理者が、新しい週案の書式を作る（画面が別の書式のIDを送ってくると、計画の封印が合わなくなるところだった）
    as('admin');
    const fields = JSON.parse(JSON.stringify(C().DOC_TYPES.weekly.fields));
    const nt = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '園の新しい週案', fields, isDefault: true } });
    assert(nt.id && nt.id !== tid);
    as('staff');
    const e1 = g.api('records.save', { id: p.id, docType: 'weekly', templateId: nt.id, baseVersion: p.version, content: Object.assign({}, p.content, { reflection: '新しい書式で書いた振り返り。' }) });
    assert.strictEqual(e1.stage, 'review');
    assert.strictEqual(e1.integrity, 'ok', '計画の封印が外れた');
    assert.strictEqual(e1.stamps.rows[0].done, true);
    assert.strictEqual(String(e1.templateId || ''), String(tid || ''), '計画の確認が生きているのに書式が変わった');
    assert(!g.api('history.list', { entity: 'records', id: p.id }).some(h => h.action === '更新' && (h.items || []).some(i => i.key === 'templateId')), '変わっていない書式が変更の記録に出た');
    g.api('records.status', { id: p.id, action: 'submit' });
    const fin = approve('leader', p.id);
    assert.strictEqual(fin.stamps.final, true);
    assert.strictEqual(fin.integrity, 'ok');
  });

  test('計画を直す：振り返りを書いている週案のねらいは、理由を書いて開き直すと計画の段階（下書き）に戻り、計画の確認が外れる。もう一度出すと再確認待ち', () => {
    t.fresh();
    const p = planApproved('weekly');
    const e1 = saveAs('staff', p, { reflection: '書きはじめ。' });
    assert.strictEqual(e1.reopenKind, 'plan');
    assert.deepStrictEqual(e1.reopenModes, ['creator']);
    throwsCode(() => g.api('records.reopen', { id: p.id, reason: 'ね', mode: 'creator' }), 'REASON_REQUIRED');
    const re = g.api('records.reopen', { id: p.id, reason: 'ねらいの書きまちがい', mode: 'creator' }).record;
    assert.strictEqual(re.stage, 'plan');
    assert.strictEqual(re.status, 'draft');
    assert.strictEqual(re.planLocked, false);
    assert.strictEqual(C().Approval.planSealOf(dbBody(p.id)), null);
    assert(g.api('history.list', { entity: 'records', id: p.id }).some(h => h.action === '計画を開き直す'));
    const e2 = saveAs('staff', re, { aim: '正しいねらい' });
    assert.strictEqual(e2.stage, 'plan');
    const sub = g.api('records.status', { id: p.id, action: 'submit' });
    assert.strictEqual(sub.status, 'recheck');
    const again = approve('leader', p.id);
    assert.strictEqual(again.stamps.rows[0].done, true);
    assert.strictEqual(again.stamps.final, false);
    assert.strictEqual(C().Approval.snapshotRows(p.id).map(r => r.stage).join(','), 'plan,plan');
  });

  /* ===================== 画面のための形（WS-A の画面：設定のカード・確認待ちの一覧） ===================== */

  test('設定の「確認の流れ」「メール」：確認する人がいない園・書類の一覧（items）と、今日あと何通送れるか（mail）', () => {
    t.fresh();
    as('admin');
    const s = g.api('settings.get', {});
    const cov = s.checklist.find(c => c.key === 'coverage');
    assert(Array.isArray(cov.items) && cov.items.length > 0 && cov.items.length <= 60, JSON.stringify(cov).slice(0, 200));
    assert(cov.items.some(i => i.facilityId === f3 && i.creator === 'director' && i.label && /こすもす保育園：園長が作った/.test(i.text)), 'f3 の園長の書類が一覧にない');
    assert(cov.items.every(i => !('email' in i)), '一覧にメールアドレス');
    assert.strictEqual(typeof s.mail.quota, 'number');
    assert.strictEqual(s.mail.failed, 0);
    // 送れなかったメールは、今月の数に出る
    g.state.mailFail = true;
    const n0 = g.state.mails.length;
    const r = submitNew('staff', 'incident', { level: '受診が必要なけが' });
    g.state.mailFail = false;
    assert.strictEqual(r.status, 'submitted');
    assert.strictEqual(g.state.mails.length, n0, '送れないはずのメールが送られた');
    as('admin');
    assert(g.api('settings.get', {}).mail.failed > 0, '送れなかったメールの数が出ない');
    // おすすめの決まり（defs の3番目）：ヒヤリハット・連絡・園だよりは園長、ほかはどちらか
    const def = {};
    s.defs.forEach(d => { def[d[0]] = d[2]; });
    assert.strictEqual(def['approveRoute.incident'], 'director');
    assert.strictEqual(def['approveRoute.diary'], 'any');
    assert.strictEqual(def['reopenBy.notice'], 'approver');
    assert.strictEqual(def['reopenBy.diary'], 'creator');
  });

  test('「いまは分からない」：確認待ちの一覧の二行（preview）も（確認中：理由）になる。書くのは記録の行1回', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { attendance: '在籍12名（要確認：欠席の理由）' });
    as('staff');
    const before = C().Db.get('records', s.id).summary;
    assert(/要確認/.test(before), before);
    g.resetIo();
    g.api('records.check', { id: s.id, checkId: s.submitBlocked.find(i => i.kind === 'marker').id, action: 'pending', reason: '受診結果待ち' });
    assert.strictEqual(g.io('記録').writes, 1, '記録の行を書いた回数が1回でない');
    C().Db.reset();
    const row = C().Db.get('records', s.id);
    assert(/（確認中：受診結果待ち）/.test(row.summary) && !/要確認/.test(row.summary), row.summary);
    assert.strictEqual(row.pendingCount, 1);
  });

  /* ===================== 1回目の見直しで見つかったこと（WS-A fix1） ===================== */

  const forged = () => [{ type: 'approve', role: 'director', roleLabel: '園長', name: '園長 花子', email: USERS.director, at: '2026-09-01T10:00:00', comment: '' }];

  test('データの版（schemaV）を下げても封印の確かめは止まらない：下書きを確認済みに書きかえた行・封印した行の書きかえ・版だけ空にした行は「アプリの外で変わった」（印なし・透かし「確認前」・操作記録）', () => {
    t.fresh();
    const OP = '確認後にアプリの外で内容が変わっていた';
    // 1) 保育者の下書きを、シートで「確認済み・データの版5・園長の確認」に書きかえた
    const d = make('staff', 'diary');
    C().Db.update('records', d.id, { status: 'approved', schemaV: 5, approvals: forged() });
    const ops0 = opsCount(OP);
    as('staff');
    const g1 = get(d.id);
    assert.strictEqual(g1.integrity, 'changed-outside');
    assert.strictEqual(g1.stamps.final, false);
    assert.strictEqual(g1.stamps.legacy, false, '更新中の前の版の行として印を出した');
    assert.deepStrictEqual(g1.stamps.items, []);
    assert.deepStrictEqual(g1.stamps.cells.director, []);
    assert.strictEqual(g1.stamps.watermark, '確認前');
    assert(!/更新中/.test(g1.stamps.footer), g1.stamps.footer);
    assert.strictEqual(g1.approvedBy, '');
    const pd = printData(d.id);
    assert.deepStrictEqual(pd.record.stamps.items, []);
    assert.strictEqual(pd.record.stamps.watermark, '確認前');
    assert.strictEqual(g.api('records.list', { limit: 200 }).items.find(x => x.id === d.id).stamps.final, false);
    assert.strictEqual(opsCount(OP) - ops0, 1, '操作記録に残っていない');
    assert.strictEqual(dbRec(d.id).sealState, 'changed');
    // 管理者のお知らせの印（Setup.banner('integrity')。WS-B の設定のお知らせが読む）も今の数
    const flag = () => (C().Setup.banners().integrity || { count: 0 }).count;
    assert.strictEqual(flag(), 1);
    // 2) 封印した書類の内容を書きかえ、データの版を空にした
    const a = approveAll('leader', 'diary');
    C().Db.update('bodies', a, { content: Object.assign({}, dbBody(a).content, { children: 'シートで書きかえた' }) });
    C().Db.update('records', a, { schemaV: '' });
    as('staff');
    const g2 = get(a);
    assert.strictEqual(g2.integrity, 'changed-outside');
    assert.deepStrictEqual(g2.stamps.items, []);
    assert.strictEqual(g2.stamps.code, '');
    assert.strictEqual(g2.stamps.watermark, '確認前');
    assert.strictEqual(opsCount(OP) - ops0, 2);
    assert.strictEqual(flag(), 2);
    // 3) データの版だけを空にした（内容はそのまま）：更新のあとなので印は出さない。元に戻すと、また確認印
    const b = approveAll('leader', 'diary');
    C().Db.update('records', b, { schemaV: '' });
    as('staff');
    assert.strictEqual(get(b).integrity, 'changed-outside');
    assert.strictEqual(flag(), 3);
    C().Db.update('records', b, { schemaV: 6 });
    as('staff');
    const g3 = get(b);
    assert.strictEqual(g3.integrity, 'ok');
    assert.strictEqual(g3.stamps.final, true);
    assert.strictEqual(dbRec(b).sealState, 'ok', '元に戻したのに印が changed のまま');
    assert.strictEqual(flag(), 2, '元に戻したのにお知らせの数が減らない');
    // 管理者が「直す」で開き直した・削除した書類は数えない（0 になったらお知らせの印を消す）
    as('director');
    g.api('records.reopen', { id: a, reason: 'シートの書きかえを確かめる', mode: 'self' });
    assert.strictEqual(flag(), 1);
    as('admin');
    g.api('records.delete', { id: d.id, reason: 'シートで書きかえられていたため' });
    assert.strictEqual(C().Setup.banners().integrity, null);
    // 4) v6への更新を始める前でも、v6 が書いた行（記録の内容の版・指紋がある）は schemaV に関係なく確かめる
    const keep = g.state.props.MIGRATED_V6;
    delete g.state.props.MIGRATED_V6;
    try {
      const d2 = make('staff', 'diary');
      C().Db.update('records', d2.id, { status: 'approved', schemaV: 5, approvals: forged() });
      as('staff');
      const g4 = get(d2.id);
      assert.strictEqual(g4.integrity, 'changed-outside');
      assert.deepStrictEqual(g4.stamps.items, []);
    } finally { g.state.props.MIGRATED_V6 = keep; }
  });

  test('v6への更新：作った人＋管理者の確認は「だれも確かめていない」（再確認待ち）。作った人＋ほかの人なら、ほかの人の確認だけを封印。v6 のしるしのある行は封印し直さない', () => {
    const { createGas } = require('../gas-mock');
    const V5 = JSON.parse(JSON.stringify(require('../fixtures/v5-snapshot.json')));
    const rows = V5.sheets['記録'];
    const h0 = rows[0];
    const col = name => h0.indexOf(name);
    const base = rows.find(r => r[0] === 'R-v5-legacy');
    const bodyRows = V5.sheets['記録の内容'];
    const baseBody = bodyRows.find(r => r[0] === 'R-v5-legacy');
    const addRec = (id, date, createdBy, approvals) => {
      const r = base.slice();
      r[col('記録ID')] = id; r[col('日付')] = date; r[col('タイトル')] = date.slice(5).replace('-', '/') + ' 保育日誌 うさぎ組';
      r[col('確認・差し戻し')] = JSON.stringify(approvals);
      r[col('作成者')] = createdBy; r[col('更新者')] = createdBy; r[col('内容の更新者')] = createdBy;
      r[col('作成日時')] = date + 'T17:00:00'; r[col('内容の更新日時')] = date + 'T17:00:00';
      rows.push(r);
      const b = baseBody.slice(); b[0] = id; bodyRows.push(b);
    };
    const ap = (role, roleLabel, name, email, at) => ({ type: 'approve', role, roleLabel, name, email, at, comment: '' });
    // 主任が作り、主任が自分で確認＋管理者が確認
    addRec('R-v5-mixed', '2026-10-04', 'shunin@example-hoiku.jp', [ap('leader', '主任', '主任 美香', 'shunin@example-hoiku.jp', '2026-10-04T18:00:00'), ap('admin', '管理者', '管理 次郎', 'admin@example-hoiku.jp', '2026-10-04T18:05:00')]);
    // 主任が作り、主任が自分で確認＋園長が確認
    addRec('R-v5-mixed2', '2026-10-05', 'shunin@example-hoiku.jp', [ap('leader', '主任', '主任 美香', 'shunin@example-hoiku.jp', '2026-10-05T18:00:00'), ap('director', '園長', '園長 花子', 'encho@example-hoiku.jp', '2026-10-05T18:05:00')]);
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    const quiet = console.log; console.log = () => {};
    try { h.call('setup'); } finally { console.log = quiet; }
    t.loadSheets(h, V5.sheets);
    ['INTEGRITY_KEY', 'OWNER_EMAIL', 'MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.context.Setup.dropTriggers();
    const X = h.context;
    // 更新の前に、v6 のコードで前の版の確認済みの行に、シートで v6 の確認の記録を足した（封印はない）
    X.Db.reset();
    X.Db.update('records', 'R-v5-edited', { approvals: [ap('director', '園長', '園長 花子', 'encho@example-hoiku.jp', '2026-10-07T18:00:00')].map(a => Object.assign(a, { version: 1, cycle: 1, stage: '', step: 'director' })) });
    assert.strictEqual(h.withContext({ call: 'menu', user: USERS.admin }, () => X.Setup.migrateV6()).state, 'done');
    X.Db.reset();
    const m = X.Db.get('records', 'R-v5-mixed');
    assert.strictEqual(m.status, 'recheck', '作った人＋管理者の確認を封印した');
    assert.strictEqual(m.sealState || '', '');
    const hist = X.Db.all('history', X.Db.partName('history', X.U.today().slice(0, 4))).filter(x => x.entityId === 'R-v5-mixed').map(x => x.action);
    assert(hist.indexOf('確認のやり直しが必要（自分で確認していたため）') >= 0, hist.join(' / '));
    const m2 = X.Db.get('records', 'R-v5-mixed2');
    assert.strictEqual(m2.status, 'approved');
    assert.strictEqual(m2.approvedBy, '園長 花子', '作った人の確認を封印に入れた');
    h.as('sensei@example-hoiku.jp');
    const g2 = h.api('records.get', { id: 'R-v5-mixed2' });
    assert.strictEqual(g2.integrity, 'ok');
    assert.strictEqual(g2.stamps.final, true);
    assert.deepStrictEqual(g2.stamps.items.map(x => x.label), ['園長 花子']);
    // v6 の確認の記録があるのに封印のない行：前の版の確認として封印しない
    assert.strictEqual(X.Db.get('records', 'R-v5-edited').status, 'recheck');
  });

  test('確認した人の名前は封印に入る確認の記録から：「確認した人」の列をシートで書きかえても、画面・一覧・CSV には出ない', () => {
    t.fresh();
    const a = approveAll('leader', 'diary');
    C().Db.update('records', a, { approvedBy: '園長 花子・本部 太郎' });
    as('staff');
    const r = get(a);
    assert.strictEqual(r.integrity, 'ok');
    assert.strictEqual(r.stamps.final, true);
    assert.strictEqual(r.approvedBy, '主任 美香');
    const it = g.api('records.list', { limit: 200 }).items.find(x => x.id === a);
    assert.strictEqual(it.stamps.by, '主任 美香');
    const csv = b64(g.api('export.list', { format: 'csv', docType: 'diary' }).data);
    assert(csv.indexOf('本部 太郎') < 0, 'CSV に書きかえた名前が出た');
    assert(csv.indexOf('主任 美香') >= 0, 'CSV に確認した人が出ない');
  });

  test('ヒヤリハット：軽いけがで「園長・主任に知らせる（第一報）」を送ったあと「受診が必要なけが」に変えたら、【至急】の第一報を送る（そのあとの保存では送らない）', () => {
    t.fresh();
    const d = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('staff');
    assert.strictEqual(g.api('records.alert', { id: d.id }).sent, 4);
    const m0 = g.state.mails.length;
    const r2 = g.api('records.save', { id: d.id, docType: 'incident', baseVersion: d.version, content: Object.assign({}, d.content, { level: '受診が必要なけが' }) });
    assert(r2.firstReport && r2.firstReport.sent === 4, JSON.stringify(r2.firstReport));
    const m = mailsSince(m0);
    assert(m.length === 4 && m.every(x => /^【至急】受診が必要なけがの第一報/.test(x.subject)), m.map(x => x.subject).join(' / '));
    const m1 = g.state.mails.length;
    g.api('records.save', { id: d.id, docType: 'incident', baseVersion: r2.version, content: Object.assign({}, r2.content, { response: '受診した' }) });
    assert.strictEqual(g.state.mails.length, m1, 'もう送った【至急】をまた送った');
    // 程度を一度下げて、また上げても、同じ程度の第一報は1回だけ
    const r3 = get(d.id);
    const r4 = g.api('records.save', { id: d.id, docType: 'incident', baseVersion: r3.version, content: Object.assign({}, r3.content, { level: '軽いけが（園内で手当て）' }) });
    g.api('records.save', { id: d.id, docType: 'incident', baseVersion: r4.version, content: Object.assign({}, r4.content, { level: '受診が必要なけが' }) });
    assert.strictEqual(g.state.mails.length, m1);
  });

  test('ヒヤリハット：「受診が必要なけが」が別保存で届いても【至急】を送り、反映（applyCopy）では2回送らない。日時は元の記録に引きつぐ', () => {
    t.fresh();
    const urgent = (list) => list.filter(x => /^【至急】受診が必要なけがの第一報/.test(x.subject));
    const d = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('leader');
    const gl = get(d.id);
    g.api('records.save', { id: d.id, docType: 'incident', baseVersion: gl.version, content: Object.assign({}, gl.content, { place: '園庭' }) });
    // 古い画面（版1）から「受診が必要なけが」で保存 → 別保存。別保存の記録で【至急】を送り、画面に firstReport を返す
    as('staff');
    const m0 = g.state.mails.length;
    const c = g.api('records.save', { id: d.id, docType: 'incident', baseVersion: d.version, content: Object.assign({}, d.content, { level: '受診が必要なけが' }) });
    assert(c.conflict && c.id !== d.id, '別保存にならなかった');
    assert(c.firstReport && c.firstReport.sent === 4, JSON.stringify(c.firstReport));
    assert(c.escalatedAt, '別保存に第一報の日時がない');
    assert.strictEqual(urgent(mailsSince(m0)).length, 4, mailsSince(m0).map(x => x.subject).join(' / '));
    // 元の記録に反映：同じけがの【至急】は2回送らない。第一報の日時は引きつぐ
    const m1 = g.state.mails.length;
    const a = g.api('records.applyCopy', { id: c.id, originalVersion: get(d.id).version });
    assert.strictEqual(a.id, d.id);
    assert.strictEqual(a.content.level, '受診が必要なけが');
    assert.strictEqual(a.escalatedAt, c.escalatedAt, '第一報の日時を引きつがなかった');
    assert.strictEqual(a.firstReport, undefined, JSON.stringify(a.firstReport));
    assert.strictEqual(g.state.mails.length, m1, '反映で【至急】をもう一度送った');
    // 提出しても【至急】は増えない（提出のお知らせだけ）
    g.api('records.status', { id: d.id, action: 'submit' });
    assert.strictEqual(urgent(mailsSince(m1)).length, 0);
  });

  test('ヒヤリハット：別保存の時点では軽いけが → 反映のときに「受診が必要なけが」なら、反映した人の返事で【至急】を送る。変更の記録から戻したときも送る', () => {
    t.fresh();
    const urgent = (list) => list.filter(x => /^【至急】受診が必要なけがの第一報/.test(x.subject));
    // 別保存（「受診が必要なけが」は前の版にはない）を作る：別保存に第一報の日時がない古いデータの形にする
    const d = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('leader');
    const gl = get(d.id);
    g.api('records.save', { id: d.id, docType: 'incident', baseVersion: gl.version, content: Object.assign({}, gl.content, { place: '園庭' }) });
    as('staff');
    const c = g.api('records.save', { id: d.id, docType: 'incident', baseVersion: d.version, content: Object.assign({}, d.content, { response: '冷やした' }) });
    assert(c.conflict && !c.firstReport);
    // 別保存の画面で程度を「受診が必要なけが」に（別保存の記録の第一報）。その日時を消して、第一報のない別保存にしておく
    const c2 = g.api('records.save', { id: c.id, docType: 'incident', baseVersion: c.version, content: Object.assign({}, c.content, { level: '受診が必要なけが' }) });
    assert(c2.firstReport && c2.firstReport.sent === 4);
    C().Db.update('records', c.id, { escalatedAt: '' });
    C().Db.reset();
    const m0 = g.state.mails.length;
    const a = g.api('records.applyCopy', { id: c.id, originalVersion: get(d.id).version });
    assert(a.firstReport && a.firstReport.sent === 4, JSON.stringify(a.firstReport));
    assert(a.escalatedAt, '元の記録に第一報の日時がない');
    assert.strictEqual(urgent(mailsSince(m0)).length, 4);
    // 変更の記録から、けがの程度を「受診が必要なけが」に戻す：同じ記録・同じ程度の【至急】は送ってあるので「もう送ってあります」（2回は送らない）
    const t2 = make('staff', 'incident', { level: '受診が必要なけが' });
    as('staff');
    g.api('records.save', { id: t2.id, docType: 'incident', baseVersion: t2.version, content: Object.assign({}, t2.content, { level: '軽いけが（園内で手当て）' }) });
    const h = g.api('history.list', { entity: 'records', id: t2.id }).find(x => x.action === '更新');
    assert(h, '変更の記録がない');
    const m1 = g.state.mails.length;
    const back = g.api('history.restore', { historyId: h.id, part: h.part, keys: ['c.level'] });
    assert.strictEqual(back.record.content.level, '受診が必要なけが');
    assert(back.record.firstReport && back.record.firstReport.already === true, JSON.stringify(back.record.firstReport));
    assert.strictEqual(g.state.mails.length, m1);
    // 第一報を送っていない「受診が必要なけが」（前の版のデータなど）を、変更の記録から戻した：【至急】を送る
    const t3 = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('staff');
    const r3 = g.api('records.save', { id: t3.id, docType: 'incident', baseVersion: t3.version, content: Object.assign({}, t3.content, { level: '受診が必要なけが' }) });
    assert(r3.firstReport && r3.firstReport.sent === 4);
    g.api('records.save', { id: t3.id, docType: 'incident', baseVersion: r3.version, content: Object.assign({}, r3.content, { level: '軽いけが（園内で手当て）' }) });
    // 送った記録（通知のシート）と第一報の日時を消して、第一報のない記録にする
    const sh = g.db().getSheetByName(C().Db.partName('notices', C().U.month()));
    const col = sh.data[0].indexOf('記録ID');
    assert(col >= 0, '通知のシートに記録IDの列がない');
    sh.data = sh.data.filter((row, i) => i === 0 || row[col] !== t3.id);
    C().Db.update('records', t3.id, { escalatedAt: '' });
    C().Db.reset();
    const h3 = g.api('history.list', { entity: 'records', id: t3.id }).filter(x => x.action === '更新')[0];
    const m2 = g.state.mails.length;
    const back3 = g.api('history.restore', { historyId: h3.id, part: h3.part, keys: ['c.level'] });
    assert.strictEqual(back3.record.content.level, '受診が必要なけが');
    assert(back3.record.firstReport && back3.record.firstReport.sent === 4, JSON.stringify(back3.record.firstReport));
    assert(back3.record.escalatedAt, '第一報の日時がない');
    assert.strictEqual(urgent(mailsSince(m2)).length, 4);
  });

  test('ヒヤリハット：開いているあいだに元の記録が削除されていた（新しい記録として残す）。「受診が必要なけが」なら新しい記録で【至急】、元で送ってあれば送らない', () => {
    t.fresh();
    const urgent = (list) => list.filter(x => /^【至急】受診が必要なけがの第一報/.test(x.subject));
    const d = make('staff', 'incident', { level: '軽いけが（園内で手当て）' });
    as('staff');
    g.api('records.delete', { id: d.id });
    const m0 = g.state.mails.length;
    const c = g.api('records.save', { id: d.id, docType: 'incident', baseVersion: d.version, content: Object.assign({}, d.content, { level: '受診が必要なけが' }) });
    assert(c.conflict && c.conflict.originalDeleted && c.id !== d.id);
    assert(c.firstReport && c.firstReport.sent === 4, JSON.stringify(c.firstReport));
    assert.strictEqual(urgent(mailsSince(m0)).length, 4);
    // 元で【至急】を送ってあった：古い画面から保存して新しい記録になっても、同じけがの【至急】は送らない
    const e = make('staff', 'incident', { level: '受診が必要なけが' });
    as('staff');
    g.api('records.delete', { id: e.id });
    const m1 = g.state.mails.length;
    const c3 = g.api('records.save', { id: e.id, docType: 'incident', baseVersion: e.version, content: Object.assign({}, e.content, { response: '受診した' }) });
    assert(c3.conflict && !c3.firstReport, JSON.stringify(c3.firstReport));
    assert(c3.escalatedAt, '第一報の日時を引きつがなかった');
    assert.strictEqual(urgent(mailsSince(m1)).length, 0);
  });

  test('本部・管理者：提出中の書類を消せるのはその園の主任・園長だけ。見るだけの本部は確認済みを開き直せない。理由は記号・スペースだけでは数えない', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    ['hq', 'admin', 'staff2'].forEach(who => {
      as(who);
      const code = tryCode(() => g.api('records.delete', { id: s.id, reason: '重なったため消します' }));
      assert(code === 'FORBIDDEN' || code === 'NOT_FOUND', who + ' が提出中の書類を消せた: ' + code);
    });
    as('director');
    throwsCode(() => g.api('records.delete', { id: s.id, reason: '。。。。' }), 'REASON_REQUIRED');
    throwsCode(() => g.api('records.delete', { id: s.id, reason: '　 ・・ ！！' }), 'REASON_REQUIRED');
    assert.strictEqual(g.api('records.delete', { id: s.id, reason: '重なったため' }), true);
    // 削除したもの：削除した人（名前。メールアドレスではない）と理由
    const tr = g.api('trash.list', {}).find(x => x.id === s.id);
    assert(tr && tr.reason === '重なったため' && tr.by === '園長 花子', JSON.stringify(tr));
    // 見るだけの本部（直す権限なし。WS-B の hqEdit が切れているとき）：確認済みの日誌も、ヒヤリハットも開き直せない
    const X = C();
    const orig = X.Access.canEdit;
    X.Access.canEdit = function (ctx, rec) { return ctx.role === 'hq' ? false : orig.apply(this, arguments); };
    const inc = submitNew('staff', 'incident');
    approve('director', inc.id);
    try {
      as('hq');
      [R.R1, inc.id].forEach(id => {
        assert.deepStrictEqual(get(id).reopenModes, [], id + ' を見るだけの本部が開き直せる');
        throwsCode(() => g.api('records.reopen', { id, reason: '直したいところがある', mode: 'self' }), 'FORBIDDEN');
        throwsCode(() => g.api('records.reopen', { id, reason: '直したいところがある', mode: 'creator' }), 'FORBIDDEN');
      });
    } finally { X.Access.canEdit = orig; }
    // 直せる本部（WS-B の設定 hqEdit がオン）は、確認する人だけが直せる書類（ヒヤリハット）を開き直せる
    // （WS-B を取りこんだあとは、本部は hqEdit がオンのときだけ園の記録を直せる。既定はオフ＝見るだけ）
    as('hq');
    assert.deepStrictEqual(get(inc.id).reopenModes, [], 'hqEdit がオフの本部が開き直せる');
    setting({ hqEdit: 'TRUE' });
    assert.deepStrictEqual(get(inc.id).reopenModes, ['self', 'return']);
    setting({ hqEdit: 'FALSE' });
    // 理由：記号・スペースだけは数えない（直す・差し戻す）
    as('staff');
    throwsCode(() => g.api('records.reopen', { id: R.R1, reason: '    。。。。', mode: 'creator' }), 'REASON_REQUIRED');
    const s2 = submitNew('staff', 'diary');
    as('leader');
    throwsCode(() => g.api('records.status', { id: s2.id, action: 'return', version: s2.version, comment: '。。' }), 'REASON_REQUIRED');
  });

  test('「いまは分からない」の書きかえ（版は上がらない）を、書きかえを見ていない画面の保存で消さない：その項目を直していなければ残し、直していれば別保存', () => {
    t.fresh();
    const d = make('staff', 'diary', { attendance: '在籍12名（要確認）' });
    const markId = d.readiness.items.find(i => i.kind === 'marker').id;
    as('staff');
    g.api('records.check', { id: d.id, checkId: markId, action: 'pending', reason: '受診結果待ち' });
    // ほかの端末（書きかえの前に開いた）から、天気だけ直して保存
    const s1 = g.api('records.save', { id: d.id, docType: 'diary', baseVersion: d.version, content: Object.assign({}, d.content, { weather: '雨' }) });
    assert(!s1.conflict, '別保存になった');
    assert.strictEqual(s1.content.attendance, '在籍12名（確認中：受診結果待ち）', '確認中が消えた');
    assert.strictEqual(s1.content.weather, '雨');
    assert(!/要確認/.test(dbRec(d.id).summary), '一覧の短い説明に要確認が戻った: ' + dbRec(d.id).summary);
    // もう1件：書きかえを見ずに、その項目（出欠）を直した → 別保存（どちらの文もなくさない）
    const e = make('staff', 'diary', { attendance: '在籍10名（要確認）' });
    const markE = e.readiness.items.find(i => i.kind === 'marker').id;
    as('staff');
    g.api('records.check', { id: e.id, checkId: markE, action: 'pending', reason: '欠席の連絡待ち' });
    const s2 = g.api('records.save', { id: e.id, docType: 'diary', baseVersion: e.version, content: Object.assign({}, e.content, { attendance: '在籍10名・出席9名（要確認）' }) });
    assert(s2.conflict && s2.conflict.originalId === e.id, '別保存にならなかった');
    assert.strictEqual(get(e.id).content.attendance, '在籍10名（確認中：欠席の連絡待ち）');
    // 書きかえを見たあとの画面（pendSeen に確かめることのIDがある）は、ふつうに直せる
    const cur = get(e.id);
    const pid = cur.checks.filter(c => c.source === 'pending').map(c => c.id);
    const s3 = g.api('records.save', { id: e.id, docType: 'diary', baseVersion: cur.version, pendSeen: pid, content: Object.assign({}, cur.content, { attendance: '在籍10名（確認中：欠席の連絡待ち）出席9名' }) });
    assert(!s3.conflict);
    assert.strictEqual(s3.content.attendance, '在籍10名（確認中：欠席の連絡待ち）出席9名');
  });

  test('確認待ちの一覧の2行は、その書類の中心の項目（日誌は子どもの姿・ヒヤリハットは状況）。天気・出欠から始まらない', () => {
    t.fresh();
    const s = submitNew('staff', 'diary', { weather: '晴れ', attendance: '在籍12名／出席11名', children: '砂場で山を作り、トンネルをほった' });
    const inc = submitNew('staff', 'incident', { situation: '園庭でつまずいてひざをすりむいた' });
    as('director');
    const items = g.api('records.review', {}).items;
    const it = items.find(x => x.id === s.id), ii = items.find(x => x.id === inc.id);
    assert(/^子どもの姿：砂場で山を作り/.test(it.preview), it.preview);
    assert(/^状況（何が起きたか）：園庭でつまずいて/.test(ii.preview), ii.preview);
    // 前の版の記録など、中心の項目の下書き（facets.pv）がない行は概要
    C().Db.update('records', s.id, { facets: {} });
    as('director');
    assert.strictEqual(g.api('records.review', {}).items.find(x => x.id === s.id).preview, C().U.truncate(dbRec(s.id).summary, 90));
  });

  test('ホーム：直された書類・アプリの外で変わった書類（管理者）の一覧、不在のあいだの代わりのお知らせ、確認する人がいない園の札', () => {
    t.fresh();
    // 主任が直して確認した → 作った人のホームに「直された書類」、その一覧（開くまで）
    const s = submitNew('staff', 'diary');
    as('leader');
    const cur = get(s.id);
    g.api('records.save', { id: s.id, docType: 'diary', baseVersion: cur.version, content: Object.assign({}, cur.content, { health: '主任が足した健康のこと' }) });
    approve('leader', s.id);
    as('staff');
    assert.strictEqual(g.api('home.counts', {}).edited, 1);
    const ed = g.api('records.review', { kind: 'edited' });
    assert.deepStrictEqual(ed.items.map(x => x.id), [s.id]);
    assert(!/@example-hoiku\.jp/.test(JSON.stringify(ed.items.map(x => Object.assign({}, x, { createdBy: '' })))), '一覧にメールアドレス');
    get(s.id);
    assert.strictEqual(g.api('records.review', { kind: 'edited' }).items.length, 0, '開いたあとも直された書類に残る');
    // アプリの外で変わった書類：管理者だけ
    const a = approveAll('leader', 'diary');
    C().Db.update('bodies', a, { content: Object.assign({}, dbBody(a).content, { children: 'シートで書きかえた' }) });
    as('staff');
    get(a);
    throwsCode(() => g.api('records.review', { kind: 'integrity' }), 'FORBIDDEN');
    as('admin');
    assert.strictEqual(g.api('home.counts', {}).integrity, 1);
    assert.deepStrictEqual(g.api('records.review', { kind: 'integrity' }).items.map(x => x.id), [a]);
    // 不在のあいだの代わり：園長が主任に任せた（今日）→ 主任・園長・ほかの主任のホームに、保育者には出さない
    const today = C().U.today();
    C().Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: today, until: today, reason: '研修' }] });
    C().Db.reset();
    const md = Number(today.slice(5, 7)) + '/' + Number(today.slice(8, 10));
    ['leader', 'director', 'leader2'].forEach(who => {
      as(who);
      const dl = g.api('home.counts', {}).delegations || [];
      assert(dl.some(x => x.text === md + ' は 主任 美香さんが園長の確認を代わりにします'), who + ': ' + JSON.stringify(dl));
    });
    as('staff');
    assert.deepStrictEqual(g.api('home.counts', {}).delegations, []);
    as('leader');
    assert.strictEqual(g.api('home.counts', {}).delegations[0].me, true);
    // 確認する人がいない園：f3（主任・園長がいない）を、管理者の「クラス・職員」の札に
    as('admin');
    const cov = g.api('records.review', { kind: 'coverage' }).facilities;
    assert(cov.length >= 1 && cov.every(f => f.count > 0 && f.facilityName && f.labels.indexOf('保育日誌') >= 0), JSON.stringify(cov));
    assert(cov.every(f => f.facilityId !== f1), 'さくら保育園（主任・園長がいる）が出た');
    as('staff');
    assert.deepStrictEqual(g.api('records.review', { kind: 'coverage' }).facilities, []);
  });
  /* ===================== 2回目の見直しの指摘 ===================== */

  test('主任が保育者の下書きを書いて代わりに提出し、自分で確認：印は「修正して確認」。strict なら EDITED_BY_APPROVER。差し戻すと数え直す', () => {
    t.fresh();
    as('staff');
    const d = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: uniqDate() } });
    as('leader');
    const w = g.api('records.save', { id: d.id, docType: 'diary', baseVersion: d.version, content: fullDiary({ date: d.content.date, children: '主任がぜんぶ書いた' }) });
    assert.strictEqual(g.api('records.status', { id: d.id, action: 'submit' }).status, 'submitted');
    const lg = get(d.id);
    assert.strictEqual(lg.approveEdited, true, '書いて提出した主任に「あなたが直した内容」が出ない');
    const mails0 = g.state.mails.length;
    const ap = approve('leader', d.id);
    assert.strictEqual(ap.status, 'approved');
    assert.deepStrictEqual(ap.stamps.items.map(x => [x.label, x.edited]), [['主任 美香', true]]);
    assert(mailsSince(mails0).some(x => x.to === USERS.staff && /直して確認/.test(x.subject)), '作った人に知らせていない');
    as('staff');
    assert.strictEqual(get(d.id).editedByApprover, true);
    // 提出だけを代わりにした（内容は保育者が書いた）ときも、提出した主任は「修正して確認」
    as('staff');
    const d2 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: uniqDate() }) });
    as('leader');
    g.api('records.status', { id: d2.id, action: 'submit' });
    assert.strictEqual(approve('leader', d2.id).stamps.items[0].edited, true);
    // strict：書いた・提出した主任は確認できない。園長は確認でき、作った人に「直された書類」
    setting({ approverEdit: 'strict' });
    as('staff');
    const d3 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: { date: uniqDate() } });
    as('leader');
    g.api('records.save', { id: d3.id, docType: 'diary', baseVersion: d3.version, content: fullDiary({ date: d3.content.date, children: '主任が書いた' }) });
    g.api('records.status', { id: d3.id, action: 'submit' });
    assert.strictEqual(get(d3.id).approveBlock, 'edited');
    throwsCode(() => g.api('records.status', { id: d3.id, action: 'approve', version: get(d3.id).version }), 'EDITED_BY_APPROVER');
    const m3 = g.state.mails.length;
    const ap3 = approve('director', d3.id);
    assert.strictEqual(ap3.status, 'approved');
    assert.strictEqual(ap3.stamps.items[0].edited, false, '園長は直していない');
    const tell = mailsSince(m3).filter(x => x.to === USERS.staff);
    assert(tell.length === 1 && /直された書類が確認されました/.test(tell[0].subject) && /主任 美香さんが内容を直し、園長 花子さんが確認しました/.test(tell[0].body), JSON.stringify(tell.map(x => [x.subject, x.body.slice(0, 80)])));
    as('staff');
    assert.strictEqual(g.api('home.counts', {}).edited >= 1, true);
    // 差し戻しでは数え直さない（統合のときの見直し。前は差し戻しで「今回直した人」を消していたので、主任が書きかえて差し戻し、
    // 保育者がそのまま出し直すと、主任が自分の書いた文を strict でも確認できた）：主任が直して差し戻し → 保育者がそのまま出し直す
    // → strict の主任は確認できず（一覧・件数にも出ない）、園長が確認する
    as('staff');
    const d4 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: uniqDate() }), submit: true });
    as('leader');
    const w4 = g.api('records.save', { id: d4.id, docType: 'diary', baseVersion: d4.version, content: Object.assign({}, d4.content, { health: '主任が足した' }) });
    g.api('records.status', { id: d4.id, action: 'return', version: w4.version, comment: '健康の欄を見直してください' });
    as('staff');
    g.api('records.status', { id: d4.id, action: 'submit' });
    as('leader');
    assert.strictEqual(get(d4.id).approveBlock, 'edited', '差し戻して出し直した書類で、直した主任の印が消えた');
    throwsCode(() => g.api('records.status', { id: d4.id, action: 'approve', version: get(d4.id).version }), 'EDITED_BY_APPROVER');
    assert(!g.api('records.review', {}).items.some(x => x.id === d4.id), 'strict で直した主任の確認待ちの一覧に出る');
    const ap4 = approve('director', d4.id);
    assert.strictEqual(ap4.status, 'approved');
    assert.strictEqual(ap4.stamps.items[0].edited, false, '園長は直していない');
    // strict でないとき：差し戻して出し直した書類を主任が確認すると「修正して確認」
    setting({ approverEdit: 'notice' });
    as('staff');
    const d6 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: uniqDate() }), submit: true });
    as('leader');
    const w6 = g.api('records.save', { id: d6.id, docType: 'diary', baseVersion: d6.version, content: Object.assign({}, d6.content, { health: '主任が足した' }) });
    g.api('records.status', { id: d6.id, action: 'return', version: w6.version, comment: '健康の欄を見直してください' });
    as('staff');
    g.api('records.status', { id: d6.id, action: 'submit' });
    assert.strictEqual(approve('leader', d6.id).stamps.items[0].edited, true, '差し戻して出し直した書類の「修正して確認」が消えた');
    as('staff');
    assert.strictEqual(get(d6.id).editedByApprover, true, '差し戻して出し直した書類を主任が直して確認したのに、作った人に知らせない');
    setting({ approverEdit: 'strict' });
    // 確認が終わったら数え直す：開き直して作った人が直す → 主任の印は edited なし
    as('staff');
    const ro = g.api('records.reopen', { id: d4.id, reason: '天気のまちがい', mode: 'creator' }).record;
    g.api('records.save', { id: d4.id, docType: 'diary', baseVersion: ro.version, content: Object.assign({}, ro.content, { weather: '雨' }), submit: true });
    const ap5 = approve('leader', d4.id);
    assert.strictEqual(ap5.status, 'approved');
    assert.strictEqual(ap5.stamps.items[0].edited, false, '前の回に主任が直したことが残っている');
  });

  test('直した人は確認できない設定：提出のあとに、ただ1人の確認する人が直すと、管理者にその書類のこととして知らせ、管理者のホームと一覧に出る。段がほかの人に回ったら、その人に知らせる（見直し2・G1）', () => {
    t.fresh();
    setting({ approverEdit: 'strict' });
    const X = C();
    const staff3 = 'staff3@example-hoiku.jp';
    as('admin');
    g.api('master.user', { item: { email: staff3, name: '山本 さき', role: 'staff', facilityId: f3, classIds: t.hoshi } });
    // こすもす保育園（園長1人だけ・主任も代理の本部もいない）の保育者が提出 → 確認する人は園長
    g.as(staff3);
    const s = g.api('records.save', { docType: 'diary', facilityId: f3, classId: t.hoshi, content: fullDiary({ date: uniqDate() }), submit: true });
    assert.strictEqual(s.status, 'submitted');
    assert.notStrictEqual(s.noApprover, true);
    as('director3');
    const v = get(s.id);
    assert.strictEqual(v.canApprove, true);
    // 直す前に「保存すると確認できる人がいなくなる」と分かる（画面の「直したところがまだ保存されていません」の文）
    assert.deepStrictEqual(v.afterEdit, { candidates: [], noApprover: true }, JSON.stringify(v.afterEdit));
    const m0 = g.state.mails.length;
    const w = g.api('records.save', { id: s.id, docType: 'diary', facilityId: f3, baseVersion: v.version, content: Object.assign({}, v.content, { children: v.content.children + '（園長が直した）' }) });
    assert.strictEqual(w.status, 'submitted');
    assert.strictEqual(w.approveBlock, 'edited');
    assert.deepStrictEqual(w.candidates, []);
    assert.strictEqual(w.noApprover, true);
    assert.strictEqual(w.noApproverWhy, 'edited');
    assert.strictEqual(w.noApproverTold, true, '管理者に知らせたことを返さない');
    // 前は提出のときだけ知らせていたので、だれにもメールが行かなかった
    const told = mailsSince(m0).filter(x => x.to === USERS.admin);
    assert(told.length === 1 && /確認する人がいない書類があります（確認する人が直したため）/.test(told[0].subject), JSON.stringify(mailsSince(m0).map(x => x.to + ' ' + x.subject)));
    assert(/直した人は確認できない/.test(told[0].body) && !/園長が直した）/.test(told[0].body), 'メールの文：' + told[0].body);
    assert(mailsSince(m0).some(x => x.to === USERS.itAdmin), 'ほかの管理者に知らせていない');
    // もう一度直しても、同じことを2回は送らない
    const m1 = g.state.mails.length;
    const v2 = get(s.id);
    const w2 = g.api('records.save', { id: s.id, docType: 'diary', facilityId: f3, baseVersion: v2.version, content: Object.assign({}, v2.content, { health: '特になし。' }) });
    assert.strictEqual(mailsSince(m1).length, 0, JSON.stringify(mailsSince(m1).map(x => x.subject)));
    assert.notStrictEqual(w2.noApproverTold, false);
    throwsCode(() => g.api('records.status', { id: s.id, action: 'approve', version: w2.version }), 'EDITED_BY_APPROVER');
    // 管理者のホームの件数と一覧（直したため）に出る。園長には一覧を見せない
    as('admin');
    assert(g.api('home.counts', {}).noApprover >= 1, '管理者のホームに出ない');
    const it = g.api('records.review', { kind: 'noApprover' }).items.find(x => x.id === s.id);
    assert(it && it.noApproverWhy === 'edited', '管理者の一覧に出ない');
    assert(!/@/.test(JSON.stringify(it)), '一覧にメールアドレス');
    as('director3');
    throwsCode(() => g.api('records.review', { kind: 'noApprover' }), 'FORBIDDEN');
    assert.strictEqual(g.api('home.counts', {}).noApprover, undefined, '園長のホームに管理者の件数');
    // 差し戻して出し直しても園長は直した人のまま：提出のお知らせも「直したため」として（登録が足りない、とは言わない）
    const back = g.api('records.status', { id: s.id, action: 'return', version: w2.version, comment: '欠席の理由を足してください' });
    assert.strictEqual(back.status, 'returned');
    g.as(staff3);
    const m2 = g.state.mails.length;
    const rs = g.api('records.status', { id: s.id, action: 'submit' });
    assert.strictEqual(rs.noApprover, true);
    assert.strictEqual(rs.noApproverWhy, 'edited');
    assert.strictEqual(rs.noApproverTold, true);
    const again = mailsSince(m2).filter(x => x.to === USERS.admin);
    assert(again.length === 1 && /確認する人が直したため/.test(again[0].subject), JSON.stringify(again.map(x => x.subject)));
    // 管理者を f3 の代理にすると、確認できる → 一覧から消える
    X.Db.update('users', USERS.admin, { approveScope: f3 });
    as('admin');
    assert(g.api('records.review', {}).items.some(x => x.id === s.id), '代理の管理者の確認待ちに出ない');
    assert(!g.api('records.review', { kind: 'noApprover' }).items.some(x => x.id === s.id), '確認できるのに一覧に残る');
    // 段がほかの人に回る：代理の管理者がいる園で、園長が直すと、確認は代理の管理者へ。管理者に「確認をお願いします」
    // （提出のお知らせと同じ設定。はじめはオフなので、ここではオンにする）
    setting({ notifySubmit: 'TRUE' });
    g.as(staff3);
    const s2 = g.api('records.save', { docType: 'diary', facilityId: f3, classId: t.hoshi, content: fullDiary({ date: uniqDate() }), submit: true });
    assert.deepStrictEqual(s2.candidates, ['青木 さとみ']);
    as('director3');
    const v3 = get(s2.id);
    assert.strictEqual(v3.afterEdit.noApprover, false);
    assert(v3.afterEdit.candidates.length === 1 && v3.afterEdit.candidates[0] !== '青木 さとみ', JSON.stringify(v3.afterEdit));
    const m3 = g.state.mails.length;
    const w3 = g.api('records.save', { id: s2.id, docType: 'diary', facilityId: f3, baseVersion: v3.version, content: Object.assign({}, v3.content, { children: v3.content.children + '（園長が直した）' }) });
    assert.notStrictEqual(w3.noApprover, true);
    assert.deepStrictEqual(w3.candidates, v3.afterEdit.candidates);
    const ask = mailsSince(m3).filter(x => x.to === USERS.admin);
    assert(ask.length === 1 && /^【ほいくAI】確認をお願いします/.test(ask[0].subject) && /内容を直したため、確認をお願いする人が変わりました/.test(ask[0].body), JSON.stringify(mailsSince(m3).map(x => x.to + ' ' + x.subject)));
    assert(!mailsSince(m3).some(x => x.to === USERS.director3), '直した本人に送った');
    assert.strictEqual(approve('admin', s2.id).status, 'approved');
  });

  test('直した人は確認できない設定：確認済みの書類を「自分で直す」で直したら、だれが確認するかを開き直す前に返す（afterEdit。ただ1人の園長なら確認できる人がいなくなる・ほかにいればその人。見直し3・G1）', () => {
    t.fresh();
    const staff3 = 'staff3@example-hoiku.jp';
    as('admin');
    g.api('master.user', { item: { email: staff3, name: '山本 さき', role: 'staff', facilityId: f3, classIds: t.hoshi } });
    // strict でないとき：確認済みの書類に afterEdit はない（今までどおり）
    g.as(staff3);
    const s0 = g.api('records.save', { docType: 'diary', facilityId: f3, classId: t.hoshi, content: fullDiary({ date: uniqDate() }), submit: true });
    assert.strictEqual(approve('director3', s0.id).status, 'approved');
    as('director3');
    assert.strictEqual(get(s0.id).afterEdit, null);
    setting({ approverEdit: 'strict' });
    // こすもす保育園（園長1人だけ）：開き直す前から「直すと確認できる人がいなくなる」と分かる
    const v0 = get(s0.id);
    assert.deepStrictEqual(v0.reopenModes, ['self', 'return']);
    assert.deepStrictEqual(v0.afterEdit, { candidates: [], noApprover: true }, JSON.stringify(v0.afterEdit));
    // 作った人（保育者）には出さない（自分で直す、がない）
    g.as(staff3);
    assert.strictEqual(get(s0.id).afterEdit, null);
    // 知らせたとおりになる：自分で直す → 再確認待ち（まだ直していないので確認できる。直したら…の知らせは同じ）→ 直して保存すると確認できる人がいない
    as('director3');
    const ro = g.api('records.reopen', { id: s0.id, reason: '欠席の人数のまちがい', mode: 'self' }).record;
    assert.strictEqual(ro.status, 'recheck');
    assert.strictEqual(ro.canApprove, true);
    assert.deepStrictEqual(ro.afterEdit, { candidates: [], noApprover: true }, '再確認待ちにしたあとの知らせ：' + JSON.stringify(ro.afterEdit));
    const w = g.api('records.save', { id: s0.id, docType: 'diary', facilityId: f3, baseVersion: ro.version, content: Object.assign({}, ro.content, { attendance: '在籍9名／欠席2名' }) });
    assert.strictEqual(w.status, 'recheck');
    assert.strictEqual(w.noApprover, true);
    assert.strictEqual(w.noApproverWhy, 'edited');
    // 「作成した人に直してもらう」（差し戻す）なら、今回直した人は空のまま：出し直したら園長が確認できる
    g.as(staff3);
    const s1 = g.api('records.save', { docType: 'diary', facilityId: f3, classId: t.hoshi, content: fullDiary({ date: uniqDate() }), submit: true });
    approve('director3', s1.id);
    as('director3');
    const back = g.api('records.reopen', { id: s1.id, reason: '欠席の理由を足して', mode: 'return' }).record;
    assert.strictEqual(back.status, 'returned');
    g.as(staff3);
    const v1 = get(s1.id);
    g.api('records.save', { id: s1.id, docType: 'diary', facilityId: f3, baseVersion: v1.version, content: Object.assign({}, v1.content, { attendance: '在籍9名／欠席1名（発熱）' }), submit: true });
    as('director3');
    assert.strictEqual(get(s1.id).canApprove, true, '差し戻して出し直した書類を、直していない園長が確認できない');
    // さくら（主任と園長）：主任が確認した日誌を主任が「自分で直す」と、直したあとの確認は園長
    const s2 = submitNew('staff', 'diary');
    approve('leader', s2.id);
    as('leader');
    const v2 = get(s2.id);
    assert(v2.reopenModes.indexOf('self') >= 0, JSON.stringify(v2.reopenModes));
    assert.strictEqual(v2.afterEdit.noApprover, false);
    assert(v2.afterEdit.candidates.length >= 1 && v2.afterEdit.candidates.indexOf('主任 美香') < 0, JSON.stringify(v2.afterEdit));
    assert(!/@/.test(JSON.stringify(v2.afterEdit)), 'afterEdit にメールアドレス');
    const ro2 = g.api('records.reopen', { id: s2.id, reason: '天気のまちがい', mode: 'self' }).record;
    const w2 = g.api('records.save', { id: s2.id, docType: 'diary', baseVersion: ro2.version, content: Object.assign({}, ro2.content, { weather: '雨' }) });
    assert.strictEqual(w2.approveBlock, 'edited');
    assert.deepStrictEqual(w2.candidates, v2.afterEdit.candidates, '開き直す前の知らせと、直したあとの確認する人がちがう');
    setting({ approverEdit: 'notice' });
  });

  test('「自分で直す」で主任が直し、園長が確認：作った人に直されたことを知らせる（editedUnseen・メール）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('director', s.id);
    as('leader');
    const ro = g.api('records.reopen', { id: s.id, reason: '欠席の人数のまちがい', mode: 'self' }).record;
    assert.strictEqual(ro.status, 'recheck');
    g.api('records.save', { id: s.id, docType: 'diary', baseVersion: ro.version, content: Object.assign({}, ro.content, { attendance: '在籍12名／欠席3名' }) });
    const m0 = g.state.mails.length;
    const ap = approve('director', s.id);
    assert.strictEqual(ap.status, 'approved');
    assert.strictEqual(ap.stamps.items[0].edited, false);
    const tell = mailsSince(m0).filter(x => x.to === USERS.staff);
    assert(tell.length === 1 && /主任 美香さんが内容を直し/.test(tell[0].body), JSON.stringify(tell.map(x => x.subject)));
    assert(!/欠席3名/.test(tell[0].body), 'メールに項目の文');
    as('staff');
    assert.strictEqual(g.api('home.counts', {}).edited, 1);
    assert.strictEqual(get(s.id).editedByApprover, true);
  });

  test('確認した版の行は、その記録の行だけを読む（ほかの記録の確認した版を3000行はさんでも、開くのは行だけ）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    const X = C();
    const part = X.Db.partName('approvedVersions', X.U.today().slice(0, 4));
    const big = {};
    for (let i = 0; i < 20; i++) big['k' + i] = 'あいうえお'.repeat(20);
    const sh = X.Db.sheet('approvedVersions', part, true);
    const h = X.Db.header('approvedVersions', sh);
    const rows = [];
    for (let i = 0; i < 3000; i++) {
      const o = { id: 'V-x' + i, recordId: 'R-other-' + i, facilityId: f1, docType: 'diary', stage: '', version: 1, cycle: 1, seal: 'v1:00', keyId: 'k', at: '2026-01-01T00:00:00', approvers: '[]', meta: '{}', content: JSON.stringify(big), template: '', rowSeal: 'x' };
      const arr = new Array(h.width).fill('');
      Object.keys(h.map).forEach(k => { if (o[k] !== undefined) arr[h.map[k]] = o[k]; });
      rows.push(arr);
    }
    const start = sh.getLastRow() + 1;
    if (sh.getMaxRows() < start + rows.length) sh.insertRowsAfter(sh.getMaxRows(), start + rows.length - sh.getMaxRows());
    sh.getRange(start, 1, rows.length, h.width).setValues(rows);
    X.Db.reset();
    as('staff');
    const ro = g.api('records.reopen', { id: s.id, reason: '日付のまちがい', mode: 'creator' }).record;
    g.api('records.save', { id: s.id, docType: 'diary', baseVersion: ro.version, content: Object.assign({}, ro.content, { weather: '雨' }), submit: true });
    approve('leader', s.id);
    assert.strictEqual(C().Approval.snapshotRows(s.id).length, 2);
    g.resetIo();
    as('staff');
    const got = get(s.id);
    assert.strictEqual(got.stamps.final, true);
    const io = g.io('確認した版');
    assert(io.rowReads <= 4 && io.fullReads === 0, '確認した版を行のあいだまで読んだ: ' + JSON.stringify(io));
    // 確認した版を開く（版1）も、行だけ
    g.resetIo();
    const v1 = g.api('records.version', { id: s.id, version: s.version });
    assert.strictEqual(v1.version, s.version);
    const io2 = g.io('確認した版');
    assert(io2.rowReads <= 4 && io2.fullReads === 0, JSON.stringify(io2));
  });

  test('削除と元に戻すは、書きかえられる人だけ：見るだけの本部（WS-B の hqEdit なし）は確認済みも下書きも消せず、戻せない', () => {
    t.fresh();
    const X = C();
    const orig = X.Access.canEdit;
    // WS-B の決まり（hqEdit がなければ、本部は園の記録を見るだけ）を、ここでは Access.canEdit で同じにする
    X.Access.canEdit = function (ctx, rec) { return ctx.role === 'hq' && rec.facilityId !== 'ALL' ? false : orig.call(X.Access, ctx, rec); };
    try {
      as('hq');
      const r1 = get(R.R1);
      assert.strictEqual(r1.canEdit, false);
      assert.strictEqual(r1.canDelete, false, '見るだけの本部に「削除」を出した');
      assert.strictEqual(get(R.R6).canDelete, false);
      const e1 = throwsCode(() => g.api('records.delete', { id: R.R1, reason: '本部の判断で削除' }), 'FORBIDDEN');
      assert(/書きかえる権限がないため/.test(e1.message), e1.message);
      throwsCode(() => g.api('records.delete', { id: R.R6, reason: '本部の判断で削除' }), 'FORBIDDEN');
      throwsCode(() => g.api('records.reopen', { id: R.R1, reason: '本部で直したい', mode: 'self' }), 'FORBIDDEN');
      // 園長が消した確認済みと、保育者が消した下書きを、見るだけの本部は戻せない
      as('director');
      g.api('records.delete', { id: R.R1, reason: '重複していたため削除' });
      as('staff');
      const d = make('staff', 'diary');
      as('staff');
      g.api('records.delete', { id: d.id });
      as('hq');
      const tl = g.api('trash.list', {});
      [R.R1, d.id].forEach(id => {
        const row = tl.find(x => x.id === id);
        assert(!row || row.canRestore === false, JSON.stringify(row));
        const code = tryCode(() => g.api('trash.restore', { entity: 'records', id }));
        assert(code === 'FORBIDDEN' || code === 'NOT_FOUND', id + ' を見るだけの本部が戻せた: ' + code);
      });
    } finally { X.Access.canEdit = orig; }
    // WS-B の決まりそのもの（設定 hqEdit がオフ＝既定）でも、見るだけの本部は消せない（Access.canDelete）
    t.fresh();
    as('hq');
    assert.strictEqual(get(R.R1).canDelete, false, 'hqEdit がオフの本部に「削除」を出した');
    const e2 = throwsCode(() => g.api('records.delete', { id: R.R1, reason: '本部の判断で削除' }), 'FORBIDDEN');
    assert(/書きかえる権限がないため/.test(e2.message), e2.message);
    // 書きかえられる本部（hqEdit がオン）は、理由を書けば確認済みを消せる
    setting({ hqEdit: 'TRUE' });
    assert.strictEqual(get(R.R1).canDelete, true);
    assert.strictEqual(g.api('records.delete', { id: R.R1, reason: '本部の判断で削除' }), true);
    setting({ hqEdit: 'FALSE' });
  });

  test('削除した確認済み・提出中の書類を戻せるのは、消せる人だけ（保育者・主任は園長が消した確認済みを戻せない）', () => {
    t.fresh();
    as('director');
    assert.strictEqual(g.api('records.delete', { id: R.R1, reason: '重複していたため削除' }), true);
    as('staff');
    const tl = g.api('trash.list', {});
    const row = tl.find(x => x.id === R.R1);
    assert(row && row.canRestore === false && row.reason === '重複していたため削除', JSON.stringify(row));
    throwsCode(() => g.api('trash.restore', { entity: 'records', id: R.R1 }), 'FORBIDDEN');
    as('leader');
    throwsCode(() => g.api('trash.restore', { entity: 'records', id: R.R1 }), 'FORBIDDEN');
    as('director');
    assert.strictEqual(g.api('trash.list', {}).find(x => x.id === R.R1).canRestore, true);
    const back = g.api('trash.restore', { entity: 'records', id: R.R1 });
    assert.strictEqual(back.deleted, false);
    assert.strictEqual(back.stamps.final, true);
    // 主任が片づけた提出中の重なり：作った保育者は戻せない。主任は戻せる
    const s = submitNew('staff', 'diary');
    as('leader');
    g.api('records.delete', { id: s.id, reason: '同じ日の日誌が2つあったため' });
    as('staff');
    throwsCode(() => g.api('trash.restore', { entity: 'records', id: s.id }), 'FORBIDDEN');
    as('leader');
    assert.strictEqual(g.api('trash.restore', { entity: 'records', id: s.id }).status, 'submitted');
    // 下書きは、作った人が戻せる（今までどおり）
    const d = make('staff', 'diary');
    as('staff');
    g.api('records.delete', { id: d.id });
    assert.strictEqual(g.api('trash.restore', { entity: 'records', id: d.id }).deleted, false);
  });

  test('第一報：送れなかった（送信の上限）と「もう送ってあった」を分ける。提出したあとは第一報を送らない（INVALID_STATE）', () => {
    t.fresh();
    g.state.mailQuota = 0;
    const d = make('staff', 'incident', { level: '受診が必要なけが' });
    assert(d.firstReport && d.firstReport.sent === 0 && d.firstReport.failed === true && d.firstReport.already === false, JSON.stringify(d.firstReport));
    as('staff');
    const a1 = g.api('records.alert', { id: d.id });
    assert(a1.sent === 0 && a1.failed === true && a1.already === false, JSON.stringify(a1));
    g.state.mailQuota = 100;
    const a2 = g.api('records.alert', { id: d.id });
    assert(a2.sent === 4 && !a2.failed && !a2.already, JSON.stringify(a2));
    const a3 = g.api('records.alert', { id: d.id });
    assert(a3.sent === 0 && a3.already === true && !a3.failed, JSON.stringify(a3));
    // 提出したあと・確認済みは送らない
    const s = submitNew('staff', 'incident', { level: 'ヒヤリハット（けがなし）' });
    as('staff');
    const m0 = g.state.mails.length;
    throwsCode(() => g.api('records.alert', { id: s.id }), 'INVALID_STATE');
    approve('director', s.id);
    as('staff');
    throwsCode(() => g.api('records.alert', { id: s.id }), 'INVALID_STATE');
    assert.strictEqual(g.state.mails.length, m0);
  });

  test('編集用のコピー（Googleドキュメント）には確認印・確認コードを書かない', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    const ap = approve('leader', s.id);
    assert(ap.stamps.final && ap.stamps.code);
    as('staff');
    const gd = g.api('export.record', { id: s.id, format: 'gdoc' });
    const text = g.drive.docText(g.drive.peek(fileIdOf(gd.url)).doc);
    assert(text.indexOf(ap.stamps.code) < 0 && text.indexOf('確認コード ') < 0, '編集用のコピーに確認コード');
    assert(!/^確認：/m.test(text), '編集用のコピーに確認印の行');
    // 本文には何も足さない（spec 1.4。保護者へのおたよりをこのコピーから作るため）。編集用のコピーであることは名前と説明に（WS-B）
    assert(text.indexOf('編集用のコピー') < 0, text.slice(-200));
    const f = g.drive.peek(fileIdOf(gd.url));
    assert(/^編集用_/.test(f.name) && /編集用のコピー/.test(f.description || ''), f.name + ' / ' + f.description);
    // Word（保存用）には今までどおり確認コード
    const docx = b64(g.api('export.record', { id: s.id, format: 'docx' }).data);
    assert(docx.indexOf('確認コード ' + ap.stamps.code) >= 0);
  });

  test('計画の確認した版には、計画の部分だけ（振り返りを一緒に書いてあっても、確認した版に振り返りは入らない）', () => {
    t.fresh();
    as('staff');
    const date = uniqDate();
    const w = g.api('records.save', { docType: 'weekly', facilityId: f1, classId: usagi, content: fullContent('weekly', { date }), submit: true });
    assert.strictEqual(w.stage, 'plan');
    assert(w.content.reflection, 'お試しの週案に振り返りがない');
    const ap = approve('leader', w.id);
    assert.strictEqual(ap.stage, 'plan');
    as('staff');
    const v = g.api('records.version', { id: w.id, version: ap.approvedVersion });
    assert.strictEqual(v.stage, 'plan');
    assert.strictEqual(v.content.reflection, undefined, '計画の確認した版に評価・反省');
    assert(v.content.aim, '計画の確認した版に、ねらいがない');
    const parts = C().Approval.reviewParts(get(w.id).template);
    Object.keys(parts.cols).forEach(k => (v.content[k] || []).forEach(r => parts.cols[k].forEach(c => assert.strictEqual(r[c], undefined, k + '.' + c + ' が入った'))));
    assert.strictEqual(C().Approval.verifyRow(C().Approval.snapshotFor(w.id, ap.approvedVersion)), 'ok');
  });

  test('開く・印刷のたびにスクリプトのプロパティを何度も読まない（封印の鍵・v6への更新の状態は1回の実行で1回）', () => {
    t.fresh();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    const X = C();
    const orig = X.Props.get;
    const reads = {};
    X.Props.get = function (k) { reads[k] = (reads[k] || 0) + 1; return orig.call(this, k); };
    try {
      as('staff');
      assert.strictEqual(get(s.id).stamps.final, true);
    } finally { X.Props.get = orig; }
    // MAINTENANCE は api() の入口の関門（Code.gs。WS-B がキャッシュする）と、開いたときの書きこみの前の1回だけ
    Object.keys(reads).forEach(k => assert(reads[k] <= (k === 'MAINTENANCE' ? 2 : 1), k + ' を ' + reads[k] + ' 回読んだ'));
    assert(reads.INTEGRITY_KEY === 1, '封印の鍵を読んでいない（確かめていない）: ' + JSON.stringify(reads));
  });
  test('期間の終わった任せの片づけは、職員の表のロックの中で読み直す（ほかの人が同時に片づけた・職員の画面で任せ直した、を上書きしない）', () => {
    t.fresh();
    const X = C();
    const today = X.U.today();
    const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    X.Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: yesterday, until: yesterday, reason: '研修' }] });
    const before = opsCount('不在のあいだの確認の任せが終わった');
    X.Db.reset();
    X.Db.all('users');   // ロックの前に読んだ（ホームの件数の「終わった任せがあるか」）
    // ロックを待っているあいだに、ほかの人が片づけて、職員の画面で新しく任せ直した
    g.state.onLock = [() => {
      g.as(USERS.admin);
      X.Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: yesterday, until: yesterday, reason: '研修', ended: true }, { to: USERS.leader, from: today, until: today, reason: '出張' }] });
    }];
    let n;
    try { n = X.Approval.expireAway(null); } finally { g.state.onLock = []; }
    assert.strictEqual(n, 0, 'もう片づいていた任せを、また片づけた');
    X.Db.reset();
    const away = X.Db.get('users', USERS.director).away;
    assert.strictEqual(away.length, 2, '任せ直したことを上書きした: ' + JSON.stringify(away));
    assert.strictEqual(opsCount('不在のあいだの確認の任せが終わった'), before);
    assert(g.state.lockLog.some(l => !l.busy), 'ロックを取っていない');
  });

  test('期間の終わった「確認を任せる」は、その日はじめてホームの件数を出したときに終わった印をつけ、操作記録に1回だけ残す', () => {
    t.fresh();
    const X = C();
    const today = X.U.today();
    const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    X.Db.update('users', USERS.director, { away: [{ to: USERS.leader, from: yesterday, until: yesterday, reason: '研修' }] });
    X.Db.reset();
    g.state.cache.script = {};
    const before = opsCount('不在のあいだの確認の任せが終わった');
    as('staff');
    g.api('home.counts', {});
    X.Db.reset();
    const away = X.Db.get('users', USERS.director).away;
    assert(Array.isArray(away) && away[0] && away[0].ended === true, JSON.stringify([today, yesterday, away, X.Db.get('users', USERS.director)]));
    assert.strictEqual(opsCount('不在のあいだの確認の任せが終わった'), before + 1);
    const logs = X.Db.all('opLog', X.Db.partName('opLog', X.U.month())).filter(x => x.action === '不在のあいだの確認の任せが終わった');
    assert(/主任 美香（/.test(logs[logs.length - 1].detail), JSON.stringify(logs));
    as('leader');
    g.api('home.counts', {});
    X.Db.reset();
    assert.strictEqual(opsCount('不在のあいだの確認の任せが終わった'), before + 1, '2回目も操作記録に残した');
  });

  /* ===================== 統合のときの見直し（A の3回目の指摘の残り・spec 7.6 の「開き直しと第一報のメール」） ===================== */

  /* 確認の流れを途中で変えたとき（設定の「確認の流れ」・「おすすめに戻す」・書式の流れ）：確認は、記録した段と同じ段にだけ数える。
     前の流れの段で受けた確認で、今の流れの段を埋めない（A の3回目の見直しの major。リードの決め：今の流れでくらべる） */

  test('確認の流れを途中で変えた（園長 → どちらか）：主任の途中の確認は「どちらか」の段を埋めない。確認待ちのままで、主任も園長も今の段を確認できる', () => {
    t.fresh();
    setting({ 'approveRoute.diary': 'director' });
    const a = submitNew('staff', 'diary');
    const pre = approve('leader', a.id);
    assert.strictEqual(pre.status, 'submitted');
    setting({ 'approveRoute.diary': 'any' });
    // 前の流れの段（主任の途中の確認）は、今の「どちらか」の段に数えない：段は「まだ」、確認印にも出ない
    as('staff');
    const mine = get(a.id);
    assert.strictEqual(mine.status, 'submitted');
    assert.deepStrictEqual(mine.route.steps.map(x => x.step + ':' + x.state), ['any:waiting'], JSON.stringify(mine.route.steps));
    assert.deepStrictEqual(mine.route.stale.map(x => x.label), ['主任 美香'], '作った人に、数えない確認が見えない');
    assert.strictEqual(mine.route.ready, false);
    assert.deepStrictEqual(mine.stamps.items, [], '数えない確認を確認印に出した');
    assert(mine.candidates.indexOf('園長 花子') >= 0 && mine.candidates.indexOf('主任 美香') >= 0, JSON.stringify(mine.candidates));
    assert.strictEqual(JSON.stringify(mine.route).indexOf('@'), -1, '画面にメールアドレス');
    // 前に確認した主任：「もう確認しました」にしない。今の段をもう一度確認できる（自分の確認が数えられていないことが分かる）
    as('leader');
    const lv = get(a.id);
    assert.strictEqual(lv.canApprove, true, '前に確認した主任が、今の段を確認できない');
    assert.strictEqual(lv.approveBlock, '');
    assert.strictEqual(lv.route.mineStale, true);
    assert.strictEqual(lv.approveFinish, false);
    // 園長も：確認待ちの一覧・件数に出て、一覧の段の文で流れが変わったことが分かる
    as('director');
    assert.strictEqual(get(a.id).canApprove, true);
    const item = g.api('records.review', {}).items.find(x => x.id === a.id);
    assert(item && /流れが変わり、前の確認は数えません/.test(item.stepLabel) && /主任か園長の確認待ち/.test(item.stepLabel), JSON.stringify(item && item.stepLabel));
    assert(g.api('home.counts', {}).review >= 1);
    // 園長が確認 → 確認済み。確認印・確認した人・封印・確認した版は、今の段を埋めた園長だけ
    const ops0 = opsCount('確認の流れが変わったため、前の段の確認を数えずに確認済みにした');
    const done = approve('director', a.id);
    assert.strictEqual(done.status, 'approved');
    assert.strictEqual(done.stamps.final, true);
    assert.deepStrictEqual(done.stamps.items.map(x => x.label), ['園長 花子'], '数えない確認を確認印に入れた');
    assert.strictEqual(done.approvedBy, '園長 花子');
    assert.strictEqual(opsCount('確認の流れが変わったため、前の段の確認を数えずに確認済みにした') - ops0, 1);
    const X = C();
    X.Db.reset();
    const raw = X.Db.get('records', a.id).approvals.filter(x => x.type === 'approve');
    assert.strictEqual(JSON.stringify(raw.map(x => [x.name, x.slot, !!x.stale])), JSON.stringify([['主任 美香', 'leader', true], ['園長 花子', 'any', false]]), JSON.stringify(raw));
    const row = X.Approval.snapshotRows(a.id)[0];
    assert.strictEqual(JSON.stringify(row.approvers.map(x => x.label)), JSON.stringify(['園長 花子']), '確認した版に数えない確認');
    // あとで流れを戻しても、確認済みの封印・確認印は変わらない（封印は流れに左右されない）
    setting({ 'approveRoute.diary': 'director' });
    as('staff');
    const after = get(a.id);
    assert.strictEqual(after.integrity, 'ok');
    assert.strictEqual(after.stamps.final, true);
    assert.deepStrictEqual(after.stamps.items.map(x => x.label), ['園長 花子']);
    // 一覧の確認印（確認した人）も同じ
    const listed = g.api('records.list', { status: 'approved' }).items.find(x => x.id === a.id);
    assert(listed && listed.stamps && listed.stamps.by === '園長 花子', JSON.stringify(listed && listed.stamps));
    setting({ 'approveRoute.diary': 'any' });
  });

  test('確認の流れを途中で変えた（両方 → どちらか）：主任の段の確認は「どちらか」の段を埋めない。前に確認した主任がもう一度確認すると、今の段の確認として1つだけ残る', () => {
    t.fresh();
    setting({ 'approveRoute.diary': 'both' });
    const b = submitNew('staff', 'diary');
    approve('leader', b.id);
    setting({ 'approveRoute.diary': 'any' });
    // 前の不具合：主任の確認で今の段が埋まり、確認待ちのまま、だれも確認できなかった
    as('director2');
    assert.strictEqual(get(b.id).canApprove, true, '副園長が確認できない');
    as('leader2');
    assert.strictEqual(get(b.id).canApprove, true, 'もう一人の主任が確認できない');
    // 前に確認した主任：already（もう確認しました）ではなく、今の段の確認になる
    const fin = approve('leader', b.id);
    assert.strictEqual(fin.status, 'approved');
    assert.strictEqual(fin.already, undefined, '確認待ちのまま already を返した');
    assert.deepStrictEqual(fin.stamps.items.map(x => x.label), ['主任 美香']);
    const X = C();
    X.Db.reset();
    const raw = X.Db.get('records', b.id).approvals.filter(x => x.type === 'approve');
    assert.strictEqual(JSON.stringify(raw.map(x => [x.slot, !!x.stale])), JSON.stringify([['leader', true], ['any', false]]), JSON.stringify(raw));
    // 候補でない人（作った人）は確認できない
    setting({ 'approveRoute.diary': 'both' });
    const c = submitNew('staff', 'diary');
    approve('leader', c.id);
    setting({ 'approveRoute.diary': 'any' });
    as('staff');
    assert.strictEqual(get(c.id).canApprove, false);
    throwsCode(() => g.api('records.status', { id: c.id, action: 'approve', version: get(c.id).version }), 'SELF_APPROVE');
    setting({ 'approveRoute.diary': 'any' });
  });

  test('確認の流れを途中で変えた（両方 → 園長）：今の流れの段がもうそろっている確認待ちは、段の候補が「確認済みにする」で仕上げる（確認印は足さない・なくてもよい段は足せる）', () => {
    t.fresh();
    const X = C();
    const prep = () => {
      setting({ 'approveRoute.diary': 'both' });
      const s = submitNew('staff', 'diary');
      approve('director', s.id);
      setting({ 'approveRoute.diary': 'director' });
      return s;
    };
    // 1) 前に確認した園長：確認を足さずに確認済みにする
    const a = prep();
    as('staff');
    const sv = get(a.id);
    assert.strictEqual(sv.status, 'submitted');
    assert.strictEqual(sv.route.ready, true, '作った人に、段がそろっていることが見えない');
    assert.deepStrictEqual(sv.route.stale, []);
    as('director');
    const dv = get(a.id);
    assert.strictEqual(dv.canApprove, true);
    assert.strictEqual(dv.approveFinish, true);
    const n0 = X.Db.get('records', a.id).approvals.length;
    const d1 = approve('director', a.id);
    assert.strictEqual(d1.status, 'approved');
    assert.deepStrictEqual(d1.stamps.items.map(x => x.label), ['園長 花子']);
    X.Db.reset();
    assert.strictEqual(X.Db.get('records', a.id).approvals.length, n0, '確認を足した');
    assert.strictEqual(d1.integrity, 'ok');
    // 2) まだ確認していない副園長：確認を足さずに確認済みにする（園長の段はもう埋まっている）
    const b = prep();
    as('director2');
    assert(g.api('records.review', {}).items.some(x => x.id === b.id && /確認の段はそろっています/.test(x.stepLabel)), '確認待ちの一覧に出ない');
    assert.strictEqual(get(b.id).approveFinish, true);
    const d2 = approve('director2', b.id);
    assert.strictEqual(d2.status, 'approved');
    assert.deepStrictEqual(d2.stamps.items.map(x => x.label), ['園長 花子'], '仕上げた人の確認印を足した');
    // 3) 主任：まだ埋まっていない「主任（途中の確認）」の段を埋めて確認済みにする（主任の確認として残る）
    const c = prep();
    as('leader');
    assert.strictEqual(get(c.id).approveFinish, false);
    const d3 = approve('leader', c.id);
    assert.strictEqual(d3.status, 'approved');
    assert.deepStrictEqual(d3.stamps.items.map(x => x.label).sort(), ['主任 美香', '園長 花子'].sort());
    // 作った人は仕上げられない
    const e = prep();
    as('staff');
    throwsCode(() => g.api('records.status', { id: e.id, action: 'approve', version: get(e.id).version }), 'SELF_APPROVE');
    setting({ 'approveRoute.diary': 'any' });
  });

  test('「確認」の段は、埋められる人の組でくらべる：園長が作った書類の「確認」を本部が埋めたあと、主任が確認する決まりに変えたら、本部の確認は数えない', () => {
    t.fresh();
    const X = C();
    // 園長が作った書類・両方の流れ・「園長が作った書類を確認する人」は本部 → 主任の段（主任）＋確認の段（本部。岡田 誠を f1 の代理に）
    X.Db.update('users', USERS.hqF1, { approveScope: f1 });
    X.Db.reset();
    setting({ 'approveRoute.minutes': 'both', directorDocCheck: 'hq' });
    const m = submitNew('director', 'minutes');
    assert.deepStrictEqual(m.route.steps.map(x => x.step + ':' + x.state), ['director:waived', 'leader:waiting', 'check:waiting'], JSON.stringify(m.route.steps));
    assert(m.route.steps[2].names.indexOf('岡田 誠') >= 0, JSON.stringify(m.route.steps));
    const h = approve('hqF1', m.id);
    assert.strictEqual(h.status, 'submitted');
    assert.strictEqual(h.route.steps.find(x => x.step === 'check').state, 'done');
    // 主任が確認する決まりに戻す：今の「確認」の段は主任の組。本部の確認は数えない
    setting({ directorDocCheck: 'leader' });
    as('director');
    const v = get(m.id);
    assert.deepStrictEqual(v.route.steps.map(x => x.step + ':' + x.state), ['director:waived', 'leader:waiting', 'check:waiting'], JSON.stringify(v.route.steps));
    assert.strictEqual(v.route.stale.length, 1, JSON.stringify(v.route.stale));
    approve('leader', m.id);
    const done = approve('leader2', m.id);
    assert.strictEqual(done.status, 'approved');
    assert(!done.stamps.items.some(x => x.proxy === 'hq'), '数えない本部の確認を確認印に入れた：' + JSON.stringify(done.stamps.items));
    assert.strictEqual(done.stamps.items.length, 2);
    setting({ 'approveRoute.minutes': 'any' });
  });

  test('書式ごとの確認の流れを途中で変えた（独自の書式：両方 → どちらか）ときも、前の段の確認では埋めない', () => {
    t.fresh();
    as('director');
    const tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '保健日誌（流れのテスト）', route: 'both' } });
    assert.strictEqual(tpl.route, 'both');
    const s = submitNew('staff', 'custom', {}, { templateId: tpl.id });
    assert.strictEqual(s.route.key, 'both', JSON.stringify(s.route));
    approve('leader', s.id);
    as('director');
    const t2 = g.api('templates.save', { template: { id: tpl.id, docType: 'custom', facilityId: f1, name: '保健日誌（流れのテスト）', route: 'any', fields: tpl.fields } });
    assert.strictEqual(t2.route, 'any');
    const v = get(s.id);
    assert.strictEqual(v.route.key, 'any');
    assert.strictEqual(v.status, 'submitted');
    assert.deepStrictEqual(v.route.steps.map(x => x.step + ':' + x.state), ['any:waiting'], JSON.stringify(v.route.steps));
    assert.strictEqual(v.canApprove, true);
    const done = approve('director', s.id);
    assert.strictEqual(done.status, 'approved');
    assert.deepStrictEqual(done.stamps.items.map(x => x.label), ['園長 花子']);
  });

  test('確認した版の行の書式が大きすぎて残さなかったときも、行の封印は合う（確認した版を開いても「書きかえられています」にならない）', () => {
    t.fresh();
    const X = C();
    const s = submitNew('staff', 'diary');
    const keep = X.Db.CELL_LIMIT;
    try {
      X.Db.CELL_LIMIT = 200;
      approve('leader', s.id);
    } finally { X.Db.CELL_LIMIT = keep; }
    X.Db.reset();
    const row = X.Approval.snapshotRows(s.id)[0];
    assert.strictEqual(row.template, null, '大きすぎた書式は空（null）で残す');
    assert.strictEqual(X.Approval.verifyRow(row), 'ok', '書式を残さなかった行の封印が合わない');
    as('staff');
    const v = g.api('records.version', { id: s.id, version: row.version });
    assert.strictEqual(v.integrity, 'ok');
    assert(/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(v.code), v.code);
    assert.strictEqual(get(s.id).stamps.final, true);
  });

  test('確認した版の行のタイトル・書式の書きかえ：開いた画面・印刷は書きかえられたタイトル・見出しを出さず、確認印も出さない（操作記録に残す）', () => {
    t.fresh();
    const X = C();
    const s = submitNew('staff', 'diary');
    approve('leader', s.id);
    as('staff');
    const title0 = get(s.id).title;
    X.Db.reset();
    const row = X.Approval.snapshotRows(s.id)[0];
    const fields = row.template.fields.map(f => f.key === 'children' ? Object.assign({}, f, { label: '（偽の見出し）主任の判断' }) : f);
    X.Db.update('approvedVersions', row.id, { meta: Object.assign({}, row.meta, { title: '書きかえたタイトル' }), template: Object.assign({}, row.template, { fields }) }, X.Db.partName('approvedVersions', row.at.slice(0, 4)));
    X.Db.reset();
    const ops0 = opsCount('確認した版の行がアプリの外で変わっていた');
    as('staff');
    const r = get(s.id);
    assert.strictEqual(r.integrity, 'changed-outside');
    assert.strictEqual(r.stamps.final, false);
    assert.strictEqual(r.title, title0, '書きかえたタイトルを出した');
    assert(!r.template.fields.some(f => /偽の見出し/.test(f.label)), '書きかえた見出しを出した');
    const html = g.call('doGet', { parameter: { page: 'print', id: s.id, mode: 'sheet' } }).getContent();
    assert(html.indexOf('書きかえたタイトル') < 0 && html.indexOf('偽の見出し') < 0, '印刷に書きかえた行の値が出た');
    assert.strictEqual(opsCount('確認した版の行がアプリの外で変わっていた') - ops0, 1, '操作記録');
  });

  test('メール（spec 7.6）：「自分で直す」で再確認待ち → ほかの確認する人に「再確認をお願いします」（直した本人には送らない）。差し戻す → 作った人に。作った人が直す → 送らない', () => {
    t.fresh();
    setting({ notifySubmit: 'TRUE', notifyIncident: 'TRUE' });
    const to = (list) => [].concat.apply([], list.map(m => [].concat(m.to))).join(',').split(',').filter(Boolean);
    // 自分で直す（園長）→ 主任・副園長に再確認のお願い
    const a = submitNew('staff', 'diary');
    approve('leader', a.id);
    let n = g.state.mails.length;
    as('director');
    const ro = g.api('records.reopen', { id: a.id, reason: '天気のまちがいを直す', mode: 'self' }).record;
    assert.strictEqual(ro.status, 'recheck');
    let sent = mailsSince(n);
    assert(sent.length >= 1 && sent.every(m => /再確認をお願いします/.test(m.subject)), JSON.stringify(sent.map(m => m.subject)));
    const who = to(sent);
    assert(who.indexOf(USERS.leader) >= 0, '主任に再確認のお願いが届かない：' + who.join(','));
    assert(who.indexOf(USERS.director) < 0, '直した本人（園長）に送った');
    assert(who.indexOf(USERS.staff) < 0, '作った人に再確認のお願いを送った');
    // 同じ回でもう一度開いても（同じ版・同じ回）2回は送らない：保存（版が上がる）では送らない
    n = g.state.mails.length;
    g.api('records.save', { id: a.id, docType: 'diary', baseVersion: ro.version, content: Object.assign({}, ro.content, { weather: '雨' }) });
    assert.strictEqual(mailsSince(n).length, 0, '再確認待ちの保存でメールを送った');
    // 作成した人に直してもらう → 作った人に差し戻しのメール
    const b = submitNew('staff', 'diary');
    approve('leader', b.id);
    n = g.state.mails.length;
    as('director');
    g.api('records.reopen', { id: b.id, reason: '子どもの姿を書き足してほしい', mode: 'return' });
    sent = mailsSince(n);
    assert(sent.length === 1 && to(sent).join() === USERS.staff && /差し戻されました/.test(sent[0].subject), JSON.stringify(sent.map(m => [m.to, m.subject])));
    // 作った人が直す（下書き）→ だれにも送らない
    const c = submitNew('staff', 'diary');
    approve('leader', c.id);
    n = g.state.mails.length;
    as('staff');
    g.api('records.reopen', { id: c.id, reason: '日付のまちがいを直す', mode: 'creator' });
    assert.strictEqual(mailsSince(n).length, 0, '作った人が直したときにメールを送った');
    // ヒヤリハット：主任が「自分で直す」→ 園長に再確認のお願い（ヒヤリハットは notifyIncident）
    setting({ notifySubmit: 'FALSE' });
    const inc = submitNew('staff', 'incident');
    approve('director', inc.id);
    n = g.state.mails.length;
    as('director');
    g.api('records.reopen', { id: inc.id, reason: '状況を書き足すため', mode: 'self' });
    sent = mailsSince(n);
    assert(to(sent).indexOf(USERS.director) < 0 && sent.length >= 1 && sent.every(m => /再確認をお願いします/.test(m.subject)), JSON.stringify(sent.map(m => [m.to, m.subject])));
    // どのメールにも書いた文は入らない
    assert(g.state.mails.every(m => [m.subject, m.body].join('\n').indexOf('天気のまちがいを直す') < 0 || /理由/.test(m.body) === false), 'メールに理由・書いた文が入った');
  });

  test('メール（spec 7.6）：保存の途中で止まった確認済み → 再確認待ちになったら、確認の段の候補に「再確認をお願いします」（アプリの名前で、1回だけ）', () => {
    t.fresh();
    setting({ notifySubmit: 'TRUE' });
    const a = submitNew('staff', 'diary');
    approve('leader', a.id);
    // 記録の内容だけ新しい版（保存の途中で止まった形）
    const X = C();
    X.Db.reset();
    const body = X.Db.get('bodies', a.id);
    const rec = X.Db.get('records', a.id);
    X.Db.update('bodies', a.id, { content: Object.assign({}, body.content, { weather: 'くもり' }), bodyVersion: Number(rec.version) + 1, contentHash: X.RecordLife.hashOf(Object.assign({}, body.content, { weather: 'くもり' })) });
    X.Db.reset();
    const n = g.state.mails.length;
    as('staff');
    const r = get(a.id);
    assert.strictEqual(r.status, 'recheck', JSON.stringify([r.status, r.integrity]));
    const sent = mailsSince(n);
    assert(sent.length >= 1 && sent.every(m => /再確認をお願いします/.test(m.subject) && /保存の途中で止まったため/.test(m.body)), JSON.stringify(sent.map(m => [m.subject, m.body.slice(0, 60)])));
    get(a.id);
    assert.strictEqual(mailsSince(n).length, sent.length, '開くたびに送った');
  });

  test('画面に送るもの（spec 7.6）：どの操作の返事にも、確認の生のデータ（approvals）と確認した人のメールアドレスが入らない（保育者・園長で、すべての操作）', () => {
    t.fresh();
    // 主任が確認した日誌（R1）・園長が確認したヒヤリハット・差し戻した書類・開き直した書類
    const inc = submitNew('staff', 'incident');
    approve('director', inc.id);
    const ret = submitNew('staff', 'diary');
    as('leader');
    g.api('records.status', { id: ret.id, action: 'return', comment: '書き足してください', version: get(ret.id).version });
    const ro = submitNew('staff', 'diary');
    approve('leader', ro.id);
    as('leader');
    g.api('records.reopen', { id: ro.id, reason: '天気を直すため', mode: 'self' });
    const ids = [R.R1, inc.id, ret.id, ro.id];
    const approvers = [USERS.leader, USERS.director];
    const payloads = {
      '*': { id: R.R1 },
      'records.get': ids.map(id => ({ id })),
      'records.version': ids.map(id => ({ id })),
      'history.list': ids.map(id => ({ entity: 'records', id })),
      'records.list': [{}, { status: 'approved' }, { mine: 1 }],
      'records.review': [{}, { kind: 'edited' }],
      'export.record': [{ id: R.R1, format: 'docx' }, { id: inc.id, format: 'csv' }],
      'export.bulk': { ids, format: 'csv' }
    };
    // 保育者：どの操作でも、確認した人（主任・園長）のメールアドレスと approvals が出ない
    const staffRes = t.sweepHandlers(USERS.staff, payloads, approvers.concat(['"approvals"']));
    const staffLeaks = staffRes.filter(r => r.leaks.indexOf('response') >= 0).map(r => r.action + ' ' + JSON.stringify(r.payload));
    assert.deepStrictEqual(staffLeaks, [], '保育者の返事に確認の生のデータ・確認した人のメールアドレス');
    // 園長：記録を返す操作では、確認した人（主任）のメールアドレスと approvals が出ない
    // （職員の一覧・ドライブの共有の一覧など、職員を扱う画面のメールアドレスは別：その画面で使うため）
    const recordish = /^(records|history|export|home|trash|review|handover|dash|ai\.|consult|print)/;
    const dirRes = t.sweepHandlers(USERS.director, payloads, [USERS.leader, '"approvals"']);
    const dirLeaks = dirRes.filter(r => recordish.test(r.action) && r.leaks.indexOf('response') >= 0).map(r => r.action + ' ' + JSON.stringify(r.payload));
    assert.deepStrictEqual(dirLeaks, [], '園長の返事に確認の生のデータ・主任のメールアドレス');
    // 印刷画面に入れるデータも同じ（書類として・園の控え・確認した版）
    as('staff');
    [[R.R1, {}], [inc.id, { mode: 'archive' }], [ro.id, { version: '1' }]].forEach(([id, extra]) => {
      const html = g.call('doGet', { parameter: Object.assign({ page: 'print', id, mode: 'sheet' }, extra) }).getContent();
      approvers.concat(['"approvals"', '"createdBy"']).forEach(m => assert(html.indexOf(m) < 0, '印刷画面のデータに ' + m + '（' + id + '）'));
    });
  });
};
