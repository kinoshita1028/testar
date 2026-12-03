/**
 * ほいくAI — 記録を読む（一覧・1件・AIに渡す参考資料の候補・ホームの件数のもと）
 *
 * v6 で Records.gs から移しました。記録を読むときは、かならず Access で見られるものだけにします（spec 1.2）。
 * 今日の引き継ぎ（前の保育日の「連絡・引き継ぎ」と引き継ぎメモ）もここにあります（spec V2）。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordRead = (function () {

  /** 画面に送る集計用の値（今回直した人の指紋 ed は送らない。Approval.editedByMe だけが使う） */
  function publicFacets(f) {
    var o = Object.assign({}, f && typeof f === 'object' ? f : {});
    delete o.ed;
    return o;
  }

  function slim(r) {
    return {
      id: r.id, facilityId: r.facilityId, classId: r.classId, docType: r.docType, templateId: r.templateId,
      // 確認の記録（approvals）はメールアドレスを含むので画面に送らない。確認印は Approval.listStamps（記録の行の値だけ。WS-A）
      date: r.date, title: r.title, summary: r.summary, status: r.status, stamps: Approval.listStamps(r), approvedBy: U.str(r.approvedBy),
      stage: U.str(r.stage), openChecks: Number(r.openChecks) || 0, pendingCount: Number(r.pendingCount) || 0,
      createdBy: r.createdBy, createdByName: r.createdByName, createdAt: r.createdAt, submittedAt: r.submittedAt || '',
      updatedAt: r.updatedAt, deleted: !!r.deleted, hasDoc: !!r.docUrl, hasPdf: !!r.pdfUrl,
      facets: publicFacets(r.facets), version: Number(r.version) || 1, conflictOf: r.conflictOf || '',
      writerName: r.writerName || '',   // WS-E：共有の端末で書いた人（記入者。印刷の「記入：」）。名前だけ（メールアドレスは送らない）
      // 共有の端末で書いた記録を、あとで直した共有でないアカウントの名前（印刷の「直し：」。RecordLife.fixersAfter）
      writerFix: r.writerName && r.facets && Array.isArray(r.facets.fx) ? r.facets.fx.slice(0, 3) : []
    };
  }

  /** 元の記録が見られない別保存の conflictOf（元の記録の ID のかわり。「別保存である」ことだけが分かる） */
  var COPY_HIDDEN = 'hidden';

  /**
   * 別保存の元の記録の ID（conflictOf）は、元の記録が見られる人にだけ渡す（WS-E の同じ日の書類の別保存は、見られない人の
   * 書類の別保存になることがある。見られない人には COPY_HIDDEN だけ。画面は originalHidden で「元の記録を開く」「見くらべる」を出さない。
   * spec 1.2・5.6）。out：slim・decorate の結果（書きかえて返す）
   */
  function maskCopy(ctx, out) {
    if (!out || !out.conflictOf || out.conflictOf === COPY_HIDDEN) return out;
    var orig = Db.get('records', out.conflictOf);
    if (!orig || !Access.canView(ctx, orig)) out.conflictOf = COPY_HIDDEN;
    return out;
  }

  function className(id) {
    if (!id) return '';
    var c = Db.all('classes').filter(function (x) { return x.id === id; })[0];
    return c ? c.name : '';
  }

  /**
   * 書類の差出人・見出しに出す園（印刷・書き出し）。本部の書類（facilityId = ALL：法人全体のお知らせなど）は、法人の名前
   * （設定の corpName。ないときは「本部」）で、園長の行はなし（見直し1：前は差出人が空だった）
   */
  function facilityOf(id) {
    if (id === 'ALL') return { id: 'ALL', name: U.str(Settings.get('corpName')).trim() || '本部', director: '' };
    return Db.get('facilities', id) || {};
  }

  function list(p, ctx) {
    var rows = Access.filter(ctx, Db.all('records'));
    rows = rows.filter(function (r) { return p.deleted ? r.deleted : !r.deleted; });
    if (p.docType) rows = rows.filter(function (r) { return r.docType === p.docType; });
    if (p.facilityId) rows = rows.filter(function (r) { return r.facilityId === p.facilityId; });
    if (p.classId) rows = rows.filter(function (r) { return r.classId === p.classId; });
    if (p.status) rows = rows.filter(function (r) { return r.status === p.status; });
    if (p.mine) rows = rows.filter(function (r) { return Access.mine_(ctx, r); });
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
    return { total: total, items: rows.slice(0, p.limit || 200).map(function (r) { return maskCopy(ctx, slim(r)); }) };
  }

  /** 1件を開く：見られなければ「見つからない」。画面に出す情報は RecordLife.decorate が組み立てる */
  function get(p, ctx) {
    var r = Access.assertView(ctx, Db.get('records', p.id));
    var body = Db.get('bodies', p.id);
    // WS-E：別保存のわけ・元の記録が見られるか（見られなければ元の記録の ID も渡さない）
    return maskCopy(ctx, RecordSave.copyInfo(ctx, r, RecordLife.decorate(ctx, r, body)));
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

  /** ホームの件数のうち、園・クラスのもの（今日の日誌・今日の引き継ぎ） */
  function countsBase(ctx, rows) {
    var today = U.today();
    var res = { todayDiary: {}, handover: 0 };
    rows.forEach(function (r) {
      // 今日の日誌は元の記録を指す（別保存しかなければ別保存）
      if (r.docType === 'diary' && r.date === today && r.classId && (!r.conflictOf || !res.todayDiary[r.classId])) res.todayDiary[r.classId] = { id: r.id, status: r.status, copy: !!r.conflictOf };
    });
    try { res.handover = handoverCount(ctx, today); } catch (e) { console.warn('引き継ぎの数: ' + e); }
    return res;
  }

  /* ---------- 今日の引き継ぎ（spec V2・3.3） ---------- */

  /** 書類の種類ごとの「引き継ぎに出す項目」（handover: true）のキー */
  function handoverKeys() {
    var out = {};
    Object.keys(DOC_TYPES).forEach(function (k) {
      var keys = DOC_TYPES[k].fields.filter(function (f) { return f.handover; }).map(function (f) { return f.key; });
      if (keys.length) out[k] = keys;
    });
    return out;
  }

  /** 設定「休園日」（1行に1日。2026-12-29・2026/12/29 のどちらでも、うしろにメモがあってもよい）→ { 'yyyy-MM-dd': 'メモ' } */
  function closedSet() {
    var out = {};
    var re = /^\s*(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?\s*(.*)$/;
    U.str(Settings.get('closedDates')).split(/\r?\n/).forEach(function (line) {
      var m = re.exec(line);
      if (m) out[m[1] + '-' + (m[2].length < 2 ? '0' : '') + m[2] + '-' + (m[3].length < 2 ? '0' : '') + m[3]] = U.str(m[4]).trim();
    });
    return out;
  }

  /**
   * その園の「保育日」か を返す関数。保育日＝園の「開いている曜日」（openDays。空欄は 月火水木金）にあり、
   * 設定の休園日（closedDates）ではなく、祝日（U.jpHolidays）でもない日。
   * 祝日も開いている園（休日保育）は、openDays に「祝」を入れる（例：月火水木金土祝）。
   * 休園日の行のうち、祝日の日でメモが祝日の名前の行（設定の「今年の祝日を入れる」で入れた行）は、祝日の印なので、
   * 祝日も開いている園では休みにしない（「祝」の印のほうが先）。法人で休む祝日は、メモを「年始休み」のように書けば休みになる
   */
  function openDayRule(facilityId) {
    var fac = Db.all('facilities').filter(function (f) { return f.id === facilityId; })[0] || {};
    var open = U.str(fac.openDays).trim() || DEFAULT_OPEN_DAYS;
    var closed = closedSet();
    var holidaysOpen = open.indexOf('祝') >= 0;
    var hol = {};
    var holidayName = function (iso) {
      var y = iso.slice(0, 4);
      if (!hol[y]) { hol[y] = {}; U.jpHolidays(y).forEach(function (h) { hol[y][h.date] = U.str(h.name) || '祝日'; }); }
      return hol[y][iso] || '';
    };
    return function (iso) {
      var d = U.dateUtc(iso);
      if (!d) return false;
      if (open.indexOf('日月火水木金土'.charAt(d.getUTCDay())) < 0) return false;
      var hn = holidayName(iso);
      if (closed[iso] !== undefined) {
        var note = closed[iso];
        var holidayLine = !!hn && (note === hn || note === '祝日');
        if (!(holidaysOpen && holidayLine)) return false;
      }
      if (!holidaysOpen && hn) return false;
      return true;
    };
  }

  /** date の前の保育日（さかのぼって31日までに見つからなければ、前の日） */
  function prevOpenDay(facilityId, date) {
    var isOpen = openDayRule(facilityId);
    for (var i = 1; i <= 31; i++) {
      var d = U.addDays(date, -i);
      if (isOpen(d)) return d;
    }
    return U.addDays(date, -1);
  }

  /** 引き継ぎメモのID（H-yyMMdd-…）から、入っている月のシート */
  function memoPart(id) {
    var m = /^H-(\d{2})(\d{2})\d{2}-/.exec(U.str(id));
    return m ? '20' + m[1] + '-' + m[2] : '';
  }

  /** d が from〜to（両はしをふくむ。'yyyy-MM-dd'）の日か */
  function inRange(d, from, to) {
    d = U.str(d).slice(0, 10);
    return !!d && d >= from && d <= to;
  }

  /**
   * その園の、from〜to の日の引き継ぎメモ（消したものは除く）。
   * ボードは「前の保育日〜今日」のあいだの日をすべてふくむ（日曜・祝日に書いたメモ、土曜保育のメモも月曜のボードに出す）
   */
  function memosFor(facilityId, from, to) {
    var months = [];
    var y = Number(from.slice(0, 4)), mo = Number(from.slice(5, 7));
    for (var i = 0; i < 24; i++) {
      var key = y + '-' + (mo < 10 ? '0' : '') + mo;
      if (key > to.slice(0, 7)) break;
      months.push(key);
      if (++mo > 12) { mo = 1; y++; }
    }
    var out = [];
    months.forEach(function (key) {
      Db.all('memos', Db.partName('memos', key)).forEach(function (m) {
        if (!m.deleted && m.kind === 'handover' && m.facilityId === facilityId && inRange(m.date, from, to)) out.push(m);
      });
    });
    return out;
  }

  /** 引き継ぎを見られる園（自分の園。本部・管理者は記録を扱う範囲の園。本部の書類の場所 ALL は除く） */
  function handoverFacility(p, ctx) {
    var read = Access.readFacilities(ctx);
    var fid = U.str(p.facilityId) || ctx.facilityId;
    if (p.facilityId && (fid === 'ALL' || read.indexOf(fid) < 0)) throw new AppError('この園の情報を扱う権限がありません。', 'FORBIDDEN');
    return fid && fid !== 'ALL' && read.indexOf(fid) >= 0 ? fid : '';
  }

  /**
   * ホームの「今日の引き継ぎ n件」（記録の内容は読まない：日誌の facets.handover と引き継ぎメモで数える）。
   * 数えるのはボードと同じ「前の保育日〜今日」（あいだの土曜・日曜・祝日の分もふくむ）
   */
  function handoverCount(ctx, today) {
    if (['staff', 'leader', 'director'].indexOf(ctx.role) < 0) return 0;
    var fid = handoverFacility({}, ctx);
    if (!fid) return 0;
    var from = prevOpenDay(fid, today);
    var keys = handoverKeys();
    var all = Db.all('records');
    var orig = {};
    all.forEach(function (r) { if (!r.deleted && !r.conflictOf && r.facilityId === fid) orig[r.id] = true; });
    var copies = [];
    var n = all.filter(function (r) {
      if (r.deleted || r.facilityId !== fid || !keys[r.docType] || !inRange(r.date, from, today) || !(r.facets || {}).handover) return false;
      if (r.conflictOf && orig[r.conflictOf]) { copies.push(r); return false; }
      return true;
    }).length;
    // 別保存で、元の記録とちがう「連絡・引き継ぎ」があるもの（別保存はまれなので、そのときだけ本文を読む。見直し1・G4）
    if (copies.length) {
      var ids = [];
      copies.forEach(function (r) { ids.push(r.id, r.conflictOf); });
      var bodies = Db.getMany('bodies', ids);
      copies.forEach(function (r) { if (copyHandover(r, bodies, keys)) n++; });
    }
    return n + memosFor(fid, from, today).length;
  }

  /** 記録の「連絡・引き継ぎ」の文（記録の内容から） */
  function handoverText(r, body, keys) {
    var c = body ? body.content || {} : {};
    return (keys[r.docType] || []).map(function (k) { return U.str(c[k]).trim(); }).filter(String).join('\n');
  }
  /**
   * 別保存の「連絡・引き継ぎ」が、元の記録のものとちがうか（ちがう文だけを、別保存としてボードに出す）。
   * 同じ日の日誌を2人が書くと、あとの人の日誌は別保存になる。その人だけが書いた引き継ぎ（発熱など）を、ボードから落とさない（見直し1・G4）
   */
  function copyHandover(r, bodies, keys) {
    var t = handoverText(r, bodies[r.id], keys);
    return !!t && t !== handoverText(r, bodies[r.conflictOf], keys);
  }

  /** 'yyyy-MM-dd' の形で、ほんとうにある日か（2026-13-45・2026-02-30 は false） */
  function realDay(s) {
    s = U.str(s);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var d = U.dateUtc(s);
    return !!d && d.toISOString().slice(0, 10) === s;
  }

  /**
   * 今日の引き継ぎ（handover.list）：その園の、前の保育日から今日まで（あいだの土曜・日曜・祝日・休園日もふくむ）の
   * 日誌の「連絡・引き継ぎ」と、引き継ぎメモ。月曜のボードには、金曜の分に加えて、土曜保育の日誌・日曜や祝日に書いたメモも出る。
   * prevDay は見出し（「前の保育日（12/4 金）からの引き継ぎ」）のための日。
   * 引き継ぎの文は、延長保育やフリーの先生が困らないように、同じ園の人にはクラスに関係なく見せる（spec 1.2・V2）。
   * ただし、クラスに関係なく見せるのは「いまのボード」（今日の前の保育日〜今日）の分だけ。p.date でほかの日を指定したときは、
   * その記録を見られる人にだけ文を出す（設定 staffView=class を、引き継ぎの欄からさかのぼって崩さないように）。
   * 引き継ぎメモも同じ（ほかの日のメモは、そのクラスを見られる人・書いた人・クラスを決めないメモだけ）。
   * 記録を開くための recordId は、その記録を見られる人にだけ付ける（Access.canView）。日付の形でない・ない日の p.date は断る
   * → { date, prevDay, facilityId, items: [{ kind: 'diary'|'memo', classId, className, date, text, by, at, recordId?, memoId?, mine? }] }
   */
  function handover(p, ctx) {
    var today = U.today();
    var asked = U.str(p.date).trim();
    if (asked && !realDay(asked)) throw new AppError('日付が正しくありません。2026-12-07 の形で、ある日を指定してください。');
    var date = asked || today;
    var fid = handoverFacility(p, ctx);
    if (!fid) return { date: date, prevDay: U.addDays(date, -1), facilityId: '', items: [] };
    var prevDay = prevOpenDay(fid, date);
    var boardFrom = date === today ? prevDay : prevOpenDay(fid, today);
    var onBoard = function (d) { return inRange(d, boardFrom, today); };
    var keys = handoverKeys();
    var all = Db.all('records');
    var v = Access.viewer(ctx, all);
    var rows = all.filter(function (r) { return !r.deleted && r.facilityId === fid && keys[r.docType] && inRange(r.date, prevDay, date); });
    // 別保存は、元の記録があれば、元の記録とちがう「連絡・引き継ぎ」があるときだけ「別保存」として出す
    // （同じ文が2つ並ばないように。あとから書いた人だけの引き継ぎは落とさない。見直し1・G4）
    var orig = {};
    rows.forEach(function (r) { if (!r.conflictOf) orig[r.id] = true; });
    // ボードの外の日は、見られる記録だけ（本文を読む前にしぼる）
    var see = {};
    rows = rows.filter(function (r) { see[r.id] = v.can(r); return see[r.id] || onBoard(r.date); });
    var ids = [];
    rows.forEach(function (r) { ids.push(r.id); if (r.conflictOf && orig[r.conflictOf]) ids.push(r.conflictOf); });
    var bodies = ids.length ? Db.getMany('bodies', ids) : {};
    var cls = {};
    Db.all('classes').forEach(function (c) { cls[c.id] = c; });
    var items = [];
    rows.forEach(function (r) {
      var copy = !!(r.conflictOf && orig[r.conflictOf]);
      if (copy && !copyHandover(r, bodies, keys)) return;
      var text = handoverText(r, bodies[r.id], keys);
      if (!text) return;
      var it = {
        kind: 'diary', classId: U.str(r.classId), className: cls[r.classId] ? cls[r.classId].name : '', date: r.date, text: text,
        by: r.writerName || r.createdByName || '', at: r.contentAt || r.updatedAt || ''
      };
      if (copy) it.copy = true;
      if (see[r.id]) it.recordId = r.id;
      items.push(it);
    });
    // ボードの外の日のメモ：主任・園長・本部・管理者、書いた人、クラスを決めないメモ、見られるクラスのメモ（staffView=facility ならすべて）
    var myCls = ctx.classIds || [];
    var memoOk = function (m) {
      if (onBoard(m.date) || ctx.role !== 'staff' || m.email === ctx.email || !U.str(m.classId)) return true;
      return Access.staffView() === 'facility' || myCls.indexOf('*') >= 0 || myCls.indexOf(U.str(m.classId)) >= 0;
    };
    memosFor(fid, prevDay, date).filter(memoOk).forEach(function (m) {
      items.push({
        kind: 'memo', classId: U.str(m.classId), className: cls[m.classId] ? cls[m.classId].name : '', date: m.date, text: U.str(m.text),
        by: m.name || '', at: m.at || '', memoId: m.id, mine: m.email === ctx.email
      });
    });
    var order = function (it) { var c = cls[it.classId]; return c ? (Number(c.order) || 999) : 1000; };
    items.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      if (order(a) !== order(b)) return order(a) - order(b);
      if (a.kind !== b.kind) return a.kind === 'diary' ? -1 : 1;
      return a.at < b.at ? -1 : (a.at > b.at ? 1 : 0);
    });
    return { date: date, prevDay: prevDay, facilityId: fid, items: items };
  }

  /** 引き継ぎメモを書く（handover.add）。その園で記録を書ける人（本部で見るだけの人は書けない） */
  function handoverAdd(p, ctx) {
    var fid = U.str(p.facilityId) || ctx.facilityId;
    var scope = Access.recordScope(ctx);
    if (!fid || fid === 'ALL' || scope.indexOf(fid) < 0) throw new AppError('この園の情報を扱う権限がありません。', 'FORBIDDEN');
    if (ctx.role === 'hq' && !Access.hqEdit()) throw new AppError(Access.HQ_READONLY, 'FORBIDDEN');
    var text = U.str(p.text).replace(/\r\n?/g, '\n').trim();
    if (!text) throw new AppError('引き継ぐことを書いてください。');
    if (text.length > 1000) throw new AppError('引き継ぎは1000字までにしてください（いまは' + text.length + '字）。');
    var classId = U.str(p.classId);
    if (classId) {
      var c = Db.all('classes').filter(function (x) { return x.id === classId; })[0];
      if (!c || c.deleted || c.facilityId !== fid) throw new AppError('クラスは、この園のクラスから選んでください。');
    }
    // 共有の端末（クラスのiPadなど）は、だれが書いたか（記入者）が要る（spec 1.2。記録の保存と同じ決まり・同じことば。
    // 画面も書類と同じ「記入者（だれが書きましたか）」の欄。見直し2・G3）
    var writer = U.truncate(U.str(p.writerName).replace(/\s+/g, ' ').trim(), 40);
    if (ctx.shared && !writer) throw new AppError(ERROR_TEXT.WRITER_REQUIRED, 'WRITER_REQUIRED');
    var m = {
      id: U.id('H'), facilityId: fid, classId: classId, date: U.today(), at: U.now(), email: ctx.email,
      name: ctx.shared ? writer : ctx.name, text: text, kind: 'handover', deleted: false
    };
    Db.insert('memos', m);
    Logs.op(ctx, '引き継ぎを書く', m.id, className(classId) || 'クラスなし', fid);
    return { kind: 'memo', classId: classId, className: className(classId), date: m.date, text: text, by: m.name, at: m.at, memoId: m.id, mine: true };
  }

  /**
   * 引き継ぎメモを消す（handover.delete）。書いた人だけ。ほかの園のメモ・ないメモは同じ「見つからない」。
   * 書いた人は、ほかの園へ異動したあとでも、前の園で書いた自分のメモを消せる（README のとおり「書いた人が消せる」）
   */
  function handoverDelete(p, ctx) {
    var id = U.str(p.memoId || p.id);
    var part = memoPart(id);
    var m = part ? Db.get('memos', id, Db.partName('memos', part)) : null;
    var mine = !!m && U.str(m.email).toLowerCase() === ctx.email;
    if (!m || m.deleted || m.facilityId === 'ALL' || (!mine && Access.readFacilities(ctx).indexOf(m.facilityId) < 0)) {
      throw new AppError('引き継ぎのメモが見つかりません。', 'NOT_FOUND');
    }
    if (!mine) throw new AppError('引き継ぎのメモを消せるのは、書いた人だけです。', 'FORBIDDEN');
    Db.update('memos', id, { deleted: true }, Db.partName('memos', part));
    Logs.op(ctx, '引き継ぎのメモを消す', id, className(m.classId) || 'クラスなし', m.facilityId);
    return true;
  }

  /**
   * 古い引き継ぎメモを消す（毎晩の自動処理 Jobs.nightly_ から。設定 memoKeepDays、ないときは60日）。
   * 残す日数より前の月のシートはまるごと消し、境目の月は古い行の文を消して「削除」にする（短いロックで、まとめて書く）。
   * budgetMs（既定 60 秒）を過ぎたら、のこりは次の晩に → { deleted, sheets, remaining }
   */
  function sweepMemos(today, budgetMs) {
    var started = Date.now();
    var budget = budgetMs === undefined ? 60000 : Math.max(0, Number(budgetMs) || 0);
    today = today || U.today();
    var keep = Math.max(1, Number(Settings.get('memoKeepDays')) || 60);
    var cutoff = U.addDays(today, -keep);
    var cutMonth = cutoff.slice(0, 7);
    var out = { deleted: 0, sheets: 0, remaining: 0 };
    Db.parts('memos').forEach(function (mo) {
      if (!/^\d{4}-\d{2}$/.test(mo) || mo > cutMonth) return;
      if (Date.now() - started >= budget) { out.remaining++; return; }
      var name = Db.partName('memos', mo);
      if (mo < cutMonth) {
        var sh = Db.sheet('memos', name, false);
        if (sh) {
          out.deleted += Math.max(0, sh.getLastRow() - 1);
          Db.ss().deleteSheet(sh);
          Db.invalidate(name);
          out.sheets++;
        }
        return;
      }
      var ids = Db.all('memos', name).filter(function (m) { return U.str(m.date) < cutoff && (!m.deleted || U.str(m.text)); })
        .map(function (m) { return String(m.id); });
      for (var i = 0; i < ids.length; i += 200) {
        if (Date.now() - started >= budget) { out.remaining += ids.length - i; break; }
        var part = ids.slice(i, i + 200);
        Db.withLock(function () {
          var found = Db.rowsById('memos', part, name);
          var writes = [];
          part.forEach(function (id) {
            var it = found[id];
            var patch = it ? Db.diff('memos', it.obj, { deleted: true, text: '' }) : null;
            if (patch) writes.push({ row: it.row, raw: it.raw, patch: patch });
          });
          Db.writeRows('memos', writes, name);
          out.deleted += writes.length;
        }, ['memos']);
      }
    });
    return out;
  }

  return {
    list: list, get: get, suggestRefs: suggestRefs, asText: asText, countRows: countRows, countsBase: countsBase,
    handover: handover, handoverAdd: handoverAdd, handoverDelete: handoverDelete, sweepMemos: sweepMemos,
    prevOpenDay: prevOpenDay, openDayRule: openDayRule,
    slim: slim, maskCopy: maskCopy, className: className, facilityOf: facilityOf, COPY_HIDDEN: COPY_HIDDEN
  };
})();

var GS_V_RecordRead = '6.0.0';
