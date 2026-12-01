/**
 * ほいくAI — 記録を読む（一覧・1件・AIに渡す参考資料の候補・ホームの件数のもと）
 *
 * v6 で Records.gs から移しました（中身は今までと同じ）。記録を読むときは、かならず Access で見られるものだけにします。
 * 担当クラスでの絞り込み・今日の引き継ぎなどは WS-B が入れます（spec 1.2・V2）。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordRead = (function () {

  function slim(r) {
    return {
      id: r.id, facilityId: r.facilityId, classId: r.classId, docType: r.docType, templateId: r.templateId,
      // 確認の記録（approvals）はメールアドレスを含むので画面に送らない。確認印は Approval.listStamps（記録の行の値だけ。WS-A）
      date: r.date, title: r.title, summary: r.summary, status: r.status, stamps: Approval.listStamps(r), approvedBy: U.str(r.approvedBy),
      stage: U.str(r.stage), openChecks: Number(r.openChecks) || 0, pendingCount: Number(r.pendingCount) || 0,
      createdBy: r.createdBy, createdByName: r.createdByName, createdAt: r.createdAt, submittedAt: r.submittedAt || '',
      updatedAt: r.updatedAt, deleted: !!r.deleted, hasDoc: !!r.docUrl, hasPdf: !!r.pdfUrl,
      facets: r.facets || {}, version: Number(r.version) || 1, conflictOf: r.conflictOf || ''
    };
  }

  function className(id) {
    if (!id) return '';
    var c = Db.all('classes').filter(function (x) { return x.id === id; })[0];
    return c ? c.name : '';
  }

  function list(p, ctx) {
    var rows = Access.filter(ctx, Db.all('records'));
    rows = rows.filter(function (r) { return p.deleted ? r.deleted : !r.deleted; });
    if (p.docType) rows = rows.filter(function (r) { return r.docType === p.docType; });
    if (p.facilityId) rows = rows.filter(function (r) { return r.facilityId === p.facilityId; });
    if (p.classId) rows = rows.filter(function (r) { return r.classId === p.classId; });
    if (p.status) rows = rows.filter(function (r) { return r.status === p.status; });
    if (p.mine) rows = rows.filter(function (r) { return r.createdBy === ctx.email; });
    if (p.from) rows = rows.filter(function (r) { return r.date >= p.from; });
    if (p.to) rows = rows.filter(function (r) { return r.date <= p.to; });
    if (p.q) {
      var q = U.str(p.q).trim().toLowerCase();
      var hit = {};
      Db.search('bodies', p.q, 'content').forEach(function (id) { hit[id] = true; });
      rows = rows.filter(function (r) {
        return hit[r.id] || U.str(r.title).toLowerCase().indexOf(q) >= 0 || U.str(r.summary).toLowerCase().indexOf(q) >= 0 ||
          U.str(r.createdByName).toLowerCase().indexOf(q) >= 0;
      });
    }
    rows.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.updatedAt < b.updatedAt ? 1 : -1;
    });
    var total = rows.length;
    return { total: total, items: rows.slice(0, p.limit || 200).map(slim) };
  }

  /** 1件を開く：見られなければ「見つからない」。画面に出す情報は RecordLife.decorate が組み立てる */
  function get(p, ctx) {
    var r = Access.assertView(ctx, Db.get('records', p.id));
    var body = Db.get('bodies', p.id);
    return RecordLife.decorate(ctx, r, body);
  }

  /** AIに渡す参考資料の候補（前の日の日誌、先週の日誌など） */
  function suggestRefs(p, ctx) {
    var facilityId = p.facilityId || ctx.facilityId;
    Auth.assertFacility(ctx, facilityId);
    var date = p.date || U.today();
    // 「別保存」は同じ日の記録が2つあるのと同じなので、参考の候補には元の記録だけを出す
    var all = Access.filter(ctx, Db.all('records')).filter(function (r) { return !r.deleted && !r.conflictOf && r.facilityId === facilityId && r.id !== p.excludeId; });
    var same = function (type) { return all.filter(function (r) { return r.docType === type && (!p.classId || r.classId === p.classId); }); };
    var before = function (list, d) { return list.filter(function (r) { return r.date < d; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }); };
    var range = function (list, from, to) { return list.filter(function (r) { return r.date >= from && r.date <= to; }); };
    var out = [];
    var ws = U.weekStart(date);
    var monthStart = date.slice(0, 7) + '-01';
    switch (p.docType) {
      case 'diary':
        var prev = before(same('diary'), date)[0];
        if (prev) out.push({ kind: 'record', ids: [prev.id], label: '前回の日誌（' + U.md(prev.date) + '）', checked: true });
        var wk = before(same('weekly'), U.addDays(date, 1))[0];
        if (wk && wk.date >= U.addDays(ws, -6)) out.push({ kind: 'record', ids: [wk.id], label: '週案（' + U.md(wk.date) + '〜）', checked: true });
        break;
      case 'weekly':
        var lastWeek = range(same('diary'), U.addDays(ws, -7), U.addDays(ws, -1));
        if (lastWeek.length) out.push({ kind: 'record', ids: lastWeek.map(function (r) { return r.id; }), label: '先週の日誌（' + lastWeek.length + '件）', checked: true });
        var pw = before(same('weekly'), ws)[0];
        if (pw) out.push({ kind: 'record', ids: [pw.id], label: '前回の週案（' + U.md(pw.date) + '〜）', checked: true });
        var mo = before(same('monthly'), U.addDays(ws, 7))[0];
        if (mo) out.push({ kind: 'record', ids: [mo.id], label: '月案（' + mo.title + '）', checked: true });
        break;
      case 'monthly':
        var pm = before(same('monthly'), monthStart)[0];
        if (pm) out.push({ kind: 'record', ids: [pm.id], label: '前月の月案', checked: true });
        var lmFrom = U.addDays(monthStart, -1).slice(0, 7) + '-01';
        var wks = range(same('weekly'), lmFrom, U.addDays(monthStart, -1));
        if (wks.length) out.push({ kind: 'record', ids: wks.map(function (r) { return r.id; }), label: '前月の週案（' + wks.length + '件）', checked: true });
        break;
      case 'newsletter':
        var mFrom = U.addDays(monthStart, -1).slice(0, 7) + '-01';
        var diaries = range(all.filter(function (r) { return r.docType === 'diary'; }), mFrom, date);
        if (diaries.length) out.push({ kind: 'record', ids: diaries.slice(-60).map(function (r) { return r.id; }), label: '先月からの各クラスの日誌（' + diaries.length + '件）', checked: true });
        var nl = before(all.filter(function (r) { return r.docType === 'newsletter'; }), date)[0];
        if (nl) out.push({ kind: 'record', ids: [nl.id], label: '前回の園だより（' + nl.title + '）', checked: false });
        var evs = range(all.filter(function (r) { return r.docType === 'event'; }), monthStart, U.addDays(monthStart, 45));
        if (evs.length) out.push({ kind: 'record', ids: evs.map(function (r) { return r.id; }), label: '近い行事の計画（' + evs.length + '件）', checked: true });
        break;
      case 'event':
        var pe = before(all.filter(function (r) { return r.docType === 'event'; }), date).slice(0, 1);
        if (pe.length) out.push({ kind: 'record', ids: [pe[0].id], label: '前回の行事計画（' + pe[0].title + '）', checked: false });
        break;
      case 'minutes':
        var pmn = before(all.filter(function (r) { return r.docType === 'minutes'; }), date)[0];
        if (pmn) out.push({ kind: 'record', ids: [pmn.id], label: '前回の記録（' + pmn.title + '）', checked: false });
        break;
    }
    // 園の資料（方針・年間計画など）
    Db.all('materials').filter(function (m) {
      return !m.deleted && (m.facilityId === facilityId || m.facilityId === 'ALL') && /方針|年間|計画|行事/.test(m.category + m.title);
    }).slice(0, 4).forEach(function (m) {
      out.push({ kind: 'material', ids: [m.id], label: '資料：' + m.title, checked: p.docType === 'newsletter' || p.docType === 'monthly' || p.docType === 'event' });
    });
    return out;
  }

  /**
   * 記録をAIに渡すための文章にする → { text, dropped }
   * refs：記録IDの一覧。見られない・見つからない記録は入れずに、その数を dropped で返す（利用記録に残すため）
   */
  function asText(ctx, refs, maxEach) {
    var ids = refs || [];
    var recs = Db.getMany('records', ids);
    var bodies = Db.getMany('bodies', ids);
    var dropped = 0;
    var text = ids.map(function (id) {
      var r = recs[id];
      if (!r || !Access.canView(ctx, r)) { dropped++; return ''; }
      var tpl = Templates.resolve(r.docType, r.facilityId, r.templateId, ctx);
      var c = bodies[id] ? bodies[id].content || {} : {};
      var lines = ['【' + (DOC_TYPES[r.docType] || {}).label + '】' + r.title + (r.classId ? '（' + className(r.classId) + '）' : '')];
      tpl.fields.forEach(function (f) {
        var v = c[f.key];
        if (!v || (Array.isArray(v) && !v.length)) return;
        if (Array.isArray(v)) {
          v = v.map(function (row) {
            return (row.row ? row.row + '：' : '') + (f.columns || []).map(function (col) { return row[col.key]; }).filter(String).join(' / ');
          }).join('\n');
        }
        lines.push(f.label + '：' + v);
      });
      return U.truncate(lines.join('\n'), maxEach || 3000);
    }).filter(String).join('\n\n');
    return { text: text, dropped: dropped };
  }

  /** ホームの件数のもとになる記録（見られるもの・削除していないもの）。記録のシートを1回だけ読む */
  function countRows(ctx) {
    return Access.filter(ctx, Db.all('records')).filter(function (r) { return !r.deleted; });
  }

  /** ホームの件数のうち、園・クラスのもの（今日の日誌） */
  function countsBase(ctx, rows) {
    var today = U.today();
    var res = { todayDiary: {} };
    rows.forEach(function (r) {
      // 今日の日誌は元の記録を指す（別保存しかなければ別保存）
      if (r.docType === 'diary' && r.date === today && r.classId && (!r.conflictOf || !res.todayDiary[r.classId])) res.todayDiary[r.classId] = { id: r.id, status: r.status, copy: !!r.conflictOf };
    });
    return res;
  }

  /* ---------- 今日の引き継ぎ（WS-B fills these in。spec V2） ---------- */

  /** 前の保育日の「連絡・引き継ぎ」と引き継ぎメモ（handover.list） */
  function handover(p, ctx) {
    // WS-B fills this in
    return U.notReady();
  }

  /** 引き継ぎメモを書く（handover.add） */
  function handoverAdd(p, ctx) {
    // WS-B fills this in
    return U.notReady();
  }

  /** 引き継ぎメモを消す（handover.delete） */
  function handoverDelete(p, ctx) {
    // WS-B fills this in
    return U.notReady();
  }

  return {
    list: list, get: get, suggestRefs: suggestRefs, asText: asText, countRows: countRows, countsBase: countsBase,
    handover: handover, handoverAdd: handoverAdd, handoverDelete: handoverDelete,
    slim: slim, className: className
  };
})();

var GS_V_RecordRead = '6.0.0';
