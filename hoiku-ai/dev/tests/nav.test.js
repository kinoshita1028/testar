/**
 * 画面の流れのテスト — 担当：WS-D（spec 6.3：records.find・counts.mine・引き継ぎの形・意見）
 *
 * このファイルは、お試しデータを入れた直後の状態から始まります。
 * 時計：g.state.now = '2026-12-07T09:00:00+09:00' のように入れると、サーバーの「今日」が変わる（null で元に戻る）
 */
'use strict';
module.exports = function (t) {
  const { test, assert, g, USERS, usagi, risu, f1, f2, R, throwsCode, tryCode, fresh } = t;
  const C = () => g.context;
  const today = () => C().U.today();
  const counts = (who) => { g.as(USERS[who] || who); return g.api('home.counts', {}); };
  /** 記録の行に直接書く（WS-E の保存が書類の枠を書くのと同じ形にする・試験の準備用） */
  const patchRecord = (id, patch) => { C().Db.reset(); C().Db.update('records', id, patch); C().Db.reset(); };

  /* ---------- records.find（spec 3.3・N3） ---------- */

  test('同じ書類を探す（records.find）：同じクラス・同じ日の日誌があれば、その記録と作った人を返す', () => {
    fresh();
    g.as(USERS.staff);
    const d = today();
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: d }), {}, 'まだないのに見つかった');
    const id = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d }) }).id;
    // 同じ園の主任が探す：作った人の名前・クラスの名前つきで見つかる
    g.as(USERS.leader);
    const m = g.api('records.find', { docType: 'diary', classId: usagi, date: d }).match;
    assert(m, '見つからない');
    assert.strictEqual(m.id, id);
    assert.strictEqual(m.byName, '先生 一郎');
    assert.strictEqual(m.className, 'うさぎ組');
    assert.strictEqual(m.status, 'draft');
    assert.strictEqual(m.mine, false);
    ['id', 'docType', 'facilityId', 'classId', 'className', 'date', 'title', 'status', 'byName', 'mine', 'updatedAt'].forEach(k => assert(k in m, k + ' がない'));
    assert(!('content' in m) && !('approvals' in m), '内容・確認の生のデータを返した');
    // 作った本人には mine
    g.as(USERS.staff);
    assert.strictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: d }).match.mine, true);
    // ちがうクラス・ちがう日・枠のない種類・クラスなしは見つからない
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: risu, date: d }), {});
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: C().U.addDays(d, 1) }), {});
    assert.deepStrictEqual(g.api('records.find', { docType: 'incident', classId: usagi, date: d }), {});
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: '', date: d }), {});
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: 'きょう' }), {});
    assert.deepStrictEqual(g.api('records.find', {}), {});
  });

  test('同じ書類を探す（WS-D × WS-E）：日曜はじまりの週案の園では、週のどの日で探しても、保存（sameDay）と同じ週の週案が見つかる', () => {
    fresh();
    g.as(USERS.leader);
    const days = ['日', '月', '火', '水', '木', '金', '土'];
    const sun = g.api('templates.save', { template: { docType: 'weekly', facilityId: f1, name: '日曜はじまりの週案', isDefault: true,
      fields: C().DOC_TYPES.weekly.fields.map(f => (f.key === 'days' ? Object.assign({}, f, { rows: days }) : f)) } });
    g.as(USERS.staff);
    const w = g.api('records.save', { docType: 'weekly', facilityId: f1, classId: usagi, templateId: sun.id, content: { weekStart: '2026-12-06', aim: '日曜はじまり' } });
    assert.strictEqual(C().Db.get('records', w.id).slotKey, 'weekly|' + usagi + '|2026-12-06');
    // 書式を渡さないとき（新しい週案の画面）は、その園のいつもの書式（日曜はじまり）の週で探す
    ['2026-12-06', '2026-12-08', '2026-12-12'].forEach(d => {
      const m = g.api('records.find', { docType: 'weekly', classId: usagi, facilityId: f1, date: d }).match;
      assert(m && m.id === w.id, d + ' で日曜はじまりの週案が見つからない: ' + JSON.stringify(m));
    });
    // 前の週の土曜（12/5）は別の週
    assert.deepStrictEqual(g.api('records.find', { docType: 'weekly', classId: usagi, facilityId: f1, date: '2026-12-05' }), {});
  });

  test('同じ書類を探す：見られない記録・削除した記録・別保存は「ない」のと同じ。元の記録を返す', () => {
    fresh();
    g.as(USERS.staff);
    const d = today();
    const id = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d }) }).id;
    // ほかの園の人には見えない（あるかどうかも分からない）
    g.as(USERS.staff2);
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: d }), {});
    // 別保存（同じ枠の2つ目）は元の記録にはならない：古いほうの元の記録を返す
    g.as(USERS.staff);
    const copy = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d, children: '別の内容' }) }).id;
    patchRecord(copy, { conflictOf: id });
    assert.strictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: d }).match.id, id);
    // 元の記録を削除すると、見つからない（別保存だけが残っても、それは元の記録ではない）
    patchRecord(id, { deleted: true });
    assert.deepStrictEqual(g.api('records.find', { docType: 'diary', classId: usagi, date: d }), {});
  });

  test('同じ書類を探す：週案は週のはじめ（月曜）、月案は月で探す', () => {
    fresh();
    g.as(USERS.staff);
    // R6：今週の週案（weekStart は月曜）。同じ週の水曜でも見つかる
    const r6 = g.api('records.get', { id: R.R6 });
    const ws = r6.date;
    assert.strictEqual(g.api('records.find', { docType: 'weekly', classId: usagi, date: C().U.addDays(ws, 2) }).match.id, R.R6);
    assert.deepStrictEqual(g.api('records.find', { docType: 'weekly', classId: usagi, date: C().U.addDays(ws, 7) }), {});
    const month = today().slice(0, 7);
    const mid = g.api('records.save', { docType: 'monthly', facilityId: f1, classId: usagi, content: t.fullContent('monthly', { month }) }).id;
    assert.strictEqual(g.api('records.find', { docType: 'monthly', classId: usagi, date: month }).match.id, mid);
    assert.strictEqual(g.api('records.find', { docType: 'monthly', classId: usagi, date: month + '-15' }).match.id, mid);
  });

  test('同じ書類を探す：記録をまるごと読まない（書類の枠の列・日付の列を TextFinder で探す）', () => {
    fresh();
    t.seedBulk(3000, 0);
    g.as(USERS.staff);
    const d = today();
    const id = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d }) }).id;
    // WS-E の保存が書く書類の枠（slotKey）があれば、その列で見つける
    patchRecord(id, { slotKey: C().RecordSave.slotKey({ docType: 'diary', classId: usagi, date: d }) });
    const run = (p) => { C().Db.reset(); C().Auth.reset(); g.resetIo(); const r = g.api('records.find', p); return { r, io: g.io('記録') }; };
    let x = run({ docType: 'diary', classId: usagi, date: d });
    assert.strictEqual(x.r.match.id, id);
    assert.strictEqual(x.io.fullReads, 0, '記録をまるごと読んだ: ' + JSON.stringify(x.io));
    assert(x.io.rowReads <= 3, '読んだ行が多い: ' + JSON.stringify(x.io));
    // 書類の枠がまだない行（v6 の保存より前の行）も、日付の列で見つける。
    // WS-E と合わせたあとは、v6 の行（schemaV 6）の空の枠は「日付が読めない・枠なし」の意味なので、前の行は schemaV も空にしてまねる
    patchRecord(id, { slotKey: '', schemaV: '' });
    x = run({ docType: 'diary', classId: usagi, date: d });
    assert.strictEqual(x.r.match.id, id);
    assert.strictEqual(x.io.fullReads, 0, '記録をまるごと読んだ: ' + JSON.stringify(x.io));
  });

  /* ---------- 返事の来なかった保存の読み直し（SavePath.reread・spec 5.6。WS-A の records.get と合わせる） ---------- */

  test('読み直し：records.get は今の内容を書いた保存の ID（lastSaveId）を返し、だれが保存したか（メールアドレス）は返さない', () => {
    fresh();
    g.as(USERS.staff);
    const d = today();
    const id = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d }) }).id;
    let r = g.api('records.get', { id });
    const mine = { id, docType: 'diary', baseVersion: r.version, saveId: 'sv-nav-0001', content: t.fullDiary({ date: d, children: '1回目の保存' }) };
    g.api('records.save', mine);
    r = g.api('records.get', { id });
    assert.strictEqual(r.lastSaveId, 'sv-nav-0001');
    assert(!('updatedBy' in r), 'records.get がメールアドレス（updatedBy）を返した');
    // 返事が来なかったので同じ保存をもう一度送った：2回は書かない（版は同じ・ID も同じ）
    g.api('records.save', mine);
    const again = g.api('records.get', { id });
    assert.strictEqual(again.version, r.version);
    assert.strictEqual(again.lastSaveId, 'sv-nav-0001');
    // ほかの人（同じアカウントのほかの端末も同じ）の保存のあとは、その保存の ID：画面はこの保存とまちがえない
    g.as(USERS.leader);
    g.api('records.save', { id, docType: 'diary', baseVersion: r.version, saveId: 'sv-nav-0002', content: t.fullDiary({ date: d, children: '主任が直した' }) });
    g.as(USERS.staff);
    const other = g.api('records.get', { id });
    assert.strictEqual(other.lastSaveId, 'sv-nav-0002');
    assert(other.version > r.version);
  });

  /* ---------- home.counts の自分の分（counts.mine・作れる書類・時計） ---------- */

  test('ホームの件数（管理者）：導入の準備とお知らせも boot と同じものを返し、済ませたら次の件数で消える（読み込み直さなくてよい。見直し1・G3）', () => {
    fresh();
    // 管理者でない人には返さない（件数だけ）
    const cs = counts('staff');
    assert(!('setup' in cs) && !('banners' in cs), '保育者の件数に導入の準備・お知らせ: ' + Object.keys(cs).join(','));
    g.as(USERS.admin);
    const boot = g.api('boot', {});
    let c = g.api('home.counts', {});
    assert.deepStrictEqual(c.setup, boot.setup, '件数の導入の準備が boot とちがう');
    assert.deepStrictEqual(c.banners.map(b => b.key), boot.banners.map(b => b.key), '件数のお知らせが boot とちがう');
    const jobs = () => (c.setup || []).find(x => x.key === 'jobs');
    assert(jobs() && !jobs().done, '毎晩の自動処理がはじめから済みになっている');
    assert(c.banners.some(b => b.key === 'jobsStale'), '毎晩の自動処理のお知らせがない');
    // 毎晩の自動処理を始めたら、次の件数では「済み」で、お知らせも出ない
    g.api('jobs.install', {});
    c = g.api('home.counts', {});
    assert(jobs().done, '始めたのに導入の準備が「まだ」のまま');
    assert(!c.banners.some(b => b.key === 'jobsStale'), '始めたのに止まっているお知らせが残る');
  });

  test('ホームの件数（counts.mine）：書類ごとの60日の数・前回の日付・下書き、よく作る書類は4つまで', () => {
    fresh();
    let c = counts('staff');
    // 今までの形はそのまま（handover：今日の引き継ぎの数は WS-B）
    ['todayDiary', 'review', 'drafts', 'returned', 'mySubmittedThisMonth', 'handover'].forEach(k => assert(k in c, k + ' がない'));
    assert.strictEqual(c.mine.days, 60);
    assert(Array.isArray(c.mine.top) && c.mine.top.length <= 4);
    const diary = c.mine.types.diary;
    assert(diary && typeof diary.n60 === 'number' && typeof diary.drafts === 'number' && /^\d{4}-\d{2}-\d{2}$/.test(diary.last), JSON.stringify(c.mine));
    // お試しデータの先生は日誌をいちばん多く作っている
    assert.strictEqual(c.mine.top[0], 'diary');
    // ほかの人の書類は数えない（主任の下書き R2 は入らない）
    assert.strictEqual(c.mine.types.diary.n60, 6, JSON.stringify(c.mine.types.diary));
    // 下書きを1つ足すと、日誌の下書きが1つ増え、前回の日付は新しいほうになる
    const d = C().U.addDays(today(), 3);
    g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: t.fullDiary({ date: d }) });
    const c2 = counts('staff');
    assert.strictEqual(c2.mine.types.diary.drafts, diary.drafts + 1);
    assert.strictEqual(c2.mine.types.diary.n60, diary.n60 + 1);
    assert.strictEqual(c2.mine.types.diary.last, d);
    assert.strictEqual(c2.drafts, c.drafts + 1);
    // 60日より前に作ったものは、よく作る書類に数えない（前回の日付には入る）
    g.as(USERS.staff);
    const old = g.api('records.save', { docType: 'notice', facilityId: f1, content: t.fullContent('notice', { date: '2026-01-10' }) }).id;
    patchRecord(old, { createdAt: '2026-01-10T10:00:00' });
    const c3 = counts('staff');
    assert.strictEqual(c3.mine.types.notice.n60, 0);
    assert.strictEqual(c3.mine.types.notice.last, '2026-01-10');
    assert(c3.mine.top.indexOf('notice') < 0, 'よく作る書類に60日より前の書類が入った');
  });

  test('ホームの件数（counts.mine）：独自の書式は書式ごとに数え、別保存は「作った数」に入れない', () => {
    fresh();
    g.as(USERS.leader);
    const tpl = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '保健日誌', fields: [{ key: 'subject', label: '件名', type: 'text' }, { key: 'body', label: '内容', type: 'textarea' }] } });
    g.as(USERS.staff);
    const a = g.api('records.save', { docType: 'custom', facilityId: f1, templateId: tpl.id, content: { subject: '12月の保健', body: '手洗い' } }).id;
    const b = g.api('records.save', { docType: 'custom', facilityId: f1, templateId: tpl.id, content: { subject: '12月の保健2', body: 'うがい' } }).id;
    patchRecord(b, { conflictOf: a });
    const c = counts('staff');
    const k = 'custom:' + tpl.id;
    assert(c.mine.types[k], JSON.stringify(Object.keys(c.mine.types)));
    assert.strictEqual(c.mine.types[k].n60, 1, '別保存を数えた');
    assert.strictEqual(c.mine.types[k].drafts, 2, '別保存の下書きも、続きを書くものとして数える');
    assert(!c.mine.types.custom, '書式つきの記録を「その他の書類」に数えた');
  });

  test('作れる書類（counts.make）：保育者は担当クラスの書類を作れ、担当クラスのない看護師はクラスの書類が灰色になる', () => {
    fresh();
    let m = counts('staff').make;
    assert.deepStrictEqual(m.types, {}, JSON.stringify(m));
    assert.strictEqual(m.hq, '');
    m = counts('staffNurse').make;
    ['diary', 'weekly', 'monthly'].forEach(k => assert.strictEqual(m.types[k], 'クラスの書類は、担当クラスがある人が作ります', k));
    ['incident', 'notice', 'newsletter', 'event', 'minutes', 'custom'].forEach(k => assert(!m.types[k], k + ' が灰色'));
    // すべてのクラスの人（フリー・延長保育）は作れる
    assert.deepStrictEqual(counts('staffAll').make.types, {});
    // クラスで見る独自の書式は、看護師には灰色。園全体の独自の書式は作れる
    g.as(USERS.leader);
    const cls = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: 'クラスの記録', fields: [] } });
    const fac = g.api('templates.save', { template: { docType: 'custom', facilityId: f1, name: '保健日誌', fields: [] } });
    C().Db.reset(); C().Db.update('templates', cls.id, { view: 'class' }); C().Db.reset();
    m = counts('staffNurse').make;
    assert.strictEqual(m.templates[cls.id], 'クラスの書類は、担当クラスがある人が作ります');
    assert(!m.templates[fac.id], '園全体の書式が灰色');
    // ほかの園の人には、その園の書式は出ない（灰色にもしない）
    m = counts('staff2').make;
    assert(!(cls.id in m.templates) && !(fac.id in m.templates));
  });

  test('作れる書類（counts.make）：本部は hqEdit がオフなら園の書類が灰色、本部の書類は作れる。IT担当の管理者は担当範囲なし', () => {
    fresh();
    let m = counts('hq').make;
    Object.keys(C().DOC_TYPES).forEach(k => assert.strictEqual(m.types[k], '本部の方は、園の書類は見ることだけできます', k));
    assert.strictEqual(m.hq, '', '本部の書類が作れない');
    // 担当1園の本部（ALL を持たない）は、本部の書類も作れない
    m = counts('hqF1').make;
    assert.strictEqual(m.hq, '記録を扱う担当範囲がありません');
    // 設定で「本部・経営の人が園の記録を直せる」にすると、園の書類も作れる
    g.as(USERS.admin);
    g.api('settings.save', { values: { hqEdit: 'TRUE' } });
    m = counts('hq').make;
    assert.deepStrictEqual(m.types, {});
    g.as(USERS.admin);
    g.api('settings.save', { values: { hqEdit: 'FALSE' } });
    // IT担当だけの管理者（担当範囲が空欄）：すべて灰色で、理由は「記録を扱う担当範囲がありません」
    m = counts('itAdmin').make;
    Object.keys(C().DOC_TYPES).forEach(k => assert.strictEqual(m.types[k], '記録を扱う担当範囲がありません', k));
    assert.strictEqual(m.hq, '記録を扱う担当範囲がありません');
    // 担当範囲が「すべて」の管理者は、園の書類も本部の書類も作れる
    m = counts('admin').make;
    assert.deepStrictEqual(m.types, {});
    assert.strictEqual(m.hq, '');
    // 園長・主任は本部の書類の行を持たない（灰色にもしない）
    assert.strictEqual(counts('director').make.hq, '');
  });

  test('作れる書類（counts.make）：Access.canCreate がどこにも作れないと言う書類は灰色（WS-B の決まりに合わせる）', () => {
    fresh();
    const A = C().Access, orig = A.canCreate;
    A.canCreate = function (ctx, fid, docType, classId) { return docType !== 'event' && orig.call(A, ctx, fid, docType, classId); };
    try {
      const m = counts('staff').make;
      assert.strictEqual(m.types.event, 'この書類は、あなたの役割では作れません');
      assert(!m.types.diary);
    } finally { A.canCreate = orig; }
    // 決まりが例外を投げても、件数は返す（その書類は灰色）
    A.canCreate = function () { throw new Error('boom'); };
    try {
      const c = counts('staff');
      assert(c.make.types.diary && typeof c.review === 'number');
    } finally { A.canCreate = orig; }
  });

  test('作れる書類（counts.make）：決まりは Access だけ（boot.user.access と同じ）。v6 への更新の前の、担当範囲が空欄の管理者も作れる', () => {
    fresh();
    // どの人でも、灰色のカードと Access.summary（boot.user.access）が同じことを言う（「書類をつくる」と保存の断りがずれない）
    Object.keys(USERS).forEach(who => {
      g.as(USERS[who]);
      let b;
      try { b = g.api('boot', {}); } catch (e) { return; } // 止めた人・申請中の人は開けない
      const acc = (b.user || {}).access;
      const m = (b.counts || {}).make;
      if (!acc || !m) return;
      const facs = acc.recordScope.filter(id => id !== 'ALL');
      const allGrey = Object.keys(C().DOC_TYPES).every(k => !!m.types[k]);
      if (!facs.length || acc.hqReadOnly) assert(allGrey, who + '：園の書類を作れないのに、作れるカードがある');
      if (['hq', 'admin'].indexOf(b.user.role) >= 0) assert.strictEqual(m.hq === '', acc.corpTypes.length > 0, who + '：本部の書類のカードと corpTypes がちがう');
    });
    // v6 への更新の前は、担当範囲が空欄の管理者もすべての園の記録を扱う（Auth の legacyAll）。カードも作れる（保存も通る）
    // （v6 の画面で「担当する園なし」にした管理者は「なし」と書かれるので、ここでは前の版のままの空欄の行を作る）
    const keep = g.state.props.MIGRATED_V6;
    C().Db.reset();
    const keepScope = C().Db.get('users', USERS.itAdmin).scope;
    C().Db.update('users', USERS.itAdmin, { scope: '' }); C().Db.reset(); C().Auth.reset();
    delete g.state.props.MIGRATED_V6;
    try {
      const m = counts('itAdmin').make;
      assert.deepStrictEqual(m.types, {}, JSON.stringify(m));
      assert.strictEqual(m.hq, '');
      assert(g.api('records.save', { docType: 'notice', facilityId: f1, content: t.fullContent('notice', { date: today() }) }).id, '保存できない');
    } finally {
      g.state.props.MIGRATED_V6 = keep;
      C().Db.reset(); C().Db.update('users', USERS.itAdmin, { scope: keepScope }); C().Db.reset(); C().Auth.reset();
    }
  });

  test('時計：ホームの件数にサーバーの今日と時刻（長く開いた画面の日付の変わり目のため）', () => {
    g.state.now = '2026-12-07T09:00:00+09:00';
    try {
      const c = counts('staff');
      assert.strictEqual(c.today, '2026-12-07');
      assert.strictEqual(new Date(c.nowMs).toISOString(), '2026-12-07T00:00:00.000Z');
    } finally { g.state.now = null; }
  });

  test('時計（道具）：g.state.now でサーバーの今日が変わる', () => {
    g.state.now = '2026-12-07T09:00:00+09:00';
    try {
      assert.strictEqual(g.context.U.today(), '2026-12-07');
      g.as(USERS.staff);
      const b = g.api('boot', {});
      assert.strictEqual(new Date(b.nowMs).toISOString(), '2026-12-07T00:00:00.000Z');
      assert.strictEqual(b.counts.today, '2026-12-07');
    } finally { g.state.now = null; }
  });

  /* ---------- 新しい版・古い画面（spec 5.7・N4） ---------- */

  test('新しい版：どの返事にもサーバーの版（v）。知らない操作（古い画面がなくなった操作を呼んだ）は OLD_CLIENT で「新しい版になりました」', () => {
    fresh();
    g.as(USERS.staff);
    const ver = C().APP_VERSION;
    const ok = JSON.parse(C().api('home.counts', {}));
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.v, ver, 'うまくいった返事に版がない');
    const old = JSON.parse(C().api('records.oldAction', { id: 'x' }));
    assert.strictEqual(old.ok, false);
    assert.strictEqual(old.code, 'OLD_CLIENT');
    assert.strictEqual(old.error, '新しい版になりました。保存してから『開き直す』を押してください。');
    assert.strictEqual(old.v, ver, 'エラーの返事に版がない');
    assert.deepStrictEqual(old.detail, { action: 'records.oldAction' });
    // 画面が時間切れのあとに読み直す操作・同じ書類を探す操作は、更新中も使える（読むだけ）
    ['records.get', 'records.find', 'home.counts', 'boot', 'handover.list'].forEach(a => assert(C().MAINTENANCE_OPEN.indexOf(a) >= 0, a + ' が更新中に使えない'));
  });

  test('更新中：保存は MAINTENANCE（進み具合 {done, total} つき）で断られ、何も書かれない。開いたときの boot にも進み具合', () => {
    fresh();
    g.as(USERS.staff);
    // 更新中の印は、サーバーがキャッシュに少し覚えることがある（WS-B）。テストではキャッシュも消してから
    const dropCache = () => { Object.keys(g.state.cache.script || {}).filter(k => /^maintenance/.test(k)).forEach(k => { delete g.state.cache.script[k]; }); };
    g.state.props.MAINTENANCE = JSON.stringify({ since: C().U.now(), by: USERS.admin, step: 'records', label: 'v6への更新', job: 'migrate', done: 120, total: 400 });
    dropCache();
    try {
      const before = C().Db.all('records').length;
      const res = JSON.parse(C().api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: { situation: '更新中に書いた' }, saveId: 'sv-maint-0001' }));
      assert.strictEqual(res.code, 'MAINTENANCE');
      assert.deepStrictEqual(res.detail, { done: 120, total: 400 });
      C().Db.reset();
      assert.strictEqual(C().Db.all('records').length, before, '更新中なのに記録ができた');
      const b = g.api('boot', {});
      assert(b.maintenance && b.maintenance.done === 120 && b.maintenance.total === 400, '開いたときに進み具合がない: ' + JSON.stringify(b.maintenance));
      assert(!('by' in b.maintenance), '更新した人のメールアドレスが画面に出る');
      assert(typeof b.nowMs === 'number' && b.nowMs > 0, 'boot に nowMs がない');
    } finally { delete g.state.props.MAINTENANCE; dropCache(); }
  });

  test('更新中の確かめ（app.status）：進み具合と時刻だけを返す軽い読み取り。boot よりずっと少なく読み、更新中も使える', () => {
    fresh();
    g.as(USERS.staff);
    const dropCache = () => { Object.keys(g.state.cache.script || {}).filter(k => /^maintenance/.test(k)).forEach(k => { delete g.state.cache.script[k]; }); };
    // 更新中でないとき：maintenance は null
    const idle = g.api('app.status', {});
    assert.strictEqual(idle.maintenance, null);
    assert(typeof idle.nowMs === 'number' && idle.nowMs > 0);
    assert(C().MAINTENANCE_OPEN.indexOf('app.status') >= 0, 'app.status が更新中に使えない');
    g.state.props.MAINTENANCE = JSON.stringify({ since: C().U.now(), by: USERS.admin, step: 'records', label: 'v6への更新', job: 'migrate', done: 30, total: 120 });
    dropCache();
    try {
      g.resetIo();
      const st = g.api('app.status', {});
      const light = g.state.io.cellsRead;
      assert.deepStrictEqual(Object.keys(st).sort(), ['maintenance', 'nowMs']);
      assert(st.maintenance && st.maintenance.done === 30 && st.maintenance.total === 120, JSON.stringify(st));
      assert(!('by' in st.maintenance), '更新した人のメールアドレスが画面に出る');
      g.resetIo();
      g.api('boot', {});
      const heavy = g.state.io.cellsRead;
      // 1分ごとにたくさんの端末が呼ぶので、boot より読むものが少ないこと（職員の表を読むだけ）
      assert(light * 3 < heavy, 'app.status が軽くない: ' + light + ' / boot ' + heavy);
      // 登録のない人には返さない（ほかの操作と同じ入口 Auth.context を通る）
      g.as('nobody-app-status@example-hoiku.jp');
      assert(['STOPPED', 'NOT_REGISTERED', 'PENDING'].indexOf(tryCode(() => g.api('app.status', {}))) >= 0, '登録のない人に返した');
    } finally { delete g.state.props.MAINTENANCE; dropCache(); }
  });

  test('職員の手続きのお知らせ：共有していたファイルがない人を止めても「0件の共有を外しました」と言わない', () => {
    fresh();
    g.as(USERS.admin);
    const email = 'no-shares-' + Date.now().toString(36) + '@example-hoiku.jp';
    g.api('master.user', { item: { email, name: '共有 なし', role: 'staff', facilityId: f1, classIds: usagi } });
    const res = g.api('master.transition', { email, kind: 'stop', note: 'テスト' });
    assert.strictEqual(res.revoked, 0);
    assert.strictEqual(res.toast, '利用を止めました。この人に共有していたファイルはありませんでした。');
    assert(!/0件の共有を外しました/.test(res.toast), res.toast);
  });

  /* ---------- こまったこと・ほしいこと（feedback.*：サーバーは WS-B。spec V8・N6） ---------- */

  test('こまったこと・ほしいこと：送った声は、画面の場所つきで本部・管理者の一覧に出る（サーバーは WS-B）', () => {
    fresh();
    g.as(USERS.staff);
    const sent = { text: '日誌の出欠を毎日書くのが手間です', route: '/make/diary', device: 'iPhone・390px' };
    // WS-B を取りこんだので、意見の保存は使える（spec 7.6 の D × B）
    assert.notStrictEqual(tryCode(() => g.api('feedback.add', sent)), 'NOT_READY', 'feedback.add が NOT_READY のまま');
    // 空の文は断る（WS-B。中身は dev/tests/shares.test.js）
    throwsCode(() => g.api('feedback.add', {}), 'ERROR');
    // 保育者は一覧を見られない
    throwsCode(() => g.api('feedback.list', {}), 'FORBIDDEN');
    g.as(USERS.admin);
    const res = g.api('feedback.list', {});
    const items = Array.isArray(res) ? res : (res.items || []);
    const it = items.find(x => x.text === sent.text);
    assert(it, '一覧に出ない: ' + JSON.stringify(res).slice(0, 300));
    assert.strictEqual(it.route, '/make/diary');
    // 場所を送らないとき（チェックを外したとき）は route が空
    g.as(USERS.staff);
    g.api('feedback.add', { text: '場所なし', route: '', device: 'PC' });
    g.as(USERS.admin);
    const r2 = g.api('feedback.list', {});
    const it2 = (Array.isArray(r2) ? r2 : (r2.items || [])).find(x => x.text === '場所なし');
    assert(it2 && !it2.route, '場所を送っていないのに route がある');
  });

  test('引き継ぎ（handover.list）：画面が使う形（サーバーは WS-B。まだのサーバーでは、画面は「まだありません」を出す）', () => {
    fresh();
    g.as(USERS.staff);
    // WS-B を取りこんだので、引き継ぎのサーバーは使える（spec 7.6 の D × B）
    assert.notStrictEqual(tryCode(() => g.api('handover.list', {})), 'NOT_READY', 'handover.list が NOT_READY のまま');
    const h = g.api('handover.list', {});
    assert(Array.isArray(h.items), '引き継ぎの形: ' + JSON.stringify(h).slice(0, 200));
    assert('prevDay' in h);
    h.items.forEach(x => ['classId', 'className', 'date', 'text', 'by', 'at', 'kind'].forEach(k => assert(k in x, k + ' がない')));
    void f2;
  });
};
