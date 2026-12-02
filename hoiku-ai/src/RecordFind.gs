/**
 * ほいくAI — 記録を探す（同じ日・同じクラスの書類がもうあるか）と、自分の書類の件数・作れる書類
 *
 * v6 で新しく分けたファイルです（WS-D）。
 *  - find：「もう同じ書類がありますよ」の案内（records.find・spec N3）。見られる元の記録だけを返す
 *  - mineCounts：ホームの件数のうち、自分の書類の分（「書類をつくる」のよく作る書類・下書き・前回の日付）と、
 *    作れない書類とその理由（「書類をつくる」で灰色にするカード・spec 1.5）、サーバーの今日と時刻（spec 5.7）
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordFind = (function () {

  /** 書類の枠で探す種類（1つのクラスの1日・1週・1か月に、元の記録は1つ。RecordSave.slotKey と同じ） */
  var SLOT_TYPES = ['diary', 'weekly', 'monthly'];

  /** 「書類をつくる」で灰色にしたカードに出す理由（spec 1.5） */
  var WHY = {
    hqReadOnly: '本部の方は、園の書類は見ることだけできます',
    noScope: '記録を扱う担当範囲がありません',
    noClass: 'クラスの書類は、担当クラスがある人が作ります',
    other: 'この書類は、あなたの役割では作れません'
  };

  /** よく作る書類を数える日数 */
  var TOP_DAYS = 60;

  /**
   * 書類の枠の日付（週案は週のはじめの日、月案は月の1日）。日付でなければ ''。
   * 決まりは WS-E の RecordSave.slotDate だけ（週案の週のはじめの曜日は書式の日ごとの表の1行目。anchor を省くと月曜）
   */
  function slotDate(docType, date, anchor) {
    return RecordSave.slotDate(docType, date, anchor);
  }

  /**
   * 同じ書類（種類・クラス・日付）の元の記録を探す → { match } か、見つからないときは {}。
   * 見られない記録・削除した記録・別保存は「ない」のと同じ（あるかどうかを探られないように。spec 1.2）。
   * 書類の枠は保存と同じ決まり（WS-E の RecordSave.slotKey。週案はそのクラスの園の書式（p.templateId があればその書式）の
   * 週のはじめの曜日から。日曜はじまりの書式でも、保存のときの「同じ日の書類」と同じ週で探す）。
   * 記録はまるごと読まない：書類の枠（slotKey）の列を TextFinder で探し、なければ日付の列で探す
   * （v6 の保存より前に作られて、まだ枠が入っていない行のため。どちらも当たった行のまわりだけを読む）
   */
  function find(p, ctx) {
    p = p || {};
    var docType = U.str(p.docType);
    var classId = U.str(p.classId).trim();
    if (SLOT_TYPES.indexOf(docType) < 0 || !classId) return {};
    var cls = Db.all('classes').filter(function (c) { return c.id === classId; })[0];
    if (!cls) return {};
    var facilityId = U.str(p.facilityId) || (cls ? U.str(cls.facilityId) : '');
    var key = RecordSave.slotKey({ docType: docType, classId: classId, date: p.date, facilityId: facilityId, templateId: U.str(p.templateId) });
    if (!key) return {};
    // 記録の行の枠（v6 の保存のあとは行の slotKey。前の行は記録の日付・クラスから。RecordSave.storedSlot）
    var ok = function (r) {
      return !!r && r.docType === docType && r.classId === classId && !r.deleted && !r.conflictOf &&
        RecordSave.storedSlot(r) === key && Access.canView(ctx, r);
    };
    var hits = Db.whereEquals('records', 'slotKey', key).filter(ok);
    if (!hits.length) hits = Db.whereEquals('records', 'date', key.split('|')[2]).filter(ok);
    if (!hits.length) return {};
    // 前の版で同じ枠に2つできていたときは、先に作られたほうが元の記録
    hits.sort(function (a, b) { return U.str(a.createdAt) < U.str(b.createdAt) ? -1 : U.str(a.createdAt) > U.str(b.createdAt) ? 1 : 0; });
    var r = hits[0];
    return {
      match: {
        id: r.id, docType: r.docType, facilityId: r.facilityId, classId: r.classId, className: RecordRead.className(r.classId),
        date: r.date, title: r.title, status: r.status,
        // 「先生 二郎さんがもう作っています」：共有アカウントで書いたときは記入者の名前
        byName: U.str(r.writerName).trim() || r.createdByName || '',
        mine: r.createdBy === ctx.email, updatedAt: r.updatedAt || ''
      }
    };
  }

  /** 自分の書類の数え方のキー：独自の書式（その他の書類）は書式ごと（「custom:書式ID」）、ほかは書類の種類 */
  function keyOf(r) {
    var tid = U.str(r.templateId);
    if (r.docType === 'custom' && tid && tid.indexOf('builtin-') !== 0) return 'custom:' + tid;
    return r.docType;
  }

  /**
   * ホームの件数のうち、自分の書類のもの。rows は RecordRead.countRows の結果（見られる・削除していない記録）
   * → { drafts, returned, mySubmittedThisMonth,
   *     mine: { days: 60, types: { 'diary' | 'custom:書式ID': { n60, last, drafts } }, top: [キー（よく作る順に4つまで）] },
   *     make: { types: { 書類の種類: 理由 }, templates: { 書式ID: 理由 }, hq: 理由 }（作れないものだけ。hq は '' なら作れる）,
   *     today, nowMs }
   */
  function mineCounts(ctx, rows) {
    var month = U.month();
    var today = U.today();
    var since = U.addDays(today, -TOP_DAYS);
    // 今月、自分が提出した記録の数（ホームの「がんばりシール」用。自分の分だけで、ほかの人とは比べない）
    var res = { drafts: 0, returned: 0, mySubmittedThisMonth: 0 };
    var types = {};
    rows.forEach(function (r) {
      if (r.createdBy !== ctx.email) return;
      var waiting = STATUS_WAITING.indexOf(r.status) >= 0;
      if ((waiting || r.status === 'approved') &&
        String(r.submittedAt || (waiting ? r.updatedAt : '') || '').slice(0, 7) === month) res.mySubmittedThisMonth++;
      if (r.status === 'draft') res.drafts++;
      if (r.status === 'returned') res.returned++;
      var k = keyOf(r);
      var e = types[k] || (types[k] = { n60: 0, last: '', drafts: 0 });
      if (r.status === 'draft') e.drafts++;
      // 別保存は「作った書類」に数えない（見くらべて元の記録に反映するもの）
      if (r.conflictOf) return;
      if (U.str(r.createdAt).slice(0, 10) >= since) e.n60++;
      var d = U.str(r.date).slice(0, 10);
      if (d > e.last) e.last = d;
    });
    var top = Object.keys(types).filter(function (k) { return types[k].n60 > 0; }).sort(function (a, b) {
      if (types[a].n60 !== types[b].n60) return types[b].n60 - types[a].n60;
      return types[a].last < types[b].last ? 1 : types[a].last > types[b].last ? -1 : 0;
    }).slice(0, 4);
    res.mine = { days: TOP_DAYS, types: types, top: top };
    res.make = makeBlocks(ctx);
    // サーバーの今日と時刻（長く開いたままの画面が、日付の変わり目と時計のずれに気づくため。spec 5.7）
    res.today = today;
    res.nowMs = Date.now();
    return res;
  }

  /** Access.canCreate（WS-B の決まり）で、どこかの園・クラスに作れるか。決まりが例外を投げたら「作れない」 */
  function createsSomewhere(ctx, facs, docType, view, onlyFacility) {
    var classes = null;
    return facs.some(function (fid) {
      if (onlyFacility && onlyFacility !== 'ALL' && fid !== onlyFacility) return false;
      try {
        if (view !== 'class') return !!Access.canCreate(ctx, fid, docType, '');
        classes = classes || Db.all('classes').filter(function (c) { return !c.deleted && c.active !== false; });
        return classes.some(function (c) {
          if (c.facilityId !== fid) return false;
          try { return !!Access.canCreate(ctx, fid, docType, c.id); } catch (e) { return false; }
        });
      } catch (e) { return false; }
    });
  }

  /**
   * 「書類をつくる」で灰色にする書類とその理由（spec 1.5）。作れるものは入れない。
   * 決まりは WS-B の Access だけから読む（Access.summary＝boot.user.access と、保存と同じ Access.canCreate）。
   * ここで担当範囲を読み直さないので、灰色のカードと保存の断りがずれない（v6 の更新の前の、担当範囲が空欄の管理者も同じ）。
   *  - 記録を扱う園がない（担当範囲のない管理者・本部、本部の書類だけの本部）：「記録を扱う担当範囲がありません」
   *  - 本部の人（hqEdit がオフ）：園の書類は「本部の方は、園の書類は見ることだけできます」
   *  - 担当クラスのない保育者（看護師・栄養士・事務など）：クラスの書類は「クラスの書類は、担当クラスがある人が作ります」
   *  - そのほか Access.canCreate がどこにも作れないと言うもの：「この書類は、あなたの役割では作れません」
   * 本部の書類（ALL）は hqEdit に関係なく、Access.summary の corpTypes がある人（本部・管理者で担当範囲に ALL）が作れる（hq が '' のとき）
   */
  function makeBlocks(ctx) {
    var out = { types: {}, templates: {}, hq: '' };
    var acc = Access.summary(ctx);
    var facs = acc.recordScope.filter(function (id) { return id && id !== 'ALL'; });
    var facilityWhy = !facs.length ? WHY.noScope : (acc.hqReadOnly ? WHY.hqReadOnly : '');
    var why = function (docType, view, onlyFacility) {
      if (facilityWhy) return facilityWhy;
      if (onlyFacility && onlyFacility !== 'ALL' && facs.indexOf(onlyFacility) < 0) return WHY.noScope;
      if (acc.noClass && view === 'class') return WHY.noClass;
      return createsSomewhere(ctx, facs, docType, view, onlyFacility) ? '' : WHY.other;
    };
    Object.keys(DOC_TYPES).forEach(function (k) {
      var w = why(k, Access.typeView(k));
      if (w) out.types[k] = w;
    });
    Templates.visible(ctx).forEach(function (t) {
      if (t.docType !== 'custom' || t.conflictOf) return;
      var w = why('custom', Access.typeView('custom', t), t.facilityId);
      if (w) out.templates[t.id] = w;
    });
    if ((ctx.role === 'hq' || ctx.role === 'admin') && !acc.corpTypes.length) out.hq = WHY.noScope;
    return out;
  }

  return { find: find, mineCounts: mineCounts, makeBlocks: makeBlocks, slotDate: slotDate, WHY: WHY };
})();

var GS_V_RecordFind = '6.0.0';
