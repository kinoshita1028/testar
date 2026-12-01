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

  /** 書類の枠の日付（週案は週のはじめの月曜、月案は月の1日）。日付でなければ '' */
  function slotDate(docType, date) {
    var d = U.str(date).trim();
    if (/^\d{4}-\d{2}$/.test(d)) d += '-01';
    d = d.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
    if (docType === 'weekly') return U.weekStart(d);
    if (docType === 'monthly') return d.slice(0, 7) + '-01';
    return d;
  }

  /**
   * 同じ書類（種類・クラス・日付）の元の記録を探す → { match } か、見つからないときは {}。
   * 見られない記録・削除した記録・別保存は「ない」のと同じ（あるかどうかを探られないように。spec 1.2）。
   * 記録はまるごと読まない：書類の枠（slotKey）の列を TextFinder で探し、なければ日付の列で探す
   * （v6 の保存より前に作られて、まだ枠が入っていない行のため。どちらも当たった行のまわりだけを読む）
   */
  function find(p, ctx) {
    p = p || {};
    var docType = U.str(p.docType);
    var classId = U.str(p.classId).trim();
    if (SLOT_TYPES.indexOf(docType) < 0 || !classId) return {};
    var date = slotDate(docType, p.date);
    if (!date) return {};
    var ok = function (r) {
      return !!r && r.docType === docType && r.classId === classId && !r.deleted && !r.conflictOf &&
        slotDate(docType, r.date) === date && Access.canView(ctx, r);
    };
    var key = RecordSave.slotKey({ docType: docType, classId: classId, date: date });
    var hits = key ? Db.whereEquals('records', 'slotKey', key).filter(ok) : [];
    if (!hits.length) hits = Db.whereEquals('records', 'date', date).filter(ok);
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

  /** 職員の行（担当範囲 scope を見るため）。職員のシートは小さく、1回の呼び出しの中では読み直さない */
  function userRow(ctx) {
    return Db.all('users').filter(function (u) { return U.str(u.email).toLowerCase() === ctx.email; })[0] || {};
  }

  /**
   * 記録を作れる園（本部 ALL は入れない）。担当範囲（scope）が空欄の管理者は、記録を扱わない（IT担当だけの管理者。spec 1.2）。
   * WS-B の ctx.recordScope と同じ決まりを、職員の行からも確かめる（どちらの版のサーバーでも、灰色のカードが同じになるように）
   */
  function recordFacilities(ctx) {
    var list = (ctx.recordScope || ctx.facilities || []).filter(function (id) { return id && id !== 'ALL' && ctx.facilities.indexOf(id) >= 0; });
    if (ctx.role === 'admin' && !U.str(userRow(ctx).scope).trim()) return [];
    return list;
  }

  /** 本部の書類（facilityId: ALL）を作れるか：本部・管理者で、担当範囲が「すべて」か ALL を含む（spec 1.2） */
  function hqPlace(ctx) {
    if (ctx.role !== 'hq' && ctx.role !== 'admin') return false;
    if ((ctx.recordScope || []).indexOf('ALL') >= 0) return true;
    var s = U.str(userRow(ctx).scope).trim();
    return s === '*' || s === 'すべて' || U.list(s).indexOf('ALL') >= 0;
  }

  /** Access.canCreate（WS-B の決まり）で、どこかの園・クラスに作れるか。決まりが例外を投げたら「作れない」 */
  function createsSomewhere(ctx, facs, docType, view, onlyFacility) {
    if (typeof Access === 'undefined' || typeof Access.canCreate !== 'function') return true;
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
   *  - 本部の人（hqEdit がオフ）：園の書類は「本部の方は、園の書類は見ることだけできます」
   *  - 担当範囲のない管理者・本部：「記録を扱う担当範囲がありません」
   *  - 担当クラスのない保育者（看護師・栄養士・事務など）：クラスの書類は「クラスの書類は、担当クラスがある人が作ります」
   *  - そのほか Access.canCreate がどこにも作れないと言うもの：「この書類は、あなたの役割では作れません」
   * 本部の書類（ALL）は hqEdit に関係なく、本部・管理者で担当範囲に ALL がある人が作れる（hq が '' のとき）
   */
  function makeBlocks(ctx) {
    var out = { types: {}, templates: {}, hq: '' };
    var facs = recordFacilities(ctx);
    var facilityWhy = !facs.length ? WHY.noScope : (ctx.role === 'hq' && !Settings.bool('hqEdit') ? WHY.hqReadOnly : '');
    var noClass = ctx.role === 'staff' && !(ctx.classIds || []).length;
    var why = function (docType, view, onlyFacility) {
      if (facilityWhy) return facilityWhy;
      if (onlyFacility && onlyFacility !== 'ALL' && facs.indexOf(onlyFacility) < 0) return WHY.noScope;
      if (noClass && view === 'class') return WHY.noClass;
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
    if ((ctx.role === 'hq' || ctx.role === 'admin') && !hqPlace(ctx)) out.hq = WHY.noScope;
    return out;
  }

  return { find: find, mineCounts: mineCounts, makeBlocks: makeBlocks, slotDate: slotDate, WHY: WHY };
})();

var GS_V_RecordFind = '6.0.0';
