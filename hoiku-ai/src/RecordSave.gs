/**
 * ほいくAI — 記録の保存の下ごしらえ（内容を書式に合わせて整える・タイトル・新しい記録を作る）
 *
 * v6 で Records.gs から移しました。新しい記録を作るときはロックの中で行います。WS-E が足したもの：
 *  - 書類ごとの決まり（spec 5.1）：週案は週のはじめを月曜日にそろえる（adjusted）、月案の月・日付・日時の形をそろえる、
 *    書式にない項目は前から保存されていたものだけ残す、ヒヤリハットの記入者、その他の書類の件名とタイトル、
 *    共有の端末（クラスのiPadなど）は記入者（writerName）が要る
 *  - 同じ保存のくり返し（spec 5.6）：saveId（通信のやり直し）・prevSaveId（自分の前の保存）・clientKey（新しい記録のやり直し）
 *  - 書類の枠（slotKey）：日誌・週案・月案は、1つのクラスの1日・1週・1か月に元の記録は1つ。2つ目は「別保存」（sameDay）。
 *    枠は内容の日付から決め（読めない日付は枠なし）、記録を書くたびに決め直す：新しい記録（insertNew）・日付やクラスを変えた保存
 *    （moveCheck：ほかの元の記録がある枠なら別保存）・元に戻す・削除から戻す・別保存の反映（slotFor：ほかの元の記録があれば SLOT_TAKEN）
 *  - 大きさの確かめ（spec 5.7）：書く前に確かめ、長すぎるときはいちばん長い項目を伝える（TOO_LONG）
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordSave = (function () {
  var META_KEYS = ['title', 'classId', 'date', 'templateId'];
  var META_LABELS = { title: 'タイトル', classId: 'クラス', date: '日付', templateId: '書式', status: '状態', deleted: '削除', conflictCopy: '別保存', conflictOf: '別保存の元の記録' };
  /** 書類全体の内容（JSON の文字数）の上限。1つのセル（Db.CELL_LIMIT＝4万9千字）より少し小さくしておく（spec 5.7） */
  var CONTENT_BUDGET = 45000;
  /** 同じ画面からの作り直し（clientKey）を、同じ記録への保存とみなす時間 */
  var CLIENT_KEY_HOURS = 48;
  /** 書類の枠を持つ書類（1つのクラスの1日・1週・1か月に、元の記録は1つ） */
  var SLOT_TYPES = ['diary', 'weekly', 'monthly'];
  var TITLE_MAX = 200;
  var WRITER_MAX = 40;
  /** 今の書式にない項目（書式から外した項目）を、変更の記録で見せるときの前おき */
  var UNKNOWN_FIELD = '（今の書式にない項目）';

  function flatten(rec, content) {
    var o = {};
    META_KEYS.forEach(function (k) { o[k] = rec[k] === undefined ? '' : rec[k]; });
    Object.keys(content || {}).forEach(function (k) {
      var v = content[k];
      o['c.' + k] = v && typeof v === 'object' ? JSON.stringify(v) : U.str(v);
    });
    return o;
  }

  /** メールアドレスをくらべる（大文字・小文字のちがいは同じ） */
  function same(a, b) {
    return !!a && !!b && U.str(a).trim().toLowerCase() === U.str(b).trim().toLowerCase();
  }

  /** 画面から来た ID（saveId・clientKey）：英数字と - _ だけ、6〜64字。ほかは使わない（'' を返す） */
  function cleanId(v) {
    var s = U.str(v).trim();
    return /^[A-Za-z0-9][A-Za-z0-9_\-]{5,63}$/.test(s) ? s : '';
  }

  /* ---------- 日付・日時・月の形をそろえる（読めないときは書いたまま残す。勝手に消さない） ---------- */

  function toHalf(s) {
    return U.str(s).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/／/g, '/').replace(/：/g, ':').replace(/[－−]/g, '-').replace(/　/g, ' ');
  }
  function pad2(n) { n = Number(n); return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) {
    y = Number(y); m = Number(m); d = Number(d);
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
    return y + '-' + pad2(m) + '-' + pad2(d);
  }
  var DATE_RE = /^(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?/;

  /** 'yyyy-MM-dd' に（2026/12/2・2026-12-2・2026年12月2日（水）） */
  function normDate(v) {
    var m = DATE_RE.exec(toHalf(v).trim());
    var out = m ? ymd(m[1], m[2], m[3]) : '';
    return out || U.str(v);
  }

  /** 'yyyy-MM-ddTHH:mm' に（2026-12-01 10:30・2026/12/1 10時30分・…T10:30:00）。日付だけ・時刻が読めないときは書いたまま */
  function normDateTime(v) {
    var s = toHalf(v).trim();
    var m = DATE_RE.exec(s);
    if (!m) return U.str(v);
    var day = ymd(m[1], m[2], m[3]);
    var rest = s.slice(m[0].length).replace(/^\s*(（.）|\(.\))?\s*T?\s*/, '');
    var t = /^(\d{1,2})\s*(?::|時)\s*(\d{1,2})?\s*分?(半)?/.exec(rest);
    if (!day || !t) return U.str(v);
    var hh = Number(t[1]), mm = t[3] ? 30 : Number(t[2] || 0);
    if (hh > 23 || mm > 59) return U.str(v);
    return day + 'T' + pad2(hh) + ':' + pad2(mm);
  }

  /** 'yyyy-MM' に（2026/12・2026年12月・2026-12-15） */
  function normMonth(v) {
    var m = /^(\d{4})\s*[-\/.年]\s*(\d{1,2})(?!\d)/.exec(toHalf(v).trim());
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return U.str(v);
    return m[1] + '-' + pad2(m[2]);
  }

  /** 項目の形に合わせる（date・datetime・month だけ。ほかはそのまま） */
  function normalizeValue(f, v) {
    var s = U.str(v);
    if (!s.trim()) return s;
    if (f.type === 'date') return normDate(s);
    if (f.type === 'datetime') return normDateTime(s);
    if (f.type === 'month') return normMonth(s);
    return s;
  }

  /**
   * 内容に書いてある書類の日付（'yyyy-MM-dd'。月案は月の1日、ヒヤリハットは起きた日）。
   * 空・読めない（「来年1月」など）・ない日（2月31日）は ''（書類の枠を持たない。spec 5.6）
   */
  function contentDay(docType, content) {
    var dt = DOC_TYPES[docType] || DOC_TYPES.custom;
    var c = content || {};
    var v = U.str(c[dt.dateKey] || c.date || '').trim();
    if (/^\d{4}-\d{2}$/.test(v)) v += '-01';
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
    return m ? ymd(m[1], m[2], m[3]) : '';
  }

  /** 書類の日付（一覧の並び・期間の絞り込みに使う）。内容の日付が読めないときは fallback（前の日付か今日） */
  function dateOf(docType, content, fallback) {
    return contentDay(docType, content) || fallback || U.today();
  }

  /**
   * タイトル（画面で書かなかったとき）。その他の書類は件名、なければ「12/2 避難訓練の記録」（日付＋書式の名前）。
   * tpl は省いてもよい（そのときは書類の種類の名前）
   */
  function autoTitle(docType, content, classId, date, tpl) {
    var cls = RecordRead.className(classId);
    var c = content || {};
    switch (docType) {
      case 'diary': return (cls ? cls + ' ' : '') + U.md(date) + 'の日誌';
      case 'weekly': return (cls ? cls + ' ' : '') + U.md(date) + '〜の週案';
      case 'monthly': return (cls ? cls + ' ' : '') + (U.dateUtc(date) ? (U.dateUtc(date).getUTCMonth() + 1) + '月' : '') + 'の月案';
      case 'notice': return c.subject || '保護者へのお知らせ';
      case 'newsletter': return (c.volume || ((U.dateUtc(date) ? U.dateUtc(date).getUTCMonth() + 1 : '') + '月号')) + ' ' + (c.title || '園だより');
      case 'event': return c.eventName || '行事の計画';
      case 'incident': return U.md(date) + ' ' + (c.place || '') + ' ' + (c.category || 'ヒヤリハット');
      case 'minutes': return U.md(date) + ' ' + (c.kind || '会議') + 'の記録';
      default:
        var subject = U.str(c.subject).trim() || U.str(c.title).trim();
        if (subject) return subject;
        var label = (DOC_TYPES[docType] || DOC_TYPES.custom).label;
        var name = tpl && !tpl.builtin && U.str(tpl.name).trim() ? U.str(tpl.name).trim() : label;
        // 法人標準の書式（「その他の書類（法人標準）」）は、書類の種類の名前だけ（ドライブの保管先の決まりと同じ。Export.folderPath）
        if (/^その他の書類\s*([（(][^）)]*[）)])?$/.test(name)) name = label;
        return U.md(date) + ' ' + name;
    }
  }

  function summaryOf(fields, content) {
    var parts = [];
    (fields || []).forEach(function (f) {
      if (parts.join(' ').length > 110) return;
      var v = content[f.key];
      if (!v || f.type === 'date' || f.type === 'datetime' || f.type === 'month') return;
      if (Array.isArray(v)) v = v.map(function (r) { return Object.keys(r).map(function (k) { return k === 'row' ? '' : r[k]; }).join(' '); }).join(' ');
      parts.push(U.str(v).replace(/\s+/g, ' '));
    });
    return U.truncate(parts.join(' / '), 120);
  }

  /** 集計に使う値（選択式の項目と時刻） */
  function facetsOf(fields, content) {
    var o = {};
    (fields || []).forEach(function (f) {
      var v = content[f.key];
      if (!v) return;
      if (f.type === 'select') o[f.key] = U.str(v);
      if (f.type === 'datetime') {
        var m = /T(\d{2})/.exec(U.str(v));
        if (m) o.hour = Number(m[1]);
      }
    });
    return o;
  }

  function hasValue(v) {
    if (v === undefined || v === null) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return U.str(v).trim() !== '';
  }

  /**
   * 入力された内容を書式の項目に合わせて整える（日付・日時・月は形をそろえる）。
   * prev：今まで保存されていた内容。書式にない項目（書式から外した項目など）は、prev にあったものだけ残す
   * （書式を変えても前に書いた内容は消えない。画面から来た、書式にない新しい項目は入れない。spec 5.1 会議・研修）
   */
  function cleanContent(fields, content, prev) {
    var out = {};
    content = content || {};
    fields.forEach(function (f) {
      var v = content[f.key];
      if (f.type === 'table') {
        var rows = Array.isArray(v) ? v : [];
        rows = rows.map(function (r, i) {
          var o = {};
          if (f.rows) o.row = f.rows[i] !== undefined ? f.rows[i] : U.str(r && r.row);
          f.columns.forEach(function (c) { o[c.key] = U.str(r && r[c.key]); });
          return o;
        });
        if (f.rows) {
          while (rows.length < f.rows.length) {
            var o2 = { row: f.rows[rows.length] };
            f.columns.forEach(function (c) { o2[c.key] = ''; });
            rows.push(o2);
          }
          rows = rows.slice(0, f.rows.length);
        } else {
          rows = rows.filter(function (r) { return f.columns.some(function (c) { return U.str(r[c.key]).trim(); }); });
        }
        out[f.key] = rows;
      } else {
        out[f.key] = normalizeValue(f, v);
      }
    });
    // 書式にない項目：前から保存されていたものだけ（画面から新しい値が来ていればそれを、来ていなければ前の値を）
    Object.keys(prev || {}).forEach(function (k) {
      if (out[k] !== undefined || !hasValue(prev[k])) return;
      out[k] = hasValue(content[k]) ? content[k] : prev[k];
    });
    return out;
  }

  /** いま保存されている内容（書式にない項目を残すかどうかに使う） */
  function storedContent(existing) {
    var b = Db.get('bodies', existing.id);
    return b ? b.content || {} : {};
  }

  /**
   * 週案：日ごとの表が「月」から始まる書式なら、週のはじめの日を月曜日にそろえる（suggestRefs・書類の枠と同じ U.weekStart）。
   * そろえたときは { weekStart, from, message }（画面に出す「週のはじめを月曜日（11/30）にそろえました」）
   */
  function snapWeek(tpl, content) {
    var f = (tpl.fields || []).filter(function (x) { return x.type === 'table' && x.rows && x.rows.length; })[0];
    if (!f || U.str(f.rows[0]).trim().charAt(0) !== '月') return null;
    var v = U.str(content.weekStart);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    var mon = U.weekStart(v);
    if (!mon || mon === v) return null;
    content.weekStart = mon;
    return { weekStart: mon, from: v, message: weekMessage(mon) };
  }

  function weekMessage(mon) {
    return '週のはじめを月曜日（' + U.md(mon) + '）にそろえました';
  }

  /** 共有の端末（クラスのiPadなど）の記入者。共有の端末では必ず要る */
  function writerOf(p, ctx) {
    var w = U.truncate(U.str(p.writerName).replace(/\s+/g, ' ').trim(), WRITER_MAX);
    if (ctx.shared && !w) throw new AppError(ERROR_TEXT.WRITER_REQUIRED, 'WRITER_REQUIRED');
    return w;
  }

  /** 画面から届いた内容を、保存する形に整える。prevContent（いまの内容）を渡さないときは、ここで読む */
  function prepare(p, ctx, existing, prevContent) {
    var docType = existing ? existing.docType : p.docType;
    var facilityId = existing ? existing.facilityId : (p.facilityId || ctx.facilityId);
    Auth.assertFacility(ctx, facilityId);
    var tpl = Templates.resolve(docType, facilityId, p.templateId || (existing && existing.templateId), ctx);
    var prev = existing ? (prevContent || storedContent(existing)) : null;
    var content = cleanContent(tpl.fields, p.content, prev);
    var adjusted = docType === 'weekly' ? snapWeek(tpl, content) : null;
    var classId = p.classId !== undefined ? U.str(p.classId) : (existing ? existing.classId : '');
    if (classId) {
      var cls = Db.all('classes').filter(function (c) { return c.id === classId; })[0];
      if (!cls || cls.facilityId !== facilityId) classId = '';
    }
    var writer = writerOf(p, ctx);
    // ヒヤリハットの記入者：はじめて保存するときに空なら、書いた人（共有の端末は記入者）
    if (!existing && tpl.fields.some(function (f) { return f.key === 'reporter'; }) && !U.str(content.reporter).trim()) content.reporter = writer || ctx.name;
    var date = dateOf(docType, content, existing ? existing.date : U.today());
    var title = U.truncate(U.str(p.title).trim() || autoTitle(docType, content, classId, date, tpl), TITLE_MAX);
    var now = U.now();
    var meta = {
      facilityId: facilityId, classId: classId, docType: docType, templateId: tpl.builtin ? '' : tpl.id,
      date: date, title: title, summary: summaryOf(tpl.fields, content), facets: facetsOf(tpl.fields, content),
      updatedBy: ctx.email, updatedAt: now,
      // 同じ保存のくり返しを見分ける（saveId のない前の画面からの保存は '' にして、前の保存とつながらないようにする）
      lastSaveId: cleanId(p.saveId), lastSaveBy: ctx.email,
      // 書類の枠は内容の日付から（読めないときは ''。今日の枠をふさがない）
      slotKey: slotKeyOf({ docType: docType, classId: classId, conflictOf: existing ? existing.conflictOf : '' }, content)
    };
    if (!existing && cleanId(p.clientKey)) meta.clientKey = cleanId(p.clientKey);
    if (ctx.shared) meta.writerName = writer;
    var size = sizeCheck(content, tpl, meta);
    return { tpl: tpl, content: content, meta: meta, now: now, adjusted: adjusted, size: size };
  }

  /**
   * prepare が使う小さな表（書式・クラス）を、ロックの前に読んでおく（この実行の中では Db が覚えている）。
   * ロックの中でシートをまるごと読まないため（spec 1.6 の速さの決まり。dev/tests/ops.test.js が数える）
   */
  function warm() {
    Db.all('templates');
    Db.all('classes');
  }

  /**
   * 新しい記録として保存（opts.conflictOf があれば「別保存」。opts.sameDay は同じ日の書類がもうあったとき）。
   * ほかの保存と混ざらないように、記録・記録の内容のロックの中で書く（すでにロックの中なら、そのまま）。
   * 別保存でない記録は、ここで書類の枠を決め直し、同じクラス・日の元の記録がもうあれば「別保存」（sameDay）にする
   * （新しい記録・削除された記録への保存など、どの道から作っても元の記録は1つ。spec 5.6）。
   * そのときは d.conflict に画面に知らせる内容（sameDayPayload）を入れる。→ 作った記録の ID
   */
  function insertNew(d, ctx, opts) {
    opts = opts || {};
    return Db.withLock(function () {
      if (!opts.conflictOf) {
        d.meta.slotKey = slotKeyOf(d.meta, d.content);
        var orig = d.meta.slotKey ? originalInSlot(d.meta.slotKey) : null;
        if (orig) {
          var res = saveSameDay(d, orig, ctx);
          d.conflict = res.conflict;
          return res.id;
        }
      }
      return writeNew(d, ctx, opts);
    }, ['records', 'bodies']);
  }

  /** 新しい記録の行を書く（insertNew・saveSameDay から。ロックの中） */
  function writeNew(d, ctx, opts) {
    opts = opts || {};
    return Db.withLock(function () {
      var meta = d.meta;
      var id = U.id('R');
      meta.id = id;
      meta.status = 'draft';
      meta.approvals = [];
      meta.createdBy = ctx.email;
      meta.createdByName = ctx.name;
      meta.createdAt = d.now;
      meta.deleted = false;
      meta.version = 1;
      meta.contentBy = ctx.email;
      meta.contentAt = d.now;
      meta.conflictOf = opts.conflictOf || '';
      // 別保存のわけ（画面の「この記録は別保存です」の文。sameDay：同じ日の書類がもうあった・version：開いたあとにほかの人が保存した）
      meta.conflictReason = meta.conflictOf ? (opts.sameDay ? 'sameDay' : 'version') : '';
      // 書類の枠は元の記録だけ（別保存は枠を持たない）
      meta.slotKey = meta.conflictOf ? '' : slotKeyOf(meta, d.content);
      // v6 のコードが作った行なので、はじめから v6 の行（Approval.stamps が「更新中」とみなさない。spec 1.6）
      meta.schemaV = 6;
      Db.insert('bodies', { id: id, content: d.content });
      Db.insert('records', meta);
      var flatAfter = flatten(meta, d.content);
      History.add(ctx, 'records', id, meta.facilityId, opts.conflictOf ? '作成（別保存）' : '作成', {}, flatAfter, Object.keys(flatAfter).filter(function (k) { return flatAfter[k] !== ''; }));
      var why = opts.sameDay ? '同じ日の書類がもうあったため別に保存' : '同時に直されたため別に保存';
      Logs.op(ctx, opts.conflictOf ? why : '記録を作成', id,
        DOC_TYPES[meta.docType].label + '：' + meta.title + (opts.conflictOf ? '（元の記録：' + opts.conflictOf + '）' : ''), meta.facilityId);
      return id;
    }, ['records', 'bodies']);
  }

  /** 変更の記録に出す項目の名前。今の書式にない項目は「（今の書式にない項目）issueDate」（c. のまま出さない） */
  function labelOf(k, tpl) {
    if (META_LABELS[k]) return META_LABELS[k];
    if (k.indexOf('c.') === 0) {
      var f = tpl ? tpl.fields.filter(function (x) { return x.key === k.slice(2); })[0] : null;
      return f ? f.label : UNKNOWN_FIELD + k.slice(2);
    }
    return k;
  }

  /* ---------- 同じ保存のくり返し・書類の枠（spec 5.6） ---------- */

  /**
   * 記録の列を TextFinder で探して、当たった行だけを読む（シートをまるごと読まない。ロックの中でも使える）。
   * 値がぴったり同じ行だけを返す（30件まで）
   */
  function findRows(column, value) {
    value = U.str(value);
    if (!value) return [];
    var s = Db.sheet('records');
    var h = Db.header('records', s);
    var last = s.getLastRow();
    if (last < 2 || h.map[column] === undefined) return [];
    var cells = s.getRange(2, h.map[column] + 1, last - 1, 1).createTextFinder(value).matchEntireCell(true).findAll();
    var out = [];
    cells.slice(0, 30).forEach(function (cell) {
      var id = U.str(s.getRange(cell.getRow(), h.map.id + 1, 1, 1).getValues()[0][0]);
      var r = id ? Db.get('records', id) : null;
      if (r && U.str(r[column]) === value && !out.some(function (x) { return x.id === r.id; })) out.push(r);
    });
    return out;
  }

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
   * 書類の枠：日誌・週案・月案の元の記録は「種類|クラス|日付」（週案は週のはじめの月曜、月案は月の1日）。
   * 別保存・削除した記録・クラスのない記録・ほかの書類は ''（RecordFind.find も同じ決まりで探す）
   */
  function slotKey(rec) {
    if (!rec || rec.conflictOf || U.bool(rec.deleted) || SLOT_TYPES.indexOf(rec.docType) < 0) return '';
    var cls = U.str(rec.classId).trim();
    var day = slotDate(rec.docType, rec.date);
    return cls && day ? rec.docType + '|' + cls + '|' + day : '';
  }

  /**
   * 書類の枠を、内容の日付から決める（記録を書くときはいつもこれ）。内容の日付が空・読めないときは ''
   * （記録の日付は今日などになっていても、今日の枠をふさがない）。content がないときは記録の日付から
   */
  function slotKeyOf(rec, content) {
    if (!rec || rec.conflictOf || U.bool(rec.deleted) || SLOT_TYPES.indexOf(rec.docType) < 0) return '';
    var day = content ? contentDay(rec.docType, content) : U.str(rec.date);
    return day ? slotKey({ docType: rec.docType, classId: rec.classId, date: day }) : '';
  }

  /** 記録の行にいま書いてある枠（v6 への更新の前の行は、記録の日付・クラスから） */
  function storedSlot(rec) {
    return Number(rec.schemaV) >= 6 ? U.str(rec.slotKey) : slotKey(rec);
  }

  /** その枠の元の記録（削除・別保存でないもの。exceptId の記録は除く。前の版で2つできていたときは先に作られたほう） */
  function originalInSlot(key, exceptId) {
    var list = findRows('slotKey', key).filter(function (r) { return !r.deleted && !r.conflictOf && r.id !== exceptId; });
    list.sort(function (a, b) { return U.str(a.createdAt) < U.str(b.createdAt) ? -1 : U.str(a.createdAt) > U.str(b.createdAt) ? 1 : 0; });
    return list[0] || null;
  }

  /** 枠の名前（「9/2のうさぎ組の日誌」「11/30〜の週のうさぎ組の週案」「12月のうさぎ組の月案」） */
  function slotLabel(key) {
    var parts = U.str(key).split('|');
    var cls = RecordRead.className(parts[1]) || '';
    var day = parts[2] || '';
    var label = (DOC_TYPES[parts[0]] || {}).label || '';
    if (parts[0] === 'diary') label = '日誌';
    if (parts[0] === 'weekly') return U.md(day) + '〜の週の' + (cls ? cls + 'の' : '') + label;
    if (parts[0] === 'monthly') return (U.dateUtc(day) ? (U.dateUtc(day).getUTCMonth() + 1) + '月の' : '') + (cls ? cls + 'の' : '') + label;
    return U.md(day) + 'の' + (cls ? cls + 'の' : '') + label;
  }

  /** 枠の単位（同じ「日」・「週」・「月」） */
  function slotUnit(key) {
    var t = U.str(key).split('|')[0];
    return t === 'weekly' ? '週' : t === 'monthly' ? '月' : '日';
  }

  /**
   * 枠にほかの元の記録があるので断るときのエラー（SLOT_TAKEN）。作った人の名前は、その記録が見られる人にだけ出す。
   * what：'restore'（元に戻す）・'undelete'（削除から戻す）・'apply'（別保存を反映する）
   */
  function slotTaken(orig, key, ctx, what) {
    var see = Access.canView(ctx, orig);
    var who = see ? (U.str(orig.writerName).trim() || orig.createdByName || userName(orig.createdBy)) + 'さん' : 'ほかの人';
    var tail = {
      restore: '日付・クラスは元に戻せません。',
      undelete: 'この記録は戻せません。先にそちらを開いて確かめてください。',
      apply: '別保存の日付・クラスのままでは反映できません。'
    }[what] || '保存できません。';
    var msg = ERROR_TEXT.SLOT_TAKEN.replace('{slot}', slotLabel(key)).replace('{who}', who).replace('{unit}', slotUnit(key)).replace('{what}', tail);
    return new AppError(msg, 'SLOT_TAKEN', { originalId: see ? orig.id : '', slotKey: key });
  }

  /**
   * 書類の枠を決め直す（元に戻す・削除から戻す・別保存を反映する：内容を書きかえるとき）。
   * prev：書く前の記録、next：書いたあとの記録（prev に patch を重ねたもの）、content：書いたあとの内容。
   * 枠が変わる（削除から戻すときはいつも）とき、その枠にほかの元の記録があれば SLOT_TAKEN。→ 書く slotKey
   */
  function slotFor(prev, next, content, ctx, what) {
    var key = slotKeyOf(next, content);
    if (!key) return '';
    if (!U.bool(prev.deleted) && key === storedSlot(prev)) return key;
    var orig = originalInSlot(key, next.id || prev.id);
    if (orig) throw slotTaken(orig, key, ctx, what);
    return key;
  }

  /**
   * 内容を直して保存するとき（RecordLife.writeContent。ロックの中）：日付・クラスを変えて、ほかの元の記録がある枠に移るなら、
   * 上書きせずに、その元の記録の「別保存」（sameDay）にする（開いていた記録はそのまま。保存は止めない。spec 5.6）。
   * 同じ saveId のくり返しなら、前に作った別保存を返す。枠に移らない・空いているときは null（ふつうに保存）
   */
  function moveCheck(existing, d, ctx, p) {
    var to = d.meta.slotKey;
    if (!to || to === storedSlot(existing)) return null;
    var orig = originalInSlot(to, existing.id);
    if (!orig) return null;
    var sid = cleanId(p && p.saveId);
    var hit = sid ? findRows('lastSaveId', sid).filter(function (r) {
      return r.conflictOf === orig.id && !r.deleted && same(r.lastSaveBy, ctx.email);
    })[0] : null;
    var res = hit ? { id: hit.id, unchanged: true, repeated: true, conflict: sameDayPayload(orig, hit.id, ctx) } : saveSameDay(d, orig, ctx);
    // 開いていた記録（日付・クラスを変える前のもの）は変えていない
    res.conflict.fromId = existing.id;
    res.conflict.fromTitle = existing.title;
    return res;
  }

  function userName(email) {
    if (!email) return '';
    var u = Db.get('users', email);
    return u && u.name ? u.name : email;
  }

  /** 「12/05 14:30」の形 */
  function mdhm(at) {
    var s = U.str(at);
    return s.length >= 16 ? s.slice(5, 7) + '/' + s.slice(8, 10) + ' ' + s.slice(11, 16) : s;
  }

  /**
   * 同じ日の書類の「別保存」を画面に知らせる内容。元の記録が見られる人にだけ、タイトルや作った人を渡す
   * （見られない人には { reason, copyId }。copyId は自分の別保存。spec 5.6）
   */
  function sameDayPayload(orig, copyId, ctx) {
    var out = { reason: 'sameDay', copyId: copyId };
    if (!orig || !Access.canView(ctx, orig)) return out;
    out.originalId = orig.id;
    out.originalTitle = orig.title;
    out.className = RecordRead.className(orig.classId);
    out.docLabel = (DOC_TYPES[orig.docType] || {}).label || '';
    out.date = orig.date;
    out.savedBy = U.str(orig.writerName).trim() || orig.createdByName || userName(orig.createdBy);
    out.savedAt = orig.createdAt;
    out.savedByMe = same(orig.createdBy, ctx.email);
    out.canEditOriginal = Access.canEdit(ctx, orig) && !orig.deleted;
    return out;
  }

  /** 同じ枠の元の記録があったとき：自分の内容は「別保存」に（ロックの中で呼ぶ） */
  function saveSameDay(d, orig, ctx) {
    d.meta.title = U.truncate(d.meta.title, TITLE_MAX) + '（' + (d.meta.writerName || ctx.name) + 'の別保存 ' + mdhm(d.now) + '）';
    var copyId = writeNew(d, ctx, { conflictOf: orig.id, sameDay: true });
    History.add(ctx, 'records', orig.id, orig.facilityId, '別保存', {}, { conflictCopy: copyId }, ['conflictCopy']);
    return { id: copyId, conflict: sameDayPayload(orig, copyId, ctx) };
  }

  function withinHours(at, hours) {
    var t = Date.parse(U.str(at).replace(' ', 'T').slice(0, 19) + 'Z');
    var now = Date.parse(U.now().slice(0, 19) + 'Z');
    return isFinite(t) && isFinite(now) && now - t <= hours * 3600 * 1000 && now - t >= -3600 * 1000;
  }

  /**
   * 新しい記録を保存する（records.save で id がないとき。RecordLife.save が呼ぶ）。ロックの中で：
   *  1. clientKey：同じ画面からの作り直し（48時間以内・同じ人・同じ種類・削除していない）なら、その記録への保存にする
   *  2. 書類の枠：同じクラス・日の元の記録がもうあれば、自分の内容は「別保存」（conflict.reason = 'sameDay'）
   *  3. どちらでもなければ新しく作る
   * → { id, created?, retried?, conflict? }（1 のときは RecordLife.writeContent の返り値に retried を足したもの）
   * 大きさ・記入者の確かめ（prepare）は、ロックの前・何かを書く前に済ませる
   */
  function create(p, ctx) {
    warm();
    var d = prepare(p, ctx, null);
    return Db.withLock(function () {
      var key = cleanId(p.clientKey);
      var mine = key ? findRows('clientKey', key).filter(function (r) {
        return !r.deleted && r.docType === d.meta.docType && same(r.createdBy, ctx.email) && withinHours(r.createdAt, CLIENT_KEY_HOURS);
      })[0] : null;
      if (mine) {
        var q = {};
        Object.keys(p).forEach(function (k) { q[k] = p[k]; });
        q.id = mine.id;
        // ここまでの版は、この画面から保存したもの。あとでほかの人が内容を直していたら（内容の更新者がちがう）、版1を開いたとみなして別保存に
        q.baseVersion = same(mine.contentBy || mine.createdBy, ctx.email) ? (Number(mine.version) || 1) : 1;
        var res = RecordLife.writeContent(q, ctx);
        res.retried = true;
        if (mine.conflictOf && !res.conflict) res.conflict = sameDayPayload(Db.get('records', mine.conflictOf), mine.id, ctx);
        return res;
      }
      // 同じ枠の元の記録がもうあれば、insertNew が「別保存」にする（d.conflict）
      var id = insertNew(d, ctx);
      return d.conflict ? { id: id, conflict: d.conflict } : { id: id, created: true };
    }, ['records', 'bodies']);
  }

  /**
   * 同じ開いた版からのくり返しを見分ける。RecordLife.writeContent が、内容を整える前に呼ぶ（ロックの中）。
   *  - 同じ saveId の保存がこの記録にもう入っている → { id, unchanged, repeated }（今の記録を返す）
   *  - 1回目の保存が「別保存」や新しい記録になっていた（開いた版が古い・元の記録が削除された）→ その記録を返す
   * どれでもなければ null（ふつうに保存する）
   */
  function repeated(rec, p, ctx) {
    var sid = cleanId(p && p.saveId);
    if (!sid || !rec) return null;
    if (U.str(rec.lastSaveId) === sid && same(rec.lastSaveBy, ctx.email)) return { id: rec.id, unchanged: true, repeated: true };
    var base = p.baseVersion;
    var stale = base !== undefined && base !== null && base !== '' && Number(base) !== (Number(rec.version) || 1);
    if (!rec.deleted && !(stale && !sameSaver(rec, p, ctx))) return null;
    var hit = findRows('lastSaveId', sid).filter(function (r) { return r.id !== rec.id && !r.deleted && same(r.lastSaveBy, ctx.email); })[0];
    if (!hit) return null;
    var out = { id: hit.id, unchanged: true, repeated: true };
    if (hit.conflictOf === rec.id || rec.deleted) {
      out.conflict = {
        originalId: rec.id, originalTitle: rec.title, copyId: hit.id,
        savedBy: userName(rec.contentBy || rec.updatedBy), savedAt: rec.contentAt || rec.updatedAt, savedByMe: same(rec.contentBy || rec.updatedBy, ctx.email),
        canEditOriginal: !rec.deleted && Access.canEdit(ctx, rec)
      };
      if (rec.deleted) out.conflict.originalDeleted = true;
    }
    return out;
  }

  /**
   * 開いた版が古くても、間の版がこの人の前の保存（prevSaveId）だけなら、ふつうに保存してよいか（spec 5.6）。
   * 前の保存の返事が届かなかった（時間切れ）あとに、続けて保存したとき。ほかの人が内容を直していたら false（別保存にする）
   */
  function sameSaver(rec, p, ctx) {
    var prev = cleanId(p && p.prevSaveId);
    if (!prev || !rec || U.str(rec.lastSaveId) !== prev) return false;
    return same(rec.lastSaveBy, ctx.email) && same(rec.contentBy || rec.lastSaveBy, ctx.email);
  }

  /**
   * 別保存は提出できない（『見くらべる』から元の記録に反映する。COPY）。
   * 元の記録が削除されていれば、この別保存が元の記録になって提出できる（書類の枠も引きつぐ。spec 5.6）。
   * そのあいだに同じクラス・日の元の記録がほかにできていたら、その記録の別保存にして COPY（元の記録は1つ）
   */
  function assertNotCopy(rec, ctx) {
    if (!rec || !rec.conflictOf) return;
    var orig = Db.get('records', rec.conflictOf);
    if (orig && !orig.deleted) throw new AppError(ERROR_TEXT.COPY, 'COPY', { originalId: rec.conflictOf });
    var res = Db.withLock(function () {
      var cur = Db.get('records', rec.id) || rec;
      if (!cur.conflictOf) return { key: U.str(cur.slotKey) };
      var body = Db.get('bodies', rec.id);
      var key = slotKeyOf(Object.assign({}, cur, { conflictOf: '' }), body ? body.content || {} : {});
      var other = key ? originalInSlot(key, rec.id) : null;
      if (other) {
        // 削除された元の記録のかわりに、いまの元の記録の別保存に（見くらべる・反映の相手もそちらに）
        Db.update('records', rec.id, { conflictOf: other.id, conflictReason: 'sameDay' });
        return { other: other };
      }
      Db.update('records', rec.id, { conflictOf: '', conflictReason: '', slotKey: key });
      if (ctx) History.add(ctx, 'records', rec.id, rec.facilityId, '元の記録に', { conflictOf: cur.conflictOf }, { conflictOf: '' }, ['conflictOf']);
      return { key: key };
    }, ['records', 'bodies']);
    if (res.other) {
      rec.conflictOf = res.other.id;
      throw new AppError(ERROR_TEXT.COPY, 'COPY', { originalId: res.other.id });
    }
    rec.conflictOf = '';
    rec.slotKey = res.key;
  }

  /**
   * records.save の返事に足すもの（RecordLife.save が最後に呼ぶ）：
   *  adjusted（週のはじめを月曜日にそろえた）・retried（同じ画面からの作り直しだった）・duplicateOf（同じ日の元の記録）
   */
  function annotate(out, p, res) {
    if (!out) return out;
    var sent = U.str(p && p.content && p.content.weekStart);
    var now = U.str(out.content && out.content.weekStart);
    if (out.docType === 'weekly' && sent && now && normDate(sent) !== now && U.weekStart(normDate(sent)) === now) {
      out.adjusted = { weekStart: now, from: sent, message: weekMessage(now) };
    }
    if (res && res.retried) out.retried = true;
    if (res && res.conflict && res.conflict.reason === 'sameDay' && res.conflict.originalId) out.duplicateOf = res.conflict.originalId;
    // 日誌・週案・月案の日付（月）が空・読めない：同じ日の書類が2つにならないための確かめができないので、選び直してもらう
    if (SLOT_TYPES.indexOf(out.docType) >= 0 && !out.conflictOf && !contentDay(out.docType, out.content)) {
      var dk = (DOC_TYPES[out.docType] || {}).dateKey;
      var f = ((out.template && out.template.fields) || []).filter(function (x) { return x.key === dk; })[0];
      out.dateWarning = '「' + (f ? f.label : '日付') + '」が' + (U.str((out.content || {})[dk]).trim() ? '読めませんでした' : '空です') +
        '。カレンダーから選んで、もう一度保存してください（書いた内容は保存しました）。';
    }
    return out;
  }

  /**
   * 1件を開くときの「別保存」の情報（RecordRead.get が足す）：conflictReason（sameDay・version）、
   * originalHidden（元の記録が見られない・ない・削除された：画面は「元の記録を開く」「見くらべる」を出さない）、originalDeleted
   */
  function copyInfo(ctx, r, out) {
    if (!out || !r || !r.conflictOf) return out;
    var orig = Db.get('records', r.conflictOf);
    out.conflictReason = U.str(r.conflictReason);
    // 元の記録が削除されていても「元の記録を開く」「見くらべる」は出さない（開いても見くらべられない）
    out.originalDeleted = !!(orig && U.bool(orig.deleted));
    out.originalHidden = !orig || out.originalDeleted || !Access.canView(ctx, orig);
    return out;
  }

  /* ---------- 大きさの確かめ（spec 5.7） ---------- */

  function charsOf(v) {
    if (Array.isArray(v)) {
      var n = 0;
      v.forEach(function (r) { Object.keys(r || {}).forEach(function (k) { if (k !== 'row') n += U.str(r[k]).length; }); });
      return n;
    }
    if (v && typeof v === 'object') return JSON.stringify(v).length;
    return U.str(v).length;
  }

  function fmtNum(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * 書く前に、セルに入りきるかを確かめる。記録の内容（JSON）が上限をこえたら TOO_LONG（いちばん長い項目の名前と字数、
   * へらす字数 over）。上限は JSON の文字数なので改行・「"」は2字に数える（文にもそう書く。字数だけだと上限より短く見えるため）。
   * 変更の記録（変更後の JSON）は History.shrink が長い値を切って必ず入れるので、ここでは大きさを返すだけ
   * → { contentChars, historyChars, historyShrink }
   */
  function sizeCheck(content, tpl, meta) {
    content = content || {};
    var json = JSON.stringify(content).length;
    var hist = JSON.stringify(flatten(meta || {}, content)).length;
    if (json > CONTENT_BUDGET) {
      var big = { key: '', label: '', chars: -1 };
      Object.keys(content).forEach(function (k) {
        var n = charsOf(content[k]);
        if (n > big.chars) big = { key: k, label: labelOf('c.' + k, tpl), chars: n };
      });
      // へらす字数は100字単位で切り上げ（「あと約10,100字」）
      var over = Math.ceil((json - CONTENT_BUDGET) / 100) * 100;
      throw new AppError(ERROR_TEXT.TOO_LONG.replace('{field}', big.label).replace('{chars}', fmtNum(big.chars)).replace('{over}', fmtNum(over)), 'TOO_LONG',
        { field: big.label, key: big.key, chars: big.chars, over: over });
    }
    return { contentChars: json, historyChars: hist, historyShrink: hist > History.BUDGET };
  }

  /**
   * v6 への更新：記録1件分（spec 2.7）。Setup.migrateV6 がロックの中で、Approval.migrate のあとに呼ぶ。
   * 書類の枠（slotKey。削除した記録・別保存は空）・内容の版（bodyVersion = version）・内容の指紋（contentHash）を足し、
   * 最後に schemaV = 6（この行の更新が終わった印）。
   * → 記録の行に書く patch。同じ記録に2回呼ばれても同じ結果になる（Setup が、今の値と同じものは書かない）
   */
  function backfill(rec, tx) {
    var body = tx && tx.body ? tx.body() : null;
    if (body) {
      tx.saveBody({
        bodyVersion: Number(rec.version) || 1,
        contentHash: U.sha256Hex(U.canonicalJson(body.content || {}))
      });
    }
    // 書類の枠は内容の日付から（読めない日付は枠なし。削除した記録・別保存も枠なし）
    return { slotKey: slotKeyOf(rec, body ? body.content || {} : null), schemaV: 6 };
  }

  /** 動作の点検（SelfTest.run から呼ぶ）→ [{ key, label, ok, warn, detail }] */
  function selfCheck() {
    var items = [];
    var label = '記録の保存：同じ日の書類を探す（TextFinder）';
    try {
      var s = Db.sheet('records');
      var h = Db.header('records', s);
      var cols = ['slotKey', 'clientKey', 'lastSaveId', 'lastSaveBy', 'writerName', 'conflictReason'].filter(function (c) { return h.map[c] === undefined; });
      items.push({ key: 'recordSave.columns', label: '記録の保存：書類の枠・保存IDの列', ok: !cols.length,
        detail: cols.length ? '記録のシートに足りない列があります（' + cols.join('・') + '）' : '記録のシートに列があります' });
      // TextFinder で書類の枠を探せるか（最後のほうの行の枠を探して、同じ行が見つかるか。枠のある記録がまだなければ、ない値を探す）
      var last = s.getLastRow(), probe = '';
      if (last >= 2 && h.map.slotKey !== undefined) {
        var n = Math.min(50, last - 1);
        var vals = s.getRange(last - n + 1, h.map.slotKey + 1, n, 1).getValues();
        for (var i = vals.length - 1; i >= 0 && !probe; i--) probe = U.str(vals[i][0]);
      }
      var t0 = Date.now();
      var hits = findRows('slotKey', probe || 'selfcheck|none|' + U.id('T'));
      var ms = Date.now() - t0;
      var found = probe ? hits.some(function (r) { return r.slotKey === probe; }) : !hits.length;
      items.push({ key: 'recordSave.textFinder', label: label, ok: found, warn: found && ms > 5000,
        detail: (found ? (probe ? '書類の枠で記録を探せました' : '書類の枠のある記録はまだありません（探せることを確かめました）') : '書類の枠で記録を探せませんでした') + '（' + ms + 'ミリ秒）' });
    } catch (e) {
      items.push({ key: 'recordSave.textFinder', label: label, ok: false, detail: '点検できませんでした（' + U.str(e && e.message || e) + '）' });
    }
    var fits = CONTENT_BUDGET + 2000 < Db.CELL_LIMIT && History.BUDGET + 2000 < Db.CELL_LIMIT;
    items.push({ key: 'recordSave.size', label: '記録の保存：大きさの上限', ok: fits,
      detail: '記録の内容は約' + fmtNum(CONTENT_BUDGET) + '字まで・変更の記録は約' + fmtNum(History.BUDGET) + '字まで（1つのセルは' + fmtNum(Db.CELL_LIMIT) + '字まで）' });
    return items;
  }

  return {
    prepare: prepare, warm: warm, cleanContent: cleanContent, autoTitle: autoTitle, insertNew: insertNew, labelOf: labelOf,
    flatten: flatten, dateOf: dateOf, summaryOf: summaryOf, facetsOf: facetsOf,
    sizeCheck: sizeCheck, sameSaver: sameSaver, slotKey: slotKey, slotKeyOf: slotKeyOf, slotDate: slotDate, backfill: backfill, selfCheck: selfCheck,
    create: create, repeated: repeated, assertNotCopy: assertNotCopy, annotate: annotate, findRows: findRows,
    moveCheck: moveCheck, slotFor: slotFor, copyInfo: copyInfo, contentDay: contentDay,
    normalizeValue: normalizeValue,
    META_KEYS: META_KEYS, META_LABELS: META_LABELS, CONTENT_BUDGET: CONTENT_BUDGET, UNKNOWN_FIELD: UNKNOWN_FIELD
  };
})();

var GS_V_RecordSave = '6.0.0';
