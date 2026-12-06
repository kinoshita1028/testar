/**
 * 見える範囲のテスト — 担当：WS-B（spec 6.4.5 見える範囲の表、6.4.6 すり抜けの確かめ）
 *
 * このファイルは、お試しデータ（R1〜R8・USERS）を入れた直後の状態から始まります。テストごとに t.fresh() で戻します。
 *   R1 うさぎ組の日誌（保育者）  R2 りす組の日誌（主任。「ひみつのしるしQ7」入り）  R3 f1 のヒヤリハット（りす組）
 *   R4 f1 の会議の記録          R5 f2 の日誌（もも組）                             R6 うさぎ組の週案（下書き）
 *   R7 ひよこ組の前の年度の日誌（ひよこ組の進級先はうさぎ組）                       R8 本部（ALL）の会議の記録
 * 使える道具：t.sweepHandlers（操作ごとに写して戻す）、t.snapshotState/restoreState、t.asUser、t.R、t.fresh ほか（dev/tests/helpers.js）
 */
'use strict';
const { createGas } = require('../gas-mock');

module.exports = function (t) {
  const { test, assert, g, USERS, R, f1, f2, usagi, risu, hiyoko, momo, sweepHandlers, throwsCode, tryCode, fullDiary, fullContent } = t;
  const C = () => g.context;
  const ALLR = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'];
  const F1 = ['R1', 'R2', 'R3', 'R4', 'R6', 'R7'];
  const nameOf = (id) => Object.keys(R).find(k => R[k] === id) || '';
  const as = (who) => g.as(USERS[who] || who);
  const sorted = (a) => a.slice().sort();
  const str = (v) => (v === undefined || v === null ? '' : String(v));
  /** GAS のモックの中で作った配列・オブジェクトを、ふつうの値にする（deepStrictEqual で比べるため） */
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const listNames = (who) => { as(who); return sorted(g.api('records.list', { limit: 999 }).items.map(x => nameOf(x.id)).filter(Boolean)); };
  const getNames = (who) => { as(who); return ALLR.filter(k => tryCode(() => g.api('records.get', { id: R[k] })) === 'OK'); };
  const setting = (values) => { g.as(USERS.admin); g.api('settings.save', { values }); };
  const errOf = (fn) => { try { fn(); return { code: 'OK', message: '' }; } catch (e) { return { code: e.code, message: e.message }; } };
  const printOk = (id) => /window\.DATA = \{/.test(g.call('doGet', { parameter: { page: 'print', id } }).getContent());
  const ctxOf = (who) => { C().Db.reset(); C().Settings.reset(); return C().Auth.build(C().Db.get('users', USERS[who] || who)); };
  /** 記録の内容に、すり抜けを見つけるための印を足す（書きかえの入口 Records.mutate を通す） */
  const mark = (id, key, text) => {
    C().Db.reset();
    C().Records.mutate(id, ctxOf('admin'), (rec, tx) => { const c = Object.assign({}, tx.content()); c[key] = str(c[key]) + text; tx.saveBody({ content: c }); });
    C().Db.reset();
  };
  /** 文で確かめる throws */
  const throws = (fn, re) => {
    try { fn(); } catch (e) { assert(re.test(e.message), 'ちがうエラー: ' + e.message); return e; }
    return assert.fail('エラーにならなかった');
  };

  /* ===== 6.4.5 見える範囲の表 ===== */

  // 担当クラスの書類と園全体の書類（class）・園のすべての記録（facility）の両方で、だれに R1〜R8 のどれが見えるか
  const EXPECT = {
    class: {
      admin: ALLR, hq: ALLR, hqBoss: ALLR, hqF1: F1, itAdmin: [],
      director: F1.concat('R8'), director2: F1.concat('R8'), leader: F1.concat('R8'), leader2: F1.concat('R8'), director3: ['R8'],
      // 保育者（うさぎ組）：うさぎ組・園全体の書類・進級（R7）。りす組（R2）・ほかの園（R5）・本部の会議（R8）は見えない
      staff: ['R1', 'R3', 'R4', 'R6', 'R7'], ipadUsagi: ['R1', 'R3', 'R4', 'R6', 'R7'],
      // すべてのクラス（*）：f1 のすべてのクラス（前の年度のひよこ組 R7 も）
      staffAll: F1, staffNurse: ['R3', 'R4'], staff2: ['R5']
    }
  };
  EXPECT.facility = Object.assign({}, EXPECT.class, { staff: F1, ipadUsagi: F1, staffAll: F1, staffNurse: F1 });

  test('見える範囲の表：15人 × R1〜R8 × 一覧・開く・変更の記録・印刷（staffView が class と facility の両方で）', () => {
    t.fresh();
    ['class', 'facility'].forEach(view => {
      setting({ staffView: view });
      Object.keys(EXPECT[view]).forEach(who => {
        const want = sorted(EXPECT[view][who]);
        assert.deepStrictEqual(listNames(who), want, view + ' / ' + who + ' の一覧');
        assert.deepStrictEqual(sorted(getNames(who)), want, view + ' / ' + who + ' が開ける記録');
        as(who);
        ALLR.forEach(k => {
          const vis = want.indexOf(k) >= 0;
          assert.strictEqual(tryCode(() => g.api('history.list', { entity: 'records', id: R[k] })), vis ? 'OK' : 'NOT_FOUND', view + ' / ' + who + ' の変更の記録 ' + k);
          assert.strictEqual(printOk(R[k]), vis, view + ' / ' + who + ' の印刷 ' + k);
        });
      });
    });
    setting({ staffView: 'class' });
  });

  test('見える範囲の表：書き出し・ドキュメント・まとめて・一覧・保存したファイル・AIの参考・候補・ゴミ箱・ヒヤリハット・今日の日誌', () => {
    t.fresh();
    // 書き出し（1件・ドキュメント・まとめて）：見えない記録は「見つからない」
    [['staff', 'R2'], ['staff2', 'R1'], ['hqF1', 'R5'], ['itAdmin', 'R1'], ['staffNurse', 'R1']].forEach(([who, k]) => {
      as(who);
      throwsCode(() => g.api('export.record', { id: R[k], format: 'pdf' }), 'NOT_FOUND');
      throwsCode(() => g.api('records.doc', { id: R[k] }), 'NOT_FOUND');
      throwsCode(() => g.api('records.pdf', { id: R[k] }), 'NOT_FOUND');
      throwsCode(() => g.api('export.open', { id: R[k], kind: 'pdf' }), 'NOT_FOUND');
      throwsCode(() => g.api('export.bulk', { ids: [R[k]], format: 'pdf' }), 'NOT_FOUND');
    });
    as('staff');
    assert(g.api('export.record', { id: R.R1, format: 'pdf' }).data, '見える記録を書き出せない');
    // 一覧の書き出し（CSV）：見える記録だけ
    const csv = (who) => { as(who); return Buffer.from(g.api('export.list', { format: 'csv', from: '2000-01-01' }).data, 'base64').toString('utf8'); };
    const sc = csv('staff');
    assert(sc.indexOf(R.R1) > 0 && sc.indexOf(R.R2) < 0 && sc.indexOf(R.R8) < 0, '保育者の一覧の書き出しに見えない記録がある');
    throwsCode(() => csv('itAdmin'), 'EMPTY');
    // AIの下書きの参考：見えない記録は送らない
    as('staff');
    const n = t.aiMark();
    g.api('ai.draft', { docType: 'diary', facilityId: f1, classId: usagi, input: 'きょうのようす', refs: [{ kind: 'record', ids: [R.R1, R.R2, R.R5, R.R8] }] });
    const sent = JSON.stringify(t.aiBodiesSince(n));
    assert(sent.indexOf('役になりきって') >= 0, '見える記録（R1）が参考に入っていない');
    assert(sent.indexOf('ひみつのしるしQ7') < 0 && sent.indexOf('どろだんご') < 0 && sent.indexOf('職員研修') < 0, '見えない記録が AI に送られた');
    // 参考の候補：りす組の日誌は、うさぎ組の保育者には出ない（すべてのクラスの人には出る）
    as('admin');
    const r2 = g.api('records.get', { id: R.R2 });
    const refsOf = (who) => { as(who); return JSON.stringify(g.api('records.refs', { docType: 'diary', facilityId: f1, classId: risu, date: C().U.addDays(r2.date, 1) })); };
    assert(refsOf('staff').indexOf(R.R2) < 0, '候補に見えない記録が出た');
    assert(refsOf('staffAll').indexOf(R.R2) >= 0, 'すべてのクラスの人の候補に出ない');
    // ゴミ箱：見えない記録は出ない
    as('leader');
    g.api('records.delete', { id: R.R2 });
    assert(g.api('trash.list', {}).some(x => x.id === R.R2));
    as('staff');
    assert(!g.api('trash.list', {}).some(x => x.id === R.R2), 'ゴミ箱に見えない記録が出た');
    throwsCode(() => g.api('trash.restore', { entity: 'records', id: R.R2 }), 'NOT_FOUND');
    // ヒヤリハットの集計：本部（f1 だけ）は f1 だけ。IT担当の管理者は0件。保育者は使えない
    as('hqF1');
    const inc = g.api('dash.incidents', { from: '2000-01-01', to: '2099-12-31' });
    assert(inc.items.length > 0 && inc.items.every(x => x.facilityId === f1), JSON.stringify(inc.items.map(x => x.facilityId)));
    as('itAdmin');
    assert.strictEqual(g.api('dash.incidents', { from: '2000-01-01', to: '2099-12-31' }).total, 0);
    as('staff');
    throwsCode(() => g.api('dash.incidents', {}), 'FORBIDDEN');
    // 今日の日誌（ホームの件数）：自分の見えるクラスだけ
    as('staff');
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary() });
    as('leader');
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary() });
    as('staff');
    assert.deepStrictEqual(Object.keys(g.api('home.counts', {}).todayDiary), [usagi]);
    as('staffAll');
    assert.deepStrictEqual(sorted(Object.keys(g.api('home.counts', {}).todayDiary)), sorted([usagi, risu]));
    // 確認待ち：本部（指名なし）・保育者・IT担当の管理者は空
    ['hqF1', 'staff', 'itAdmin'].forEach(who => { as(who); assert.deepStrictEqual(g.api('records.review', {}).items, [], who); });
    t.fresh();
  });

  test('IT担当の管理者（担当範囲が空欄）：記録は見えず、作れず、利用記録の中身も見られない（設定・職員の管理はできる）', () => {
    t.fresh();
    as('itAdmin');
    const b = g.api('boot', {});
    assert.strictEqual(b.user.access.noScope, true);
    assert.deepStrictEqual(b.user.access.writeFacilities, []);
    assert.strictEqual(g.api('records.list', {}).total, 0);
    throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }), 'FORBIDDEN');
    throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: 'ALL', content: fullContent('minutes') }), 'FORBIDDEN');
    assert(g.api('settings.get', {}).values, '設定が開けない');
    assert(g.api('master.load', {}).users.length > 0, '職員の一覧が開けない');
    // 利用記録：検索しても0件、詳細は FORBIDDEN（中身を見ない）
    as('hq');
    const rows = g.api('audit.search', { kind: 'op', from: '2000-01-01', to: '2099-12-31' }).items;
    assert(rows.length > 0);
    as('itAdmin');
    assert.strictEqual(g.api('audit.search', { kind: 'op', from: '2000-01-01', to: '2099-12-31' }).total, 0);
    throwsCode(() => g.api('audit.detail', { kind: 'op', id: rows[0].id, part: rows[0].part }), 'FORBIDDEN');
    // 管理者の画面で「担当する園なし」にした値は「なし」と書く（v6 への更新をもう一度動かしても広がらない）
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.itAdmin).scope, 'なし');
    as('admin');
    assert.strictEqual(g.api('master.load', {}).users.find(u => u.email === USERS.itAdmin).scope, '', '画面には空欄で渡す');
  });

  test('本部（担当する園が空欄）：記録は見えず作れない。相談でも子どもの名前はAIに送らない（spec 6.4.6）', () => {
    t.fresh();
    as('admin');
    g.api('master.user', { item: { email: 'hq-empty@example-hoiku.jp', name: '本部 空', role: 'hq', facilityId: '', scope: '' } });
    as('hq-empty@example-hoiku.jp');
    assert.strictEqual(g.api('records.list', { limit: 999 }).total, 0);
    ALLR.forEach(k => assert.strictEqual(tryCode(() => g.api('records.get', { id: R[k] })), 'NOT_FOUND', k));
    throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }), 'FORBIDDEN');
    // 名前の置き換えの範囲（WS-C の Mask.scope：扱える園が空なら、利用中のすべての園）。
    // WS-C をまとめる前のこの流れの木には Mask.scope がないので、まとめたあとに確かめる（まとめたら必ず通ること。lead の確かめ）
    if (typeof C().Mask.scope !== 'function') { console.log('  （WS-C をまとめるまで、空欄の本部の相談の置き換えは確かめません）'); return; }
    const n = g.state.aiCalls.length;
    try { g.api('consult.send', { text: '山田はなちゃんのお母さんへの声かけを相談したい' }); } catch (e) { /* 送ったものだけを見る */ }
    const sent = JSON.stringify(g.state.aiCalls.slice(n));
    assert(sent.length > 2, 'AIに送っていない');
    assert(!/山田|はな/.test(sent), '担当する園が空欄の本部の相談で、子どもの名前がそのままAIに送られた');
  });

  test('前に担当したクラス：うさぎ組 → りす組に変えると、うさぎ組の記録は変えた日まで見え、そのあとの記録は見えない', () => {
    t.fresh();
    as('admin');
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: risu } });
    C().Db.reset();
    const past = plain(C().Db.get('users', USERS.staff).pastClasses);
    assert.deepStrictEqual(past.filter(x => x.until).map(x => [x.classId, x.until, x.facilityId]), [[usagi, C().U.today(), f1]], '前のクラスが残っていない');
    // いま担当しているクラスには、始めた日の印（見られる範囲には使わない）
    assert.deepStrictEqual(past.filter(x => !x.until).map(x => [x.classId, x.since]), [[risu, C().U.today()]]);
    // うさぎ組の記録（前の日付）は見える。りす組（R2）も見えるようになる
    assert.deepStrictEqual(sorted(getNames('staff').filter(k => ['R1', 'R2', 'R6'].indexOf(k) >= 0)), ['R1', 'R2', 'R6']);
    // 変えたあとの日付のうさぎ組の日誌（主任が作る）は見えない
    as('leader');
    const later = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: C().U.addDays(C().U.today(), 1) }) }).id;
    as('staff');
    throwsCode(() => g.api('records.get', { id: later }), 'NOT_FOUND');
    // 前のクラスの記録は見るだけ（自分で作ったものは直せる）。R1 は確認済みなので（WS-A：確認済みは固定）、
    // 作った人は「直す（確認をやり直す）」で直せる（reopenModes の creator は Access.canEdit を見る）
    assert.deepStrictEqual(g.api('records.get', { id: R.R1 }).reopenModes, ['creator'], '自分で作った記録は直せる');
    as('leader');
    const other = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-10-01' }) }).id;
    as('staff');
    assert.strictEqual(g.api('records.get', { id: other }).canEdit, false, '前のクラスの、ほかの人の記録を直せてしまう');
    // ほかの園へ異動すると、前の園の記録は見えない（前のクラスも、その園の中だけ）
    as('admin');
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f2, classIds: momo } });
    assert.deepStrictEqual(listNames('staff'), ['R5']);
    t.fresh();
  });

  test('進級：ひよこ組の進級先がうさぎ組なら、うさぎ組の担任は前の年度のひよこ組の記録を見られる（今の年度は見えない）', () => {
    t.fresh();
    as('staff');
    assert.strictEqual(tryCode(() => g.api('records.get', { id: R.R7 })), 'OK');
    as('leader2');
    const now = g.api('records.save', { docType: 'diary', facilityId: f1, classId: hiyoko, content: fullDiary({ date: C().U.today() }) }).id;
    as('staff');
    throwsCode(() => g.api('records.get', { id: now }), 'NOT_FOUND');
    // 進級先を決められるのは園長・管理者（主任は変えられない）。ほかの園のクラスは選べない。外すと見えなくなる
    as('leader');
    throwsCode(() => g.api('master.class', { item: { id: hiyoko, facilityId: f1, name: 'ひよこ組', promotesTo: '' } }), 'FORBIDDEN');
    as('director');
    throws(() => g.api('master.class', { item: { id: hiyoko, facilityId: f1, name: 'ひよこ組', promotesTo: momo } }), /同じ園のほかのクラス/);
    g.api('master.class', { item: { id: hiyoko, facilityId: f1, name: 'ひよこ組', promotesTo: '' } });
    as('staff');
    throwsCode(() => g.api('records.get', { id: R.R7 }), 'NOT_FOUND');
    t.fresh();
  });

  test('作る決まり：担当していないクラスの日誌は CLASS_NOT_MINE。担当クラスのない人は園全体の書類だけ。共有アカウントは保育者だけ', () => {
    t.fresh();
    as('staff');
    const e = throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary() }), 'CLASS_NOT_MINE');
    assert.strictEqual(e.message, C().ERROR_TEXT.CLASS_NOT_MINE);
    throwsCode(() => g.api('records.save', { docType: 'weekly', facilityId: f1, content: fullContent('weekly') }), 'CLASS_NOT_MINE');
    assert(g.api('records.save', { docType: 'incident', facilityId: f1, content: fullContent('incident') }).id, '園全体の書類が作れない');
    // 自分の記録のクラスを、担当していないクラスに変えることもできない
    const mine = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-10-02' }) });
    throwsCode(() => g.api('records.save', { id: mine.id, docType: 'diary', classId: risu, baseVersion: mine.version, content: mine.content }), 'CLASS_NOT_MINE');
    as('staffNurse');
    throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary() }), 'CLASS_NOT_MINE');
    assert(g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }).id, '看護師が会議の記録を作れない');
    as('staffAll');
    assert(g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: '2026-10-03' }) }).id);
    // 独自の書式で「担当クラスの書類」にしたものは、担当クラスだけ
    as('director');
    const tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: 'クラスの連絡ノート', view: 'class' } });
    assert.strictEqual(tpl.view, 'class');
    as('staffNurse');
    throwsCode(() => g.api('records.save', { docType: 'custom', facilityId: f1, templateId: tpl.id, content: fullContent('custom') }), 'CLASS_NOT_MINE');
    as('staff');
    const note = g.api('records.save', { docType: 'custom', facilityId: f1, templateId: tpl.id, classId: usagi, content: fullContent('custom') }).id;
    as('staffNurse');
    throwsCode(() => g.api('records.get', { id: note }), 'NOT_FOUND');
    // 共有アカウントは保育者だけ（主任・園長にはできない）
    as('admin');
    throwsCode(() => g.api('master.user', { item: { email: USERS.ipadUsagi, name: 'うさぎ組 iPad', role: 'leader', facilityId: f1, classIds: usagi } }), 'FORBIDDEN');
    throwsCode(() => g.api('master.user', { item: { email: 'ipad2@example-hoiku.jp', name: 'iPad', role: 'director', facilityId: f1, shared: true } }), 'FORBIDDEN');
    // シートを直接書きかえて共有アカウントを主任にしても、保育者として扱う（確認できない）
    C().Db.update('users', USERS.ipadUsagi, { role: '主任' });
    const ctx = ctxOf('ipadUsagi');
    assert.strictEqual(ctx.role, 'staff');
    assert.strictEqual(ctx.can.approve, false);
    t.fresh();
  });

  test('本部：hqEdit がオフなら園の記録は見るだけ（作る・直す・削除は FORBIDDEN と決まった文）。本部の書類は作れる', () => {
    t.fresh();
    const msg = '本部の方は、園の記録は見ることだけできます（設定で変えられます）';
    as('hqF1');
    assert.deepStrictEqual(g.api('boot', {}).user.access.writeFacilities, []);
    let e = throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }), 'FORBIDDEN');
    assert.strictEqual(e.message, msg);
    const r4 = g.api('records.get', { id: R.R4 });
    assert.strictEqual(r4.canEdit, false);
    assert.strictEqual(r4.canDelete, false);
    e = throwsCode(() => g.api('records.save', { id: R.R4, docType: 'minutes', baseVersion: r4.version, content: Object.assign({}, r4.content, { summary: '本部が直す' }) }), 'FORBIDDEN');
    assert.strictEqual(e.message, msg);
    throwsCode(() => g.api('records.delete', { id: R.R4 }), 'FORBIDDEN');
    // 担当が f1 だけの本部は、本部の書類（ALL）を作れない
    throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: 'ALL', content: fullContent('minutes') }), 'FORBIDDEN');
    // 担当がすべての本部は、本部の書類（会議・お知らせ・その他）を作れる。日誌は本部に作れない
    as('hq');
    assert.deepStrictEqual(g.api('boot', {}).user.access.corpTypes, ['minutes', 'notice', 'custom']);
    const all = g.api('records.save', { docType: 'notice', facilityId: 'ALL', content: fullContent('notice', { subject: '法人全体のお知らせ' }) });
    assert.strictEqual(all.facilityId, 'ALL');
    assert.strictEqual(all.canEdit, true);
    throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: 'ALL', content: fullDiary() }), 'FORBIDDEN');
    // 本部のお知らせは保育者も読める。本部の会議の記録（R8）は読めない。主任は読めるが直せない・消せない
    as('staff');
    assert.strictEqual(tryCode(() => g.api('records.get', { id: all.id })), 'OK');
    throwsCode(() => g.api('records.get', { id: R.R8 }), 'NOT_FOUND');
    as('leader');
    const r8 = g.api('records.get', { id: R.R8 });
    assert.strictEqual(r8.canEdit, false);
    assert.strictEqual(r8.canDelete, false);
    throwsCode(() => g.api('records.delete', { id: R.R8 }), 'FORBIDDEN');
    // hqEdit をオンにすると直せる
    setting({ hqEdit: 'TRUE' });
    as('hqF1');
    assert(g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }).id);
    // R4 は確認済みで固定（WS-A）なので、下書きの R2 で確かめる
    assert.strictEqual(g.api('records.get', { id: R.R2 }).canEdit, true);
    setting({ hqEdit: 'FALSE' });
    as('hqF1');
    assert.strictEqual(g.api('records.get', { id: R.R2 }).canEdit, false);
    // 本部で担当範囲が空欄の人：一覧は空、保存は断る
    as('admin');
    g.api('master.user', { item: { email: 'hq-empty@example-hoiku.jp', name: '本部 空', role: 'hq', facilityId: '', scope: '' } });
    g.as('hq-empty@example-hoiku.jp');
    assert.strictEqual(g.api('records.list', {}).total, 0);
    throwsCode(() => g.api('records.save', { docType: 'minutes', facilityId: f1, content: fullContent('minutes') }), 'FORBIDDEN');
    t.fresh();
  });

  test('利用記録の確認：主任・保育者には任せられない。園長は自分の園だけ（ほかの園の詳細は FORBIDDEN）', () => {
    t.fresh();
    as('admin');
    const e = throwsCode(() => g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu, auditor: true } }), 'FORBIDDEN');
    assert.strictEqual(e.message, '利用記録の確認は、園長・本部・管理者だけに任せられます。');
    g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, auditor: true, auditScope: '*' } });
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.director).auditScope, f1, '園長の確認できる園は自分の園だけ');
    // f1 と f2 の操作の記録
    as('staff'); g.api('export.record', { id: R.R1, format: 'pdf' });
    as('staff2'); g.api('export.record', { id: R.R5, format: 'pdf' });
    as('director');
    const rows = g.api('audit.search', { kind: 'op', from: '2000-01-01', to: '2099-12-31' }).items;
    assert(rows.length > 0 && rows.every(r => r.facilityId === f1), '園長に f1 以外の利用記録が見えた');
    as('hq');
    const f2row = g.api('audit.search', { kind: 'op', from: '2000-01-01', to: '2099-12-31', facilityId: f2 }).items[0];
    assert(f2row, 'f2 の利用記録がない');
    as('director');
    throwsCode(() => g.api('audit.detail', { kind: 'op', id: f2row.id, part: f2row.part }), 'FORBIDDEN');
    assert(g.api('audit.detail', { kind: 'op', id: rows[0].id, part: rows[0].part }).id);
    // 園長を主任に変えると、利用記録の確認は外れる（操作記録に残る）
    as('hq');
    g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'leader', facilityId: f1 } });
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.director).auditor, false);
    as('director');
    throwsCode(() => g.api('audit.search', {}), 'FORBIDDEN');
    t.fresh();
  });

  test('職員の画面：担当クラスはその園のクラスだけ。園長が自分を開いて保存しても役割は下がらない（自分の役割は変えられない）', () => {
    t.fresh();
    as('admin');
    throws(() => g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: momo } }), /その人が所属する園のクラス/);
    assert(g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: '*' } }));
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.staff).classIds, '*');
    // 園長が自分を開いて保存：役割は園長のまま
    as('director');
    g.api('master.user', { item: { email: USERS.director, name: '園長 花子（直した）', role: 'director', facilityId: f1 } });
    const roleOf = (who) => { C().Db.reset(); return C().Auth.roleKey(C().Db.get('users', USERS[who]).role); };
    assert.strictEqual(roleOf('director'), 'director');
    // 画面の古い不具合（保育者・主任しか選べず、先頭の保育者で保存）：サーバーで断り、役割は変わらない
    throwsCode(() => g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'staff', facilityId: f1 } }), 'FORBIDDEN');
    throwsCode(() => g.api('master.user', { item: { email: USERS.director2, name: '中村 和子', role: 'staff', facilityId: f1 } }), 'FORBIDDEN');
    assert.strictEqual(roleOf('director'), 'director');
    assert.strictEqual(roleOf('director2'), 'director');
    // 自分の利用を止めることはできない。管理者も自分の役割は変えられない
    throwsCode(() => g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, status: 'stopped' } }), 'FORBIDDEN');
    as('admin');
    throwsCode(() => g.api('master.user', { item: { email: USERS.admin, name: '管理 次郎', role: 'hq', facilityId: '' } }), 'FORBIDDEN');
    // 所属・クラスの園は、本部（ALL）にはできない
    as('hq');
    throws(() => g.api('master.user', { item: { email: 'x-all@example-hoiku.jp', name: 'だれか', role: 'staff', facilityId: 'ALL' } }), /所属する園を選び直して/);
    throws(() => g.api('master.class', { item: { facilityId: 'ALL', name: '本部組' } }), /本部にはクラスを作れません/);
    t.fresh();
  });

  test('この人に見える範囲（access.preview）：数は records.list と同じ。園長は自分の園の保育者・主任だけ。見たことは操作記録に残る', () => {
    t.fresh();
    const opCount = () => { C().Db.reset(); return C().Db.parts('opLog').reduce((n, p) => n + C().Db.all('opLog', C().Db.partName('opLog', p)).filter(r => r.action === '見える範囲を確かめる').length, 0); };
    ['staff', 'staffNurse', 'staffAll', 'leader', 'hqF1', 'itAdmin', 'staff2'].forEach(who => {
      as(who);
      const total = g.api('records.list', { limit: 999 }).total;
      as('admin');
      const before = opCount();
      const pv = g.api('access.preview', { email: USERS[who] });
      assert.strictEqual(pv.total.view, total, who + ' の見られる数が一覧とちがう');
      assert.strictEqual(opCount(), before + 1, '操作記録に残っていない');
    });
    as('admin');
    const pv = g.api('access.preview', { email: USERS.staff });
    assert(pv.rows.some(r => r.docType === 'diary' && r.classId === usagi && r.view > 0 && r.edit > 0));
    assert(!pv.rows.some(r => r.classId === risu && r.docType === 'diary'), 'りす組の日誌が見える数に入っている');
    assert(pv.hidden.length > 0 && pv.hidden.length <= 3, '見られない記録の例');
    assert(pv.hidden.every(h => h.title), JSON.stringify(pv.hidden));
    assert(g.api('access.preview', { email: USERS.leader }).total.approve > 0, '主任の確認できる数');
    throwsCode(() => g.api('access.preview', { email: 'nobody@example-hoiku.jp' }), 'NOT_FOUND');
    // 園長：自分の園の保育者は見られる。ほかの園の人・いない人は同じ断り方
    as('director');
    const dp = g.api('access.preview', { email: USERS.staff });
    assert(dp.total.view > 0);
    // 園長が見る例は、園長に見える記録の中から（f2 の記録は出ない）
    assert(dp.hidden.every(h => h.facilityName !== 'ひまわりこども園'), JSON.stringify(dp.hidden));
    const a = errOf(() => g.api('access.preview', { email: USERS.staff2 }));
    const b = errOf(() => g.api('access.preview', { email: 'nobody@example-hoiku.jp' }));
    assert.strictEqual(a.code, 'FORBIDDEN');
    assert.deepStrictEqual(a, b);
    as('staff');
    throwsCode(() => g.api('access.preview', { email: USERS.staff }), 'FORBIDDEN');
    as('hq');
    throwsCode(() => g.api('access.preview', { email: USERS.staff }), 'FORBIDDEN');
  });

  /* ===== 今日の引き継ぎ（V2） ===== */

  test('今日の引き継ぎ：月曜は前の保育日（金曜）の連絡・引き継ぎ。見えないクラスの項目には記録のIDを付けない。ほかの園には出ない', () => {
    t.fresh();
    const friday = '2026-12-04', monday = '2026-12-07';
    g.state.now = monday + 'T09:00:00+09:00';
    try {
      as('staff');
      g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: friday, contact: 'うさぎ：はなちゃんは午後お迎え早め' }) });
      as('leader');
      g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: friday, contact: 'りす：そうくん鼻水あり' }) });
      g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: '2026-12-03', contact: 'りす：木曜の連絡' }) });
      as('staff2');
      g.api('records.save', { docType: 'diary', facilityId: f2, classId: momo, content: fullDiary({ date: friday, contact: 'もも：f2 の引き継ぎ' }) });
      as('staff');
      const h = g.api('handover.list', {});
      assert.strictEqual(h.date, monday);
      assert.strictEqual(h.prevDay, friday);
      const texts = h.items.map(x => x.text);
      assert(texts.indexOf('うさぎ：はなちゃんは午後お迎え早め') >= 0 && texts.indexOf('りす：そうくん鼻水あり') >= 0, JSON.stringify(texts));
      assert(texts.indexOf('りす：木曜の連絡') < 0 && texts.indexOf('もも：f2 の引き継ぎ') < 0, JSON.stringify(texts));
      const u = h.items.find(x => x.classId === usagi), r = h.items.find(x => x.classId === risu);
      assert(u.recordId, 'うさぎ組の項目に記録のIDがない');
      assert.strictEqual(r.recordId, undefined, 'りす組（見えない）の項目に記録のIDがある');
      assert.strictEqual(r.className, 'りす組');
      // ホームの件数（記録の内容は読まずに数える）
      assert.strictEqual(g.api('home.counts', {}).handover, 2);
      // f2 の人には f1 の項目は出ない。f1 を指定すると FORBIDDEN
      as('staff2');
      assert.deepStrictEqual(g.api('handover.list', {}).items.map(x => x.text), ['もも：f2 の引き継ぎ']);
      throwsCode(() => g.api('handover.list', { facilityId: f1 }), 'FORBIDDEN');
      // 休園日：12/7（月）が休みなら、火曜の前の保育日は金曜
      setting({ closedDates: '2026-12-07 園内研修のため休園\n2026/12/29' });
      as('staff');
      assert.strictEqual(g.api('handover.list', { date: '2026-12-08' }).prevDay, friday);
      setting({ closedDates: '' });
      // 土曜も開いている園は、月曜の前の保育日が土曜
      C().Db.update('facilities', f1, { openDays: '月火水木金土' });
      as('staff');
      assert.strictEqual(g.api('handover.list', {}).prevDay, '2026-12-05');
      C().Db.update('facilities', f1, { openDays: '' });
      // 祝日はとばす（2027-01-11 成人の日の次の日の、前の保育日は 1/8 金）
      assert.strictEqual(g.api('handover.list', { date: '2027-01-12' }).prevDay, '2027-01-08');
    } finally { g.state.now = null; }
    t.fresh();
  });

  test('今日の引き継ぎ：同じ日の日誌の別保存だけにある連絡・引き継ぎも、「別保存」としてボードとホームの件数に出る（元と同じ文は1つ）', () => {
    t.fresh();
    const today = g.context.U.today();
    as('staff');
    const a = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: today, contact: '' }) });
    // クラスのiPadで、ほかの先生が同じ日の日誌を書いた → 別保存（sameDay）。発熱のことは別保存にだけある（見直し1・G4）
    as('ipadUsagi');
    const b = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, writerName: '保育 二郎',
      content: fullDiary({ date: today, contact: 'はなちゃん 14時に37.8℃。お迎え時に保護者へ必ず伝えてください。' }) });
    assert.strictEqual(b.conflictOf, a.id);
    ['staff', 'leader', 'staffAll'].forEach(who => {
      as(who);
      const items = g.api('handover.list', {}).items.filter(x => x.kind === 'diary');
      const it = items.find(x => /37\.8/.test(x.text));
      assert(it, who + '：別保存の引き継ぎがボードにない ' + JSON.stringify(items));
      assert.strictEqual(it.copy, true, who + '：別保存の印がない');
      assert.strictEqual(it.by, '保育 二郎');
      assert.strictEqual(g.api('home.counts', {}).handover, 1, who + '：ホームの件数');
    });
    // 元の記録にも同じ文を書いた：同じ文は1つだけ（元の記録の分）
    as('staff');
    const cur = g.api('records.get', { id: a.id });
    g.api('records.save', { id: a.id, docType: 'diary', facilityId: f1, classId: usagi, baseVersion: cur.version,
      content: Object.assign({}, cur.content, { contact: 'はなちゃん 14時に37.8℃。お迎え時に保護者へ必ず伝えてください。' }) });
    const items = g.api('handover.list', {}).items.filter(x => x.kind === 'diary');
    assert.strictEqual(items.length, 1, JSON.stringify(items));
    assert.strictEqual(items[0].copy, undefined);
    assert.strictEqual(g.api('home.counts', {}).handover, 1);
  });

  test('今日の引き継ぎ：月曜のボードは「前の保育日〜今日」。土曜保育の日誌・日曜に書いたメモも出て、ホームの件数にも入る（月〜金の園）', () => {
    t.fresh();
    try {
      // 土曜（月〜金の園でも土曜保育はある）：日誌と引き継ぎメモ
      g.state.now = '2026-12-05T10:00:00+09:00';
      as('staff');
      g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-12-05', contact: '土曜：Cちゃん転んだ' }) });
      as('staffAll');
      g.api('handover.add', { classId: usagi, text: '土曜保育メモ：Bちゃん咳' });
      // 日曜に園長が書いたメモ
      g.state.now = '2026-12-06T18:00:00+09:00';
      as('director');
      g.api('handover.add', { classId: usagi, text: '日曜メモ：月曜はAちゃんお休み' });
      // 木曜の分は、月曜のボードには出ない（前の保育日は金曜）
      g.state.now = '2026-12-03T17:00:00+09:00';
      as('staff');
      g.api('handover.add', { text: '木曜のメモ' });
      g.state.now = '2026-12-07T08:00:00+09:00';
      as('staff');
      const h = g.api('handover.list', {});
      assert.strictEqual(h.prevDay, '2026-12-04', '見出しの前の保育日は金曜のまま');
      const texts = h.items.map(x => x.date + ' ' + x.text);
      assert(texts.indexOf('2026-12-05 土曜：Cちゃん転んだ') >= 0, '土曜保育の日誌が出ない: ' + JSON.stringify(texts));
      assert(texts.indexOf('2026-12-05 土曜保育メモ：Bちゃん咳') >= 0, '土曜のメモが出ない: ' + JSON.stringify(texts));
      assert(texts.indexOf('2026-12-06 日曜メモ：月曜はAちゃんお休み') >= 0, '日曜のメモが出ない: ' + JSON.stringify(texts));
      assert(!texts.some(x => /木曜のメモ/.test(x)), '前の保育日より前のメモが出た');
      // 新しい日が上
      assert.deepStrictEqual(h.items.map(x => x.date), h.items.map(x => x.date).slice().sort().reverse());
      assert.strictEqual(g.api('home.counts', {}).handover, h.items.length, 'ホームの件数とボードの数がちがう');
      assert(h.items.length >= 3, 'ホームの件数に土曜・日曜の分が入らない');
      // ほかのクラスの先生にも（今のボードの分は、クラスに関係なく文を見せる）
      as('leader');
      assert(g.api('handover.list', {}).items.some(x => x.text === '日曜メモ：月曜はAちゃんお休み'));
      // 日付を指定したときも同じ範囲（12/7 を指定すると、12/4〜12/7）
      as('staff');
      assert(g.api('handover.list', { date: '2026-12-07' }).items.some(x => x.text === '日曜メモ：月曜はAちゃんお休み'));
      // 年末年始：12/29〜1/3 が休園日なら、1/4 のボードは 12/28 から（休みのあいだに書いたメモも出る）
      setting({ closedDates: '2026-12-29 年末\n2026-12-30\n2026-12-31\n2027-01-02\n2027-01-03' });
      g.state.now = '2026-12-31T11:00:00+09:00';
      as('director');
      g.api('handover.add', { text: '大みそか：水道の点検あり' });
      g.state.now = '2027-01-04T08:00:00+09:00';
      as('staff');
      const ny = g.api('handover.list', {});
      assert.strictEqual(ny.prevDay, '2026-12-28');
      assert(ny.items.some(x => x.text === '大みそか：水道の点検あり'), '年末に書いたメモが年明けのボードに出ない');
      assert.strictEqual(g.api('home.counts', {}).handover, ny.items.length);
    } finally { g.state.now = null; }
    t.fresh();
  });

  test('引き継ぎメモ：その園のボードにだけ出る。消せるのは書いた人だけ。ほかの園のメモ・ないメモは同じ「見つからない」', () => {
    t.fresh();
    as('staff');
    const m = g.api('handover.add', { classId: risu, text: '延長保育：りす組のゆいちゃん、お迎えは祖母' });
    assert.strictEqual(m.kind, 'memo');
    assert(m.memoId);
    as('leader');
    const it = g.api('handover.list', {}).items.find(x => x.memoId === m.memoId);
    assert(it && it.text.indexOf('祖母') >= 0 && it.mine === false && it.className === 'りす組', JSON.stringify(it));
    assert(g.api('home.counts', {}).handover >= 1);
    throwsCode(() => g.api('handover.delete', { memoId: m.memoId }), 'FORBIDDEN');
    as('staff2');
    assert(!g.api('handover.list', {}).items.some(x => x.memoId === m.memoId), 'ほかの園のボードに出た');
    const a = errOf(() => g.api('handover.delete', { memoId: m.memoId }));
    const b = errOf(() => g.api('handover.delete', { memoId: 'H-261201-00000000' }));
    assert.strictEqual(a.code, 'NOT_FOUND');
    assert.deepStrictEqual(a, b);
    throws(() => g.api('handover.add', { classId: risu, text: 'x' }), /この園のクラス/);
    as('hqF1');
    throwsCode(() => g.api('handover.add', { facilityId: f1, text: '本部から' }), 'FORBIDDEN');
    as('staff');
    throws(() => g.api('handover.add', { text: '  ' }), /引き継ぐこと/);
    assert.strictEqual(g.api('handover.delete', { memoId: m.memoId }), true);
    assert(!g.api('handover.list', {}).items.some(x => x.memoId === m.memoId));
    t.fresh();
  });

  test('引き継ぎメモの片づけ（毎晩の自動処理から）：memoKeepDays より古いメモは消える（古い月はシートごと、境目の月は文を消す）', () => {
    t.fresh();
    try {
      as('staff');
      g.state.now = '2026-09-10T09:00:00+09:00';
      g.api('handover.add', { text: '9月のメモ' });
      g.state.now = '2026-10-25T09:00:00+09:00';
      const mid = g.api('handover.add', { text: '10月の古いメモ' });
      g.state.now = '2026-11-20T09:00:00+09:00';
      const late = g.api('handover.add', { text: '11月のメモ' });
      g.state.now = '2026-12-01T09:00:00+09:00';
      C().Db.reset(); C().Settings.reset();
      const r = C().RecordRead.sweepMemos('2026-12-01');   // 60日より前（2026-10-02 より前）を消す
      assert.strictEqual(r.sheets, 1, '9月のシートが消えていない');
      C().Db.reset();
      const parts = plain(C().Db.parts('memos'));
      assert(parts.indexOf('2026-09') < 0 && parts.indexOf('2026-10') >= 0 && parts.indexOf('2026-11') >= 0, JSON.stringify(parts));
      assert.strictEqual(C().Db.get('memos', mid.memoId, C().Db.partName('memos', '2026-10')).deleted, false, '残す日数の中のメモまで消えた');
      // 残す日数を短くすると、境目の月の古い行は文を消して「削除」にする
      setting({ memoKeepDays: '36' });
      C().Db.reset(); C().Settings.reset();
      assert.strictEqual(C().RecordRead.sweepMemos('2026-12-01').deleted, 1);
      C().Db.reset();
      const oct = C().Db.get('memos', mid.memoId, C().Db.partName('memos', '2026-10'));
      assert(oct.deleted === true && oct.text === '', JSON.stringify(oct));
      assert.strictEqual(C().Db.get('memos', late.memoId, C().Db.partName('memos', '2026-11')).text, '11月のメモ');
    } finally { g.state.now = null; }
    t.fresh();
  });

  test('祝日（U.jpHolidays）：2027年は内閣府の一覧と同じ（振替休日・国民の休日も）', () => {
    const U2 = C().U;
    assert.deepStrictEqual(plain(U2.jpHolidays(2027)).map(h => h.date + ' ' + h.name), [
      '2027-01-01 元日', '2027-01-11 成人の日', '2027-02-11 建国記念の日', '2027-02-23 天皇誕生日', '2027-03-21 春分の日',
      '2027-03-22 振替休日', '2027-04-29 昭和の日', '2027-05-03 憲法記念日', '2027-05-04 みどりの日', '2027-05-05 こどもの日',
      '2027-07-19 海の日', '2027-08-11 山の日', '2027-09-20 敬老の日', '2027-09-23 秋分の日', '2027-10-11 スポーツの日',
      '2027-11-03 文化の日', '2027-11-23 勤労感謝の日'
    ]);
    const y26 = U2.jpHolidays(2026).map(h => h.date + ' ' + h.name);
    ['2026-05-06 振替休日', '2026-09-22 国民の休日', '2026-03-20 春分の日', '2026-09-23 秋分の日'].forEach(x => assert(y26.indexOf(x) >= 0, x));
  });

  /* ===== v6 への更新（Access.migrate）・管理者へのお知らせ ===== */

  test('v6 への更新（職員）：担当範囲が空欄の管理者は *、主任・保育者の利用記録の確認は外す（操作記録・お知らせ）。2回目は何も変わらない', () => {
    const V5 = JSON.parse(JSON.stringify(require('../fixtures/v5-snapshot.json').sheets));
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    const quiet = console.log;
    console.log = () => {};
    try { h.call('setup'); } finally { console.log = quiet; }
    t.loadSheets(h, V5);
    ['INTEGRITY_KEY', 'OWNER_EMAIL', 'MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.context.Setup.dropTriggers();
    const X = h.context;
    // 更新の前：空欄の管理者は今までどおりすべて見える
    assert.strictEqual(h.api('records.list', { limit: 999 }).total, 10);
    const run = () => { let r; let n = 0; do { r = X.Setup.migrateV6(); n++; } while ((r.state === 'running' || r.state === 'waiting') && n < 50); return r; };
    assert.strictEqual(run().state, 'done');
    X.Db.reset();
    const by = (e) => X.Db.get('users', e);
    assert.strictEqual(by(USERS.admin).scope, '*');
    assert.strictEqual(by(USERS.leader).auditor, false);
    assert.strictEqual(by(USERS.leader).auditScope, '');
    assert.strictEqual(by(USERS.hq).auditor, true, '本部の利用記録の確認は残す');
    const banners = X.Setup.banners();
    assert(banners.staffView, '見える範囲のお知らせの印がない');
    assert.deepStrictEqual(plain(banners.auditorCleared.names), ['主任 美香（主任）']);
    const ops = X.Db.parts('opLog').reduce((a, p) => a.concat(X.Db.all('opLog', X.Db.partName('opLog', p))), []);
    assert.strictEqual(ops.filter(o => /利用記録の確認を外す/.test(o.action)).length, 1);
    // 管理者のホームのお知らせ（boot.banners）。「わかった」（prefs.banners）を押すと出ない
    h.as(USERS.admin);
    // 毎晩の自動処理のお知らせ（jobsStale。消せない）は dev/tests/shares.test.js で確かめる。
    // 更新の準備（v6prep）は消せないお知らせで、v6への更新と今までの共有を調べるのが終わるまで出る
    const all1 = h.api('boot', {}).banners;
    const prep = all1.find(x => x.key === 'v6prep');
    assert(prep && prep.sticky && /今までの共有を調べる/.test(prep.text) && !/v6への更新（/.test(prep.text), '更新の準備のお知らせ: ' + JSON.stringify(prep));
    const once = (list) => list.filter(x => !x.sticky);
    const b1 = once(all1);
    assert.deepStrictEqual(b1.map(x => x.key).sort(), ['auditorCleared', 'staffView']);
    assert(b1.find(x => x.key === 'staffView').text.indexOf('担当クラスの書類と園全体の書類') >= 0);
    h.api('prefs.save', { prefs: { banners: { staffView: b1.find(x => x.key === 'staffView').at, v6prep: '9999' } } });
    assert.deepStrictEqual(once(h.api('boot', {}).banners).map(x => x.key), ['auditorCleared']);
    assert(h.api('boot', {}).banners.some(x => x.key === 'v6prep'), '更新の準備のお知らせは「わかった」でも消えない');
    // 今までの共有を調べ終わると、更新の準備のお知らせは出ない
    h.state.props.SHARE_SCAN = JSON.stringify({ dryAt: '2026-12-01 10:00:00', confirmedAt: '2026-12-01 10:05:00', toRevoke: 0, toKeep: 0 });
    assert(!h.api('boot', {}).banners.some(x => x.key === 'v6prep'), '終わったのに更新の準備のお知らせが出る');
    // 確認したあとにアプリの外で変わった書類（WS-A が付ける印）があるあいだは、消せないお知らせ
    X.Setup.banner('integrity', { at: '2026-12-01 09:00:00', count: 2 });
    const ig = h.api('boot', {}).banners.find(x => x.key === 'integrity');
    assert(ig && ig.sticky && /アプリの外で内容が変わった書類があります（2件）/.test(ig.text), JSON.stringify(ig));
    assert.deepStrictEqual(plain(h.api('settings.get', {}).integrity), { at: '2026-12-01 09:00:00', count: 2 });
    X.Setup.banner('integrity', { at: '2026-12-01 09:00:00', count: 0 });
    assert(!h.api('boot', {}).banners.some(x => x.key === 'integrity'));
    h.as(USERS.staff);
    assert.deepStrictEqual(h.api('boot', {}).banners, []);
    // IT担当の管理者（画面で「担当する園なし」）を作ってから、もう一度更新しても広がらない
    h.as(USERS.admin);
    h.api('master.user', { item: { email: USERS.itAdmin, name: '情報 太一', role: 'admin', facilityId: '', scope: '' } });
    delete h.state.props.MIGRATED_V6;
    X.Db.reset();
    const snap = () => JSON.stringify(X.Db.all('users').map(u => [u.email, u.scope, u.auditor, u.auditScope]));
    const before = snap();
    run();
    X.Db.reset();
    assert.strictEqual(by(USERS.itAdmin).scope, 'なし');
    assert.strictEqual(snap(), before, '2回目で職員の行が変わった');
    h.as(USERS.itAdmin);
    assert.strictEqual(h.api('records.list', {}).total, 0);
  });

  /* ===== 6.4.6 すり抜けの確かめ ===== */

  test('すり抜けの確かめ（道具）：f2 の人がすべての操作で R2 を指しても、R2 の中身も ID も出てこない', () => {
    t.fresh();
    const before = g.snapshot();
    const R2 = R.R2;
    const res = sweepHandlers(USERS.staff2, { '*': { id: R2, ids: [R2], recordId: R2, entity: 'records', entityId: R2, refs: [R2], facilityId: t.f1, kind: 'pdf', format: 'pdf' } }, ['ひみつのしるしQ7', R2]);
    assert.strictEqual(res.length, Object.keys(g.context.Handlers_()).length);
    const leaks = res.filter(r => r.leaks.length).map(r => r.action + ':' + r.leaks.join('/'));
    assert.deepStrictEqual(leaks, []);
    // 操作ごとに写して戻すので、全体も元のまま
    assert.strictEqual(JSON.stringify(g.snapshot().state.mails), JSON.stringify(before.state.mails));
  });

  test('すり抜けの確かめ：8人 × すべての操作で、見えない記録を指しても中身もIDも出てこない（引き継ぎの文は同じ園の人だけ・IDなし）', () => {
    t.fresh();
    // R5（f2）と R8（本部の会議）にも印を入れる
    mark(R.R5, 'children', 'ひみつのしるしF2');
    mark(R.R8, 'summary', 'ひみつのしるしHQ');
    const MARK = { R2: 'ひみつのしるしQ7', R5: 'ひみつのしるしF2', R8: 'ひみつのしるしHQ' };
    as('admin');
    const info = {};
    ['R2', 'R5', 'R8'].forEach(k => {
      info[k] = { rec: g.api('records.get', { id: R[k] }), hist: g.api('history.list', { entity: 'records', id: R[k] })[0] };
    });
    const payloadsFor = (k) => {
      const { rec, hist } = info[k];
      const id = R[k];
      return {
        '*': {
          id, ids: [id], recordId: id, entity: 'records', entityId: id, refs: [{ kind: 'record', ids: [id] }], facilityId: rec.facilityId,
          classId: rec.classId, docType: rec.docType, date: rec.date, kind: 'pdf', format: 'pdf', historyId: hist.id, part: hist.part,
          keys: ['c.children', 'title'], q: MARK[k], input: 'きょうのようす', text: 'きょうのようす', action: 'submit', from: '2000-01-01', to: '2099-12-31'
        },
        'audit.detail': { kind: 'history', id: hist.id, part: hist.part },
        'audit.search': { kind: 'history', q: MARK[k], from: '2000-01-01', to: '2099-12-31' },
        'audit.export': { kind: 'history', q: MARK[k], from: '2000-01-01', to: '2099-12-31' },
        'export.list': { format: 'csv', q: MARK[k], from: '2000-01-01' },
        'export.bulk': [{ ids: [id], format: 'pdf' }, { preset: 'monthDiary', date: rec.date, format: 'pdf' }],
        'handover.list': [{ date: rec.date, facilityId: rec.facilityId }, { date: C().U.addDays(rec.date, 1) }, {}]
      };
    };
    const plan = {
      staff: ['R2', 'R8'], staffAll: ['R5', 'R8'], staffNurse: ['R2', 'R8'], leader: ['R5'], director: ['R5'],
      hqF1: ['R5', 'R8'], itAdmin: ['R2', 'R5', 'R8'], staff2: ['R2', 'R8']
    };
    const problems = [];
    let runs = 0;
    Object.keys(plan).forEach(who => {
      const myFac = ctxOf(who).facilityId;
      plan[who].forEach(k => {
        const res = sweepHandlers(USERS[who], payloadsFor(k), [MARK[k], R[k]]);
        runs += res.length;
        res.filter(r => r.leaks.length).forEach(r => {
          // 今日の引き継ぎの文は、同じ園の人には、今のボード（前の保育日〜今日）の分だけクラスに関係なく見せる（spec 1.2・V2）。記録のIDは出さない
          const today = C().U.today(), from = C().RecordRead.prevOpenDay(info[k].rec.facilityId, today);
          const onBoard = info[k].rec.date >= from && info[k].rec.date <= today;
          if (r.action === 'handover.list' && r.leaks.join() === 'response' && myFac === info[k].rec.facilityId && onBoard) {
            const snap = t.snapshotState();
            as(who);
            const out = JSON.stringify(g.api('handover.list', r.payload));
            t.restoreState(snap);
            if (out.indexOf(R[k]) < 0) return;
          }
          problems.push(who + ' × ' + k + ' × ' + r.action + '：' + r.leaks.join('/'));
        });
      });
    });
    assert.deepStrictEqual(problems, []);
    assert(runs > 8 * Object.keys(g.context.Handlers_()).length, '操作の数が少ない: ' + runs);
    t.fresh();
  });

  test('見えない ID と、ない ID は同じ答え（コードと文）：記録・書き出し・変更の記録・ゴミ箱・職員の削除・相談・資料・引き継ぎメモ・書式・印刷', () => {
    t.fresh();
    const FAKE = 'R-261201-00000000';
    as('admin');
    const r2hist = g.api('history.list', { entity: 'records', id: R.R2 })[0];
    const f2class = g.api('master.load', {}).classes.find(c => c.facilityId === f2);
    const f2mat = g.api('materials.save', { item: { facilityId: f2, title: 'f2 の資料', text: '本文', summary: 'x' } });
    // ひまわり（f2）の独自の書式：表の行に子どもの名前、選ぶ項目に職員の名前、用紙の写真（見直し2・G2）
    const f2tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f2, name: 'f2 の個別の記録', fields: [
      { key: 'tbl', label: '子どもごとの様子', type: 'table', rows: ['ひまわりの子ども'], columns: [{ key: 'c1', label: '様子' }] }] } });
    const IMG = 'data:image/jpeg;base64,' + Buffer.from('f2-form').toString('base64');
    g.api('templates.bg.save', { id: f2tpl.id, dataUrl: IMG });
    const FAKE_T = 'T-261201-00000000';
    as('staff2');
    const thread = g.api('consult.send', { text: 'ひみつの相談' }).threadId;
    // [だれが, 操作, 見えないもののpayload, ないもののpayload]
    const cases = [];
    const rec = (action, extra) => cases.push(['staff', action, Object.assign({ id: R.R2 }, extra || {}), Object.assign({ id: FAKE }, extra || {})]);
    rec('records.get');
    rec('records.save', { docType: 'diary', content: fullDiary(), baseVersion: 1 });
    rec('records.status', { action: 'submit' });
    rec('records.status', { action: 'approve' });
    rec('records.delete');
    rec('records.applyCopy');
    rec('records.reopen', { reason: 'まちがいがあった', mode: 'self' });
    rec('records.check', { checkId: 'c1', action: 'done' });
    rec('records.alert');
    rec('records.version', { version: 1 });
    rec('records.doc');
    rec('records.pdf');
    rec('export.record', { format: 'pdf' });
    rec('export.record', { format: 'gdoc' });
    rec('export.open', { kind: 'pdf' });
    rec('export.open', { kind: 'doc' });
    cases.push(['staff', 'export.bulk', { ids: [R.R2], format: 'pdf' }, { ids: [FAKE], format: 'pdf' }]);
    cases.push(['staff', 'history.list', { entity: 'records', id: R.R2 }, { entity: 'records', id: FAKE }]);
    cases.push(['staff', 'history.restore', { historyId: r2hist.id, part: r2hist.part, keys: ['c.children'] }, { historyId: 'H-261201-00000000', part: r2hist.part, keys: ['c.children'] }]);
    cases.push(['staff', 'trash.restore', { entity: 'records', id: R.R2 }, { entity: 'records', id: FAKE }]);
    cases.push(['staff2', 'records.get', { id: R.R1 }, { id: FAKE }]);
    cases.push(['director', 'master.delete', { kind: 'classes', id: f2class.id }, { kind: 'classes', id: 'K-261201-00000000' }]);
    cases.push(['director', 'master.delete', { kind: 'users', id: USERS.staff2 }, { kind: 'users', id: 'nobody@example-hoiku.jp' }]);
    cases.push(['director', 'history.list', { entity: 'classes', id: f2class.id }, { entity: 'classes', id: 'K-261201-00000000' }]);
    cases.push(['director', 'history.list', { entity: 'users', id: USERS.staff2 }, { entity: 'users', id: 'nobody@example-hoiku.jp' }]);
    cases.push(['director', 'trash.restore', { entity: 'classes', id: f2class.id }, { entity: 'classes', id: 'K-261201-00000000' }]);
    cases.push(['staff', 'consult.get', { id: thread }, { id: 'C-261201-00000000' }]);
    cases.push(['staff', 'consult.rename', { id: thread, title: 'x' }, { id: 'C-261201-00000000', title: 'x' }]);
    cases.push(['staff', 'consult.delete', { id: thread }, { id: 'C-261201-00000000' }]);
    cases.push(['staff', 'history.list', { entity: 'threads', id: thread }, { entity: 'threads', id: 'C-261201-00000000' }]);
    cases.push(['staff', 'trash.restore', { entity: 'threads', id: thread }, { entity: 'threads', id: 'C-261201-00000000' }]);
    cases.push(['staff', 'materials.get', { id: f2mat.id }, { id: 'M-261201-00000000' }]);
    cases.push(['staff', 'materials.delete', { id: f2mat.id }, { id: 'M-261201-00000000' }]);
    // 資料の保存：ほかの園の資料の ID も、ない ID も「資料が見つかりません」（ない ID で新しい資料を作らない。見直し1・G2）
    cases.push(['staff', 'materials.save', { item: { id: f2mat.id, facilityId: f1, title: 'x', text: 'y' } }, { item: { id: 'M-261201-00000000', facilityId: f1, title: 'x', text: 'y' } }]);
    // 書式：ほかの園の書式の ID も、ない ID も「書式が見つかりません」（複製・写真・削除・いつも使う・印刷枠・保存。見直し2・G2）
    const tpl = (who, action, extra) => cases.push([who, action, Object.assign({ id: f2tpl.id }, extra || {}), Object.assign({ id: FAKE_T }, extra || {})]);
    ['director', 'staff'].forEach((who) => {
      tpl(who, 'templates.get');
      tpl(who, 'templates.duplicate', { facilityId: f1 });
      tpl(who, 'templates.bg');
      tpl(who, 'templates.bg.save', { dataUrl: IMG });
      tpl(who, 'templates.delete');
      tpl(who, 'templates.default');
      tpl(who, 'templates.boxes', { boxes: {} });
    });
    cases.push(['director', 'templates.save', { template: { id: f2tpl.id, docType: 'custom', facilityId: f1, name: 'x' } }, { template: { id: FAKE_T, docType: 'custom', facilityId: f1, name: 'x' } }]);
    const problems = [];
    cases.forEach(([who, action, hidden, fake]) => {
      const snap = t.snapshotState();
      as(who);
      const a = errOf(() => g.api(action, hidden));
      t.restoreState(snap);
      const snap2 = t.snapshotState();
      as(who);
      const b = errOf(() => g.api(action, fake));
      t.restoreState(snap2);
      if (a.code === 'OK') problems.push(who + ' ' + action + '：見えないものが通った');
      else if (a.code !== b.code || a.message !== b.message) problems.push(who + ' ' + action + '：' + JSON.stringify(a) + ' / ' + JSON.stringify(b));
    });
    // 印刷の画面も同じ
    as('staff');
    const pa = g.call('doGet', { parameter: { page: 'print', id: R.R2 } }).getContent();
    const pb = g.call('doGet', { parameter: { page: 'print', id: FAKE } }).getContent();
    if (pa !== pb) problems.push('印刷の画面の答えがちがう');
    as('director');
    const ta = g.call('doGet', { parameter: { page: 'print', template: f2tpl.id } }).getContent();
    const tb = g.call('doGet', { parameter: { page: 'print', template: FAKE_T } }).getContent();
    if (ta !== tb) problems.push('書式の試し印刷の画面の答えがちがう');
    assert.deepStrictEqual(problems, []);
    t.fresh();
  });

  test('書式の複製：元にできるのは見られる書式だけ（ほかの園の書式の表の行・選ぶ項目・用紙の写真を自分の園へ写せない）', () => {
    t.fresh();
    as('admin');
    const f2tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f2, name: 'f2 の個別の記録', fields: [
      { key: 'tbl', label: '子どもごとの様子', type: 'table', rows: ['佐々木 みらい'], columns: [{ key: 'c1', label: '様子' }] },
      { key: 'who', label: '担当', type: 'select', options: ['ひまわり 太郎'] }] } });
    g.api('templates.bg.save', { id: f2tpl.id, dataUrl: 'data:image/jpeg;base64,' + Buffer.from('f2-form').toString('base64') });
    const corp = g.api('templates.save', { template: { docType: 'custom', facilityId: 'ALL', name: '法人共通の記録', fields: [{ key: 'a', label: 'a', type: 'text' }] } });
    const count = () => { C().Db.reset(); return C().Db.all('templates').filter(x => !x.deleted).length; };
    const before = count();
    as('director');
    const e = throwsCode(() => g.api('templates.duplicate', { id: f2tpl.id, facilityId: f1 }), 'NOT_FOUND');
    assert.strictEqual(e.message, '書式が見つかりません。');
    // ない ID・消した書式も同じ答え（前は中のエラー「Cannot read properties of null」）
    assert.strictEqual(throwsCode(() => g.api('templates.duplicate', { id: 'T-261201-00000000', facilityId: f1 }), 'NOT_FOUND').message, '書式が見つかりません。');
    assert.strictEqual(throwsCode(() => g.api('templates.duplicate', { facilityId: f1 }), 'NOT_FOUND').message, '書式が見つかりません。');
    assert.strictEqual(count(), before, '写しを作らない');
    // 標準・法人共通の書式は今までどおり複製できる
    const a = g.api('templates.duplicate', { id: 'builtin-diary', facilityId: f1 });
    const b = g.api('templates.duplicate', { id: corp.id, facilityId: f1 });
    assert.strictEqual(a.facilityId, f1);
    assert.strictEqual(b.facilityId, f1);
    // 自分の園の書式の写し：消したあとは複製できない
    as('director');
    g.api('templates.delete', { id: b.id });
    throwsCode(() => g.api('templates.duplicate', { id: b.id, facilityId: f1 }), 'NOT_FOUND');
    // 両方の園を担当する人（管理者）は、ひまわりの書式をさくらへ複製できる
    as('admin');
    const c = g.api('templates.duplicate', { id: f2tpl.id, facilityId: f1 });
    assert.strictEqual(c.facilityId, f1);
    assert.deepStrictEqual(c.fields.find(f => f.key === 'tbl').rows, ['佐々木 みらい']);
    t.fresh();
  });

  test('ほかの園の記録をIDで開こうとすると NOT_FOUND。操作記録に残すのは同じ人で10分に1回だけ', () => {
    t.fresh();
    const count = () => { C().Db.reset(); return C().Db.parts('opLog').reduce((n, p) => n + C().Db.all('opLog', C().Db.partName('opLog', p)).filter(r => r.action === '見られない記録を開こうとした' && r.email === USERS.staff2).length, 0); };
    const before = count();
    as('staff2');
    [R.R1, R.R2, R.R3, R.R4].forEach(id => throwsCode(() => g.api('records.get', { id }), 'NOT_FOUND'));
    throwsCode(() => g.api('export.record', { id: R.R1, format: 'pdf' }), 'NOT_FOUND');
    assert.strictEqual(count(), before + 1);
    // ない ID は記録しない（答えは同じ）
    C().CacheService.getScriptCache().remove('hidden-open:' + USERS.staff2);
    throwsCode(() => g.api('records.get', { id: 'R-261201-00000000' }), 'NOT_FOUND');
    assert.strictEqual(count(), before + 1);
    t.fresh();
  });

  test('止めた職員：すべての操作が STOPPED', () => {
    t.fresh();
    C().Db.update('users', USERS.staff, { status: '停止' });
    C().Db.reset();
    const res = sweepHandlers(USERS.staff, { '*': { id: R.R1 } }, ['役になりきって', R.R1]);
    assert.deepStrictEqual(res.filter(r => r.code !== 'STOPPED').map(r => r.action + ':' + r.code), []);
    t.fresh();
  });

  /* ---------- 職員の画面（WS-B 3回目：画面が送る値） ---------- */

  test('職員の画面：状態を送らずに保存しても、止めた職員は止めたまま・申請中は申請中（停止・再開は master.transition だけ）', () => {
    t.fresh();
    as('admin');
    g.api('master.transition', { email: USERS.staff2, kind: 'stop' });
    const r = g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら（直した）', role: 'staff', facilityId: f2, classIds: momo } });
    assert.strictEqual(r.email, USERS.staff2);
    assert(Array.isArray(r.coverageWarnings), '確認する人がいない書類の一覧（coverageWarnings）がない');
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', USERS.staff2).status), 'stopped', '止めた職員が利用中に戻った');
    // 園長が止めた職員を開いて保存しても断られない（状態を変えないので）
    as('director');
    g.api('master.transition', { email: USERS.staffNurse, kind: 'stop' });
    g.api('master.user', { item: { email: USERS.staffNurse, name: '石井 みゆき', role: 'staff', facilityId: f1, classIds: '' } });
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', USERS.staffNurse).status), 'stopped');
    // 申請中の人は、状態を送らなければ申請中のまま。承認（status: active）で利用中に
    g.as('apply@example-hoiku.jp');
    g.api('register.request', { name: '申請 する', role: 'staff', facilityId: f1 });
    as('director');
    g.api('master.user', { item: { email: 'apply@example-hoiku.jp', name: '申請 する', role: 'staff', facilityId: f1 } });
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', 'apply@example-hoiku.jp').status), 'pending');
    g.api('master.user', { item: { email: 'apply@example-hoiku.jp', name: '申請 する', role: 'staff', facilityId: f1, status: 'active' } });
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', 'apply@example-hoiku.jp').status), 'active');
    t.fresh();
  });

  test('不在のあいだ確認を任せる（users.away）：任せられる人だけ・期間は必ず・重ならない・本人も設定できる・操作記録に残る', () => {
    t.fresh();
    const today = C().U.today();
    const plus = (n) => C().U.addDays(today, n);
    const awayOf = (who) => { C().Db.reset(); return plain(C().U.parseJson(C().Db.get('users', USERS[who]).away, [])); };
    // 園長（f1）が、自分の不在を主任に任せる（自分の行は職員の画面でも、awayOnly でも）
    as('director');
    const r = g.api('master.user', { awayOnly: true, item: { email: USERS.director, away: [{ to: USERS.leader, from: today, until: plus(2), reason: '研修' }] } });
    assert.strictEqual(r.away.length, 1);
    const a1 = awayOf('director')[0];
    assert.strictEqual(a1.to, USERS.leader);
    assert.strictEqual(a1.by, USERS.director);
    assert(a1.at, '書いた日時がない');
    // もう一度同じ内容で保存しても、書いた日時・書いた人は変わらない
    as('admin');
    g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, away: awayOf('director') } });
    assert.strictEqual(awayOf('director')[0].by, USERS.director);
    // 任せられない人：ほかの園の主任・保育者・共有アカウント・自分・止めた人。期間がない・逆・過ぎている・重なる
    as('director');
    const bad = (away, re) => throws(() => g.api('master.user', { awayOnly: true, item: { email: USERS.director, away } }), re);
    bad([{ to: USERS.staff, from: today, until: plus(1) }], /任せられません/);
    bad([{ to: USERS.staff2, from: today, until: plus(1) }], /任せられません/);
    bad([{ to: USERS.ipadUsagi, from: today, until: plus(1) }], /任せられません/);
    bad([{ to: USERS.director, from: today, until: plus(1) }], /自分自身/);
    bad([{ to: USERS.leader, from: '', until: plus(1) }], /期間/);
    bad([{ to: USERS.leader, from: plus(3), until: plus(1) }], /逆/);
    bad([{ to: USERS.leader, from: plus(-5), until: plus(-1) }], /過ぎて/);
    bad([{ to: USERS.leader, from: today, until: plus(3) }, { to: USERS.leader2, from: plus(2), until: plus(4) }], /重なって/);
    // その園を担当する本部・ほかの主任には任せられる
    g.api('master.user', { awayOnly: true, item: { email: USERS.director, away: [{ to: USERS.hqF1, from: today, until: plus(1) }, { to: USERS.leader2, from: plus(5), until: plus(6) }] } });
    assert.deepStrictEqual(awayOf('director').map(a => a.to), [USERS.hqF1, USERS.leader2]);
    // 主任は自分の分だけ（ほかの人の分は「見つからない」と同じ答え）。保育者は任せる側になれない
    as('leader');
    g.api('master.user', { awayOnly: true, item: { away: [{ to: USERS.leader2, from: today, until: plus(1) }] } });
    assert.strictEqual(awayOf('leader')[0].to, USERS.leader2);
    throwsCode(() => g.api('master.user', { awayOnly: true, item: { email: USERS.leader2, away: [] } }), 'NOT_FOUND');
    throwsCode(() => g.api('master.user', { awayOnly: true, item: { email: 'nobody@example-hoiku.jp', away: [] } }), 'NOT_FOUND');
    as('staff');
    throws(() => g.api('master.user', { awayOnly: true, item: { away: [{ to: USERS.leader, from: today, until: plus(1) }] } }), /主任・園長/);
    // ほかの園の園長は、f1 の園長の分を変えられない（いない人と同じ答え）
    as('director3');
    throwsCode(() => g.api('master.user', { awayOnly: true, item: { email: USERS.director, away: [] } }), 'NOT_FOUND');
    // 役割が保育者に変わったら、任せは終わり（ended）になる
    as('admin');
    g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'staff', facilityId: f1, classIds: risu } });
    assert(awayOf('leader').every(a => a.ended), '役割が変わっても任せが続いている');
    // 操作記録
    C().Db.reset();
    const ops = C().Db.parts('opLog').reduce((a, p) => a.concat(C().Db.all('opLog', C().Db.partName('opLog', p))), []);
    assert(ops.some(o => /不在のあいだの確認/.test(o.action) && o.target === USERS.director), '任せたことが操作記録にない');
    t.fresh();
  });

  test('園の保育日（openDays）と設定の休園日（closedDates）・残す共有（keepShares）：書き方をそろえ、読めない行があれば何も保存しない', () => {
    t.fresh();
    as('director');
    g.api('master.facility', { item: Object.assign({}, plain(C().Db.get('facilities', f1)), { openDays: '土金木水火月祝' }) });
    C().Db.reset();
    assert.strictEqual(C().Db.get('facilities', f1).openDays, '月火水木金土祝');
    g.api('master.facility', { item: Object.assign({}, plain(C().Db.get('facilities', f1)), { openDays: '月火水木金' }) });
    C().Db.reset();
    assert.strictEqual(str(C().Db.get('facilities', f1).openDays), '', '月〜金は空欄（いつもの値）にする');
    throws(() => g.api('master.facility', { item: Object.assign({}, plain(C().Db.get('facilities', f1)), { openDays: '祝' }) }), /1つ以上/);
    // ほかの園の園長は変えられない
    as('director3');
    throwsCode(() => g.api('master.facility', { item: Object.assign({}, plain(C().Db.get('facilities', f1)), { openDays: '月' }) }), 'FORBIDDEN');
    // 休園日：形をそろえて日付の順に。メモは残す。読めない行があれば、ほかの値も保存しない
    as('admin');
    const res = g.api('settings.save', { values: { closedDates: '2026/12/31 年末\n2026-12-29\n\n２０２６年１２月３０日 年末休み\n2026-12-29 重なり' } });
    assert.strictEqual(res.values.closedDates, '2026-12-29\n2026-12-30 年末休み\n2026-12-31 年末');
    assert(Array.isArray(res.holidays) && res.holidays[0].list.length > 10, '祝日の一覧（今年の祝日を入れる）がない');
    throws(() => g.api('settings.save', { values: { memoKeepDays: '30', closedDates: '2026-12-29\nあした' } }), /2行目「あした」/);
    assert.strictEqual(g.api('settings.get', {}).values.memoKeepDays, '60', '読めない行があるのに、ほかの値が保存された');
    throws(() => g.api('settings.save', { values: { closedDates: '2026-02-30' } }), /日付の読めない行/);
    // 残す共有：小文字・1行に1人。メールアドレスでないものがあれば断る
    assert.strictEqual(g.api('settings.save', { values: { keepShares: 'Backup@Example-Hoiku.jp, it-kanri@example-hoiku.jp\nbackup@example-hoiku.jp' } }).values.keepShares, 'backup@example-hoiku.jp\nit-kanri@example-hoiku.jp');
    throws(() => g.api('settings.save', { values: { keepShares: 'だれか' } }), /メールアドレスでないもの/);
    t.fresh();
  });

  /* ===== 1回目の指摘の直し（WS-B fix1） ===== */

  test('今日の引き継ぎ：日付を指定しても、ほかのクラスの文は今のボード（今日と前の保育日）の分だけ。ない日付は断る', () => {
    t.fresh();
    as('leader');
    const old = g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: '2025-06-10', contact: '家庭の事情：りす組 Aちゃん' }) });
    // 前の日のメモ（りす組・うさぎ組・クラスなし）
    g.state.now = '2026-11-10T09:00:00+09:00';
    try {
      as('leader');
      g.api('handover.add', { classId: risu, text: 'りす組の前のメモ' });
      g.api('handover.add', { text: '園全体の前のメモ' });
      as('staff');
      g.api('handover.add', { classId: usagi, text: 'うさぎ組の前のメモ' });
    } finally { g.state.now = null; }
    const texts = (who, date) => { as(who); return g.api('handover.list', { date }).items.map(x => x.text); };
    // 保育者（うさぎ組）：見られないクラスの、ボードの外の日の文は出ない
    const s1 = texts('staff', '2025-06-11');
    assert(!s1.some(x => /Aちゃん/.test(x)), '見られないクラスの前の日の連絡が出た: ' + JSON.stringify(s1));
    const s2 = texts('staff', '2026-11-10');
    assert.deepStrictEqual(s2.slice().sort(), ['うさぎ組の前のメモ', '園全体の前のメモ'].sort());
    // R2（りす組・ひみつのしるし）の日を指定しても出ない
    as('admin');
    const r2 = g.api('records.get', { id: R.R2 });
    as('staff');
    assert(JSON.stringify(g.api('handover.list', { date: r2.date })).indexOf('ひみつのしるしQ7') < 0, 'R2 の連絡が出た');
    // 主任・すべてのクラスの人・staffView=facility は見られる（記録のIDつき）
    as('leader');
    const l1 = g.api('handover.list', { date: '2025-06-11' }).items.find(x => /Aちゃん/.test(x.text));
    assert(l1 && l1.recordId === old.id, JSON.stringify(l1));
    assert(texts('staffAll', '2025-06-11').some(x => /Aちゃん/.test(x)));
    assert(texts('leader', '2026-11-10').indexOf('りす組の前のメモ') >= 0);
    setting({ staffView: 'facility' });
    assert(texts('staff', '2025-06-11').some(x => /Aちゃん/.test(x)), 'staffView=facility なのに出ない');
    setting({ staffView: 'class' });
    // ない日付・形のちがう日付は断る（そのまま返さない）
    as('staff');
    ['2026-13-45', '2026-02-30', '2026/12/07', 'あした', '2026-12-7'].forEach(d => {
      throws(() => g.api('handover.list', { date: d }), /日付が正しくありません/);
    });
    t.fresh();
  });

  test('引き継ぎメモ：共有の端末（クラスのiPad）は「記入者」が要る（WRITER_REQUIRED・書類の保存と同じことば）。入れたら、その名前で残る', () => {
    t.fresh();
    as('ipadUsagi');
    const e = throwsCode(() => g.api('handover.add', { classId: usagi, text: 'お迎えは祖母' }), 'WRITER_REQUIRED');
    // 書類の保存・エラーの表・使い方と同じ「記入者（だれが書きましたか）」を選ぶことば（見直し2・G3：前は引き継ぎだけ「書いた人」を入れる）
    const e2 = throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-09-15' }) }), 'WRITER_REQUIRED');
    assert.strictEqual(e.message, e2.message);
    assert(/記入者（だれが書きましたか）/.test(e.message), e.message);
    throwsCode(() => g.api('handover.add', { classId: usagi, text: 'お迎えは祖母', writerName: '   ' }), 'WRITER_REQUIRED');
    const m = g.api('handover.add', { classId: usagi, text: 'お迎えは祖母', writerName: '先生 一郎' });
    assert.strictEqual(m.by, '先生 一郎');
    // ふつうのアカウントは、送られた名前ではなく本人の名前
    as('staff');
    assert.strictEqual(g.api('handover.add', { text: 'メモ', writerName: 'ちがう人' }).by, '先生 一郎');
    t.fresh();
  });

  test('作る決まりの抜け道：園全体の書類としてほかのクラスで作り、あとから種類・書式を「担当クラスの書類」に変えられない', () => {
    t.fresh();
    as('staff');
    const n = g.api('records.save', { docType: 'notice', facilityId: f1, classId: risu, content: fullContent('notice') });
    // 種類はあとから変わらない（今ある記録の種類のまま）
    const sw = g.api('records.save', { id: n.id, docType: 'diary', classId: risu, baseVersion: n.version, content: fullDiary({ date: '2026-10-05' }) });
    assert.strictEqual(sw.docType, 'notice', 'お知らせが日誌に変わった');
    C().Db.reset();
    assert.strictEqual(C().Db.get('records', n.id).docType, 'notice');
    // 独自の書式：園全体の書式で作ったものを、担当クラスの書式に変える → CLASS_NOT_MINE
    as('director');
    const fac = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '園全体のノート', view: 'facility' } });
    const cls = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: 'クラスのノート', view: 'class' } });
    as('staff');
    const c1 = g.api('records.save', { docType: 'custom', facilityId: f1, templateId: fac.id, classId: risu, content: fullContent('custom') });
    throwsCode(() => g.api('records.save', { id: c1.id, docType: 'custom', templateId: cls.id, classId: risu, baseVersion: c1.version, content: fullContent('custom') }), 'CLASS_NOT_MINE');
    // 自分のクラスなら変えてよい
    const c2 = g.api('records.save', { docType: 'custom', facilityId: f1, templateId: fac.id, classId: usagi, content: fullContent('custom') });
    assert(g.api('records.save', { id: c2.id, docType: 'custom', templateId: cls.id, classId: usagi, baseVersion: c2.version, content: fullContent('custom') }).id);
    t.fresh();
  });

  test('前に担当したクラス：まちがえて足してすぐ外したクラスでは、前の記録は見えない。担任だった期間（始めた日〜外した日）の記録だけ見える', () => {
    t.fresh();
    as('leader');
    const y2024 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: '2024-05-10' }) }).id;
    as('staff');
    throwsCode(() => g.api('records.get', { id: y2024 }), 'NOT_FOUND');
    // まちがえて りす組 を足して保存 → 同じ日に外す：前のクラスとして残らない
    as('admin');
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi + ',' + risu } });
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } });
    as('staff');
    throwsCode(() => g.api('records.get', { id: y2024 }), 'NOT_FOUND');
    throwsCode(() => g.api('records.get', { id: R.R2 }), 'NOT_FOUND');
    C().Db.reset();
    assert(!plain(C().Db.get('users', USERS.staff).pastClasses).some(x => x.classId === risu), '同じ日に外したクラスが残った');
    // りす組を足して10日担任 → 外す：その10日の記録だけ見える（前の年の記録・足す前の記録は見えない）
    const today = C().U.today();
    as('admin');
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi + ',' + risu } });
    as('leader');
    const during = g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiary({ date: C().U.addDays(today, 5) }) }).id;
    g.state.now = Date.parse(C().U.addDays(today, 10) + 'T09:00:00+09:00');
    try {
      as('admin');
      g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } });
      as('staff');
      assert.strictEqual(tryCode(() => g.api('records.get', { id: during })), 'OK', '担任だった期間の記録が見えない');
      throwsCode(() => g.api('records.get', { id: y2024 }), 'NOT_FOUND');
      throwsCode(() => g.api('records.get', { id: R.R2 }), 'NOT_FOUND');   // 足す前の日付
      C().Db.reset();
      const pc = plain(C().Db.get('users', USERS.staff).pastClasses).filter(x => x.classId === risu);
      assert.deepStrictEqual(pc.map(x => [x.from, x.until]), [[today, C().U.addDays(today, 10)]]);
      // この人に見える範囲にも、期間が出る
      as('admin');
      const pv = g.api('access.preview', { email: USERS.staff });
      assert(pv.user.pastClasses.some(x => x.className === 'りす組' && x.from === today), JSON.stringify(pv.user.pastClasses));
    } finally { g.state.now = null; }
    t.fresh();
  });

  test('職員の状態は手続き（master.transition）で：園長・本部は職員の保存で止めたり再開したりできない。管理者が送ったときも、手続きと同じ片づけをする', () => {
    t.fresh();
    as('director');
    const e = throwsCode(() => g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi, status: '停止' } }), 'FORBIDDEN');
    assert(/「利用を止める」/.test(e.message), e.message);
    C().Db.reset();
    assert.strictEqual(C().Auth.statusKey(C().Db.get('users', USERS.staff).status), 'active');
    // 状態を送らない保存・今と同じ状態はできる
    assert(g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } }).email);
    // 管理者が「利用中」に戻すときは、過ぎた契約の終わりの日を消す（毎晩の自動処理でまた止まらないように）
    as('admin');
    const past = C().U.addDays(C().U.today(), -3);
    g.api('master.transition', { email: USERS.staff, kind: 'leave', leftAt: past });
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.staff).leftAt, past);
    g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi, status: 'active' } });
    C().Db.reset();
    const u = C().Db.get('users', USERS.staff);
    assert.strictEqual(C().Auth.statusKey(u.status), 'active');
    assert.strictEqual(u.leftAt, '', '過ぎた契約の終わりの日が残った');
    as('staff');
    assert(g.api('records.list', {}).items.length > 0);
    t.fresh();
  });

  test('休園日：「今年の祝日を入れる」で入れた祝日の行（メモが祝日の名前）は、祝日も開く園では休みにしない。法人の休み（ほかのメモ）は休み', () => {
    t.fresh();
    C().Db.update('facilities', f1, { openDays: '月火水木金土祝' });
    // 2027-01-11（月・成人の日）
    setting({ closedDates: '2027-01-11 成人の日' });
    as('staff');
    assert.strictEqual(g.api('handover.list', { date: '2027-01-12' }).prevDay, '2027-01-11', '祝日も開く園なのに、祝日の行で休みになった');
    setting({ closedDates: '2027-01-11 園内研修のため休園' });
    as('staff');
    assert.strictEqual(g.api('handover.list', { date: '2027-01-12' }).prevDay, '2027-01-09', '法人の休みが休みにならない');
    // 祝日を開かない園は、どちらでも休み
    C().Db.update('facilities', f1, { openDays: '' });
    setting({ closedDates: '2027-01-11 成人の日' });
    as('staff');
    assert.strictEqual(g.api('handover.list', { date: '2027-01-12' }).prevDay, '2027-01-08');
    setting({ closedDates: '' });
    t.fresh();
  });

  /* ===== 3回目の指摘の直し（WS-B fix3） ===== */

  test('本部の「所属する園」は記録を扱う範囲に入らない：担当する園なしなら、所属する園があっても記録を見ない・直さない', () => {
    t.fresh();
    const hq9 = 'hq9@example-hoiku.jp';
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: '' } });
    setting({ hqEdit: 'TRUE' });
    as(hq9);
    assert.strictEqual(g.api('records.list', { limit: 999 }).items.length, 0, '担当する園なしの本部に記録が見えた');
    throwsCode(() => g.api('records.get', { id: R.R1 }), 'NOT_FOUND');
    assert.strictEqual(g.api('boot', {}).user.access.noScope, true);
    throwsCode(() => g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-10-05' }) }), 'FORBIDDEN');
    // 担当する園に f1 を入れれば見える（所属する園と同じでも）
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: f1 } });
    as(hq9);
    assert(g.api('records.list', { limit: 999 }).items.some(x => x.id === R.R1));
    // この人に見える範囲（管理者の画面）も同じ答え
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: '' } });
    assert.strictEqual(g.api('access.preview', { email: hq9 }).total.view, 0);
    setting({ hqEdit: 'FALSE' });
    t.fresh();
  });

  test('本部の「所属する園」は担当する園でもない：担当する園なしの本部は、所属する園の園児の名簿を読まず、職員を止めたり異動させたりできない（統合のときの決め）', () => {
    t.fresh();
    const hq9 = 'hq9@example-hoiku.jp';
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: '' } });
    as(hq9);
    const m = g.api('master.load', {});
    assert.strictEqual(m.children.length, 0, '担当する園なしの本部に園児の名簿が出た: ' + m.children.map(c => c.name).join('、'));
    assert(!m.users.some(u => u.facilityId === f1), '担当する園なしの本部に所属する園の職員が出た');
    assert.strictEqual(m.classes.length, 0);
    // 職員の手続き：いない人と同じ答え（確かめるだけ dryRun でも）
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'stop', dryRun: true }), 'NOT_FOUND');
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: '', dryRun: true }), 'NOT_FOUND');
    // 職員の情報の保存・クラスの保存も断る
    throwsCode(() => g.api('master.user', { item: { email: USERS.staff, name: '山田 花子', role: 'staff', facilityId: f1, classIds: usagi } }), 'FORBIDDEN');
    throwsCode(() => g.api('master.class', { item: { facilityId: f1, name: 'ぱんだ組', age: '3歳' } }), 'FORBIDDEN');
    // ホームは「担当する園が決まっていません」のまま
    assert.strictEqual(g.api('boot', {}).user.access.noScope, true);
    // 担当する園に f2 だけ：所属する園（f1）の職員は扱えない。f2 の職員は扱える
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: f2 } });
    as(hq9);
    const m2 = g.api('master.load', {});
    assert(!m2.children.some(c => c.facilityId === f1), JSON.stringify(m2.children.map(c => c.facilityId)));
    assert(!m2.classes.some(c => c.facilityId === f1) && m2.classes.some(c => c.facilityId === f2), JSON.stringify(m2.classes.map(c => c.facilityId)));
    throwsCode(() => g.api('master.transition', { email: USERS.staff, kind: 'stop', dryRun: true }), 'NOT_FOUND');
    assert(g.api('master.transition', { email: USERS.staff2, kind: 'stop', dryRun: true }).dryRun);
    t.fresh();
  });

  test('引き継ぎメモ：書いた人は、ほかの園へ異動したあとでも前の園で書いた自分のメモを消せる（ほかの人には「見つからない」のまま）', () => {
    t.fresh();
    as('staff');
    const m = g.api('handover.add', { classId: usagi, text: '異動前のメモ' });
    as('admin');
    g.api('master.transition', { email: USERS.staff, kind: 'move', facilityId: f2, classIds: '' });
    // f2 の人（書いていない）には、前と同じ「見つからない」
    as('staff2');
    const a = errOf(() => g.api('handover.delete', { memoId: m.memoId }));
    const b = errOf(() => g.api('handover.delete', { memoId: 'H-261201-00000000' }));
    assert.strictEqual(a.code, 'NOT_FOUND');
    assert.deepStrictEqual(a, b);
    as('staff');
    assert.strictEqual(g.api('handover.delete', { memoId: m.memoId }), true);
    as('leader');
    assert(!g.api('handover.list', {}).items.some(x => x.memoId === m.memoId), '消したメモが前の園のボードに残った');
    t.fresh();
  });

  test('不在のあいだ確認を任せる：本部は「担当する園」にその園がある人だけ（「所属する園」だけの本部は記録を見られないので任せられない）', () => {
    t.fresh();
    const hq9 = 'hq9@example-hoiku.jp';
    const today = C().U.today();
    as('admin');
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: '' } });
    as('director');
    const away = [{ to: hq9, from: today, until: C().U.addDays(today, 3), reason: '研修' }];
    throws(() => g.api('master.user', { awayOnly: true, item: { email: USERS.director, away } }), /任せられません/);
    // 職員の画面の保存でも同じ
    as('admin');
    throws(() => g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1, away } }), /任せられません/);
    C().Db.reset();
    assert.strictEqual(C().U.parseJson(C().Db.get('users', USERS.director).away, []).length, 0);
    // 担当する園に f1 を入れれば任せられる（その本部は、f1 の記録を見られる）
    g.api('master.user', { item: { email: hq9, name: '本部 九', role: 'hq', facilityId: f1, scope: f1 } });
    as('director');
    g.api('master.user', { awayOnly: true, item: { email: USERS.director, away } });
    as(hq9);
    assert(g.api('records.list', { limit: 999 }).items.some(x => x.id === R.R1));
    t.fresh();
  });

  /* ===================== 統合のときの見直し（WS-B の残り） ===================== */

  /* ===== 見直し1・G2 ===== */

  test('v6 への更新（本部）：所属する園が担当する園に入っていない本部の人は、担当する園を変えずに、管理者のホームと操作記録で知らせる（直したら出さない。2回目もふえない）', () => {
    const V5 = JSON.parse(JSON.stringify(require('../fixtures/v5-snapshot.json').sheets));
    const U5 = V5['職員'];
    const uh = U5[0];
    const urow = (o) => uh.map(k => o[k] !== undefined ? o[k] : '');
    const SC = '担当する園（本部用・園IDをカンマ区切り / * はすべて）';
    U5.push(urow({ 'メールアドレス': 'honbu-a@example-hoiku.jp', '氏名': '本部 A', '所属園ID': 'F-v5-sakura', '役割': '本部・経営', [SC]: '', '状態': '利用中', '表示設定': '{}', '削除': 'FALSE' }));
    U5.push(urow({ 'メールアドレス': 'honbu-b@example-hoiku.jp', '氏名': '本部 B', '所属園ID': 'F-v5-sakura', '役割': '本部・経営', [SC]: 'F-v5-himawari', '状態': '利用中', '表示設定': '{}', '削除': 'FALSE' }));
    U5.push(urow({ 'メールアドレス': 'honbu-c@example-hoiku.jp', '氏名': '本部 C', '所属園ID': 'F-v5-sakura', '役割': '本部・経営', [SC]: 'F-v5-sakura', '状態': '利用中', '表示設定': '{}', '削除': 'FALSE' }));
    const h = createGas({ owner: USERS.admin });
    h.as(USERS.admin);
    const quiet = console.log;
    console.log = () => {};
    try { h.call('setup'); } finally { console.log = quiet; }
    t.loadSheets(h, V5);
    ['INTEGRITY_KEY', 'OWNER_EMAIL', 'MIGRATED_V6', 'V6_BANNERS'].forEach(k => { delete h.state.props[k]; });
    h.context.Setup.dropTriggers();
    const X = h.context;
    const run = () => { let r; let n = 0; do { r = X.Setup.migrateV6(); n++; } while ((r.state === 'running' || r.state === 'waiting') && n < 50); return r; };
    assert.strictEqual(run().state, 'done');
    X.Db.reset();
    // 担当する園は変えない（v6 の決め：本部は担当する園だけ）
    assert.strictEqual(X.Db.get('users', 'honbu-a@example-hoiku.jp').scope, '');
    assert.strictEqual(X.Db.get('users', 'honbu-b@example-hoiku.jp').scope, 'F-v5-himawari');
    assert.deepStrictEqual(plain(X.Setup.banners().hqScope.emails).sort(), ['honbu-a@example-hoiku.jp', 'honbu-b@example-hoiku.jp']);
    const opsOf = () => { X.Db.reset(); return X.Db.parts('opLog').reduce((a, p) => a.concat(X.Db.all('opLog', X.Db.partName('opLog', p))), []).filter(o => /本部の人の担当する園を確かめる/.test(o.action)); };
    assert.strictEqual(opsOf().length, 2);
    h.as(USERS.admin);
    let b = h.api('boot', {}).banners.find(x => x.key === 'hqScope');
    assert(b && /本部の人の担当する園を確かめてください（2人：本部 A、本部 B）/.test(b.text) && /v6では『担当する園』だけです/.test(b.text) && b.route === '/master/users', JSON.stringify(b));
    // 本部 B の担当する園に所属する園を足すと、本部 A だけ
    h.api('master.user', { item: { email: 'honbu-b@example-hoiku.jp', name: '本部 B', role: 'hq', facilityId: 'F-v5-sakura', scope: 'F-v5-himawari,F-v5-sakura' } });
    b = h.api('boot', {}).banners.find(x => x.key === 'hqScope');
    assert(b && /（1人：本部 A）/.test(b.text), JSON.stringify(b));
    h.api('master.user', { item: { email: 'honbu-a@example-hoiku.jp', name: '本部 A', role: 'hq', facilityId: 'F-v5-sakura', scope: 'F-v5-sakura' } });
    assert(!h.api('boot', {}).banners.some(x => x.key === 'hqScope'), 'みんな直したのにお知らせが出る');
    // もう一度更新しても、操作記録はふえない
    h.api('master.user', { item: { email: 'honbu-a@example-hoiku.jp', name: '本部 A', role: 'hq', facilityId: 'F-v5-sakura', scope: '' } });
    delete h.state.props.MIGRATED_V6;
    run();
    assert.strictEqual(opsOf().length, 2, '2回目で操作記録がふえた');
    // README の「更新でかわること」にも書いてある
    const readme = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'README.md'), 'utf8');
    assert(/本部・経営の人が見られる園は「担当する園」だけ/.test(readme), 'README 3-7 に本部の担当する園のことがない');
  });

  test('本部（担当1園）：担当する園に「本部」を入れると本部の書類（R8）も見られて確認できる（画面の「本部の書類」のチェック）。入れないと、確認できる園に本部を入れても確認しない', () => {
    t.fresh();
    as('admin');
    g.api('master.user', { item: { email: USERS.hqF1, name: '岡田 誠', role: 'hq', facilityId: '', scope: f1, approveScope: 'ALL' } });
    as('hqF1');
    throwsCode(() => g.api('records.get', { id: R.R8 }), 'NOT_FOUND');
    assert.strictEqual(ctxOf('hqF1').approveFacilities.indexOf('ALL'), -1, '本部の書類を見られないのに確認できる');
    // 画面の「本部の書類」は「本部」で送る（「ALL」だけを送ると「すべて」になる）
    as('admin');
    g.api('master.user', { item: { email: USERS.hqF1, name: '岡田 誠', role: 'hq', facilityId: '', scope: f1 + ',本部', approveScope: 'ALL' } });
    C().Db.reset();
    assert.strictEqual(C().Db.get('users', USERS.hqF1).scope, f1 + ',本部');
    as('hqF1');
    const r8 = g.api('records.get', { id: R.R8 });
    assert.strictEqual(r8.id, R.R8);
    assert.deepStrictEqual(plain(ctxOf('hqF1').recordScope).sort(), [f1, 'ALL'].sort());
    assert(ctxOf('hqF1').approveFacilities.indexOf('ALL') >= 0, '本部の書類を確認できない');
    assert(!g.api('records.list', { limit: 999 }).items.some(x => x.facilityId === f2), 'ほかの園の記録が見えた');
    // 本部の書類だけ（園なし）
    as('admin');
    g.api('master.user', { item: { email: USERS.hqF1, name: '岡田 誠', role: 'hq', facilityId: '', scope: '本部' } });
    assert.deepStrictEqual(plain(ctxOf('hqF1').recordScope), ['ALL']);
    // 画面：担当する園の選び方に「本部の書類」がある（「本部」で送る）
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'js_manage.html'), 'utf8');
    assert(/scopePickHtml\('mu-scope', [^)]*, true\)/.test(src) && /data-sf="本部"/.test(src), '担当する園に「本部の書類」のチェックがない');
    t.fresh();
  });

  test('確認できる園は、記録を見られる園だけ：記録を扱う範囲のない管理者を「確認できる園」に指名しても、確認の段の候補にも確認する人の点検にも入らない', () => {
    t.fresh();
    const X = C();
    // IT 担当の管理者（記録を扱う範囲なし）を f1 の確認できる人に指名
    X.Db.update('users', USERS.itAdmin, { approveScope: f1 });
    X.Db.reset(); X.Auth.reset();
    const ctx = ctxOf('itAdmin');
    assert.deepStrictEqual(plain(ctx.recordScope), []);
    assert.deepStrictEqual(plain(ctx.approveFacilities), [], '見られない園が確認できる園に入った');
    // 記録を扱う範囲に f1 があれば、確認できる園にも入る
    X.Db.update('users', USERS.itAdmin, { scope: f1 });
    X.Db.reset(); X.Auth.reset();
    assert.deepStrictEqual(plain(ctxOf('itAdmin').approveFacilities), [f1]);
    t.fresh();
  });

  test('自分で作った記録かは、メールアドレスの大文字・小文字をくらべない（v5 の行）：下書きを消せる・一覧の「自分の」に出る', () => {
    t.fresh();
    const X = C();
    as('staff');
    const d = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiary({ date: '2026-06-11' }) });
    X.Db.update('records', d.id, { createdBy: USERS.staff.toUpperCase() });
    X.Db.reset();
    as('staff');
    assert(g.api('records.list', { mine: 1, limit: 999 }).items.some(x => x.id === d.id), '大文字の作成者の記録が「自分の」に出ない');
    assert.strictEqual(g.api('records.get', { id: d.id }).canDelete, true, '大文字の作成者の下書きを消せない');
    assert.strictEqual(g.api('records.delete', { id: d.id }), true);
    t.fresh();
  });
};
