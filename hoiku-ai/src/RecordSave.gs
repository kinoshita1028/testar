/**
 * ほいくAI — 記録の保存の下ごしらえ（内容を書式に合わせて整える・タイトル・新しい記録を作る）
 *
 * v6 で Records.gs から移しました（中身は今までと同じ。新しい記録を作るときはロックの中で行います）。
 * 同じ保存の二重送信・書類の枠（slotKey）・大きさの確かめは WS-E が入れます（spec 5.6・5.7）。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordSave = (function () {
  var META_KEYS = ['title', 'classId', 'date', 'templateId'];
  var META_LABELS = { title: 'タイトル', classId: 'クラス', date: '日付', templateId: '書式', status: '状態', deleted: '削除', conflictCopy: '別保存' };

  function flatten(rec, content) {
    var o = {};
    META_KEYS.forEach(function (k) { o[k] = rec[k] === undefined ? '' : rec[k]; });
    Object.keys(content || {}).forEach(function (k) {
      var v = content[k];
      o['c.' + k] = v && typeof v === 'object' ? JSON.stringify(v) : U.str(v);
    });
    return o;
  }

  /** 書類の日付（一覧の並び・期間の絞り込みに使う） */
  function dateOf(docType, content, fallback) {
    var dt = DOC_TYPES[docType] || DOC_TYPES.custom;
    var v = U.str(content[dt.dateKey] || content.date || '');
    if (/^\d{4}-\d{2}$/.test(v)) v += '-01';
    v = v.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : (fallback || U.today());
  }

  function autoTitle(docType, content, classId, date) {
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
      default: return c.title || U.md(date) + 'の書類';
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
      // 引き継ぎに出す項目（連絡・引き継ぎ）が書いてあるか：ホームの「今日の引き継ぎ n件」を、記録の内容を読まずに数えるため（WS-B）
      if (f.handover && U.str(v).trim()) o.handover = true;
      if (f.type === 'select') o[f.key] = U.str(v);
      if (f.type === 'datetime') {
        var m = /T(\d{2})/.exec(U.str(v));
        if (m) o.hour = Number(m[1]);
      }
    });
    return o;
  }

  /** 入力された内容を書式の項目に合わせて整える */
  function cleanContent(fields, content) {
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
        out[f.key] = U.str(v);
      }
    });
    // 書式から外した項目の内容も、念のため残す
    Object.keys(content).forEach(function (k) { if (out[k] === undefined && content[k]) out[k] = content[k]; });
    return out;
  }

  /** 画面から届いた内容を、保存する形に整える */
  function prepare(p, ctx, existing) {
    // 書類の種類は、あとから変えない（今ある記録は、その記録の種類のまま。WS-E の prepare と同じ）
    var docType = existing ? existing.docType : p.docType;
    var facilityId = existing ? existing.facilityId : (p.facilityId || ctx.facilityId);
    Auth.assertFacility(ctx, facilityId);
    var tpl = Templates.resolve(docType, facilityId, p.templateId || (existing && existing.templateId), ctx);
    var content = cleanContent(tpl.fields, p.content);
    var classId = p.classId !== undefined ? U.str(p.classId) : (existing ? existing.classId : '');
    if (classId) {
      var cls = Db.all('classes').filter(function (c) { return c.id === classId; })[0];
      if (!cls || cls.facilityId !== facilityId) classId = '';
    }
    // 作れる園・種類・担当クラスの決まり（WS-B：Access.assertSave。CLASS_NOT_MINE・本部の方は見るだけ・本部の書類）
    Access.assertSave(ctx, existing, facilityId, docType, classId, tpl);
    var date = dateOf(docType, content, existing ? existing.date : U.today());
    var title = U.str(p.title).trim() || autoTitle(docType, content, classId, date);
    var now = U.now();
    var meta = {
      facilityId: facilityId, classId: classId, docType: docType, templateId: tpl.builtin ? '' : tpl.id,
      date: date, title: title, summary: summaryOf(tpl.fields, content), facets: facetsOf(tpl.fields, content),
      updatedBy: ctx.email, updatedAt: now
    };
    return { tpl: tpl, content: content, meta: meta, now: now };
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
   * 新しい記録として保存（opts.conflictOf があれば「別保存」）。
   * v6：ほかの保存と混ざらないように、記録・記録の内容のロックの中で書く（すでにロックの中なら、そのまま）
   */
  function insertNew(d, ctx, opts) {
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
      // v6 のコードが作った行なので、はじめから v6 の行（Approval.stamps が「更新中」とみなさない。spec 1.6）。
      // 書類の枠（slotKey）・内容の版・指紋を保存のときに書くのは WS-E（それまでは v6への更新を動かすと埋まる）
      meta.schemaV = 6;
      // 内容の版と指紋（bodyVersion・contentHash）は WS-A の RecordLife.contentStamp
      Db.insert('bodies', Object.assign({ id: id, content: d.content }, RecordLife.contentStamp(d.content, 1)));
      Db.insert('records', meta);
      var flatAfter = flatten(meta, d.content);
      History.add(ctx, 'records', id, meta.facilityId, opts.conflictOf ? '作成（別保存）' : '作成', {}, flatAfter, Object.keys(flatAfter).filter(function (k) { return flatAfter[k] !== ''; }));
      Logs.op(ctx, opts.conflictOf ? '同時に直されたため別に保存' : '記録を作成', id,
        DOC_TYPES[meta.docType].label + '：' + meta.title + (opts.conflictOf ? '（元の記録：' + opts.conflictOf + '）' : ''), meta.facilityId);
      return id;
    }, ['records', 'bodies']);
  }

  function labelOf(k, tpl) {
    if (META_LABELS[k]) return META_LABELS[k];
    if (k.indexOf('c.') === 0 && tpl) {
      var f = tpl.fields.filter(function (x) { return x.key === k.slice(2); })[0];
      if (f) return f.label;
    }
    return k;
  }

  /* ---------- v6 で足すもの（WS-E fills these in） ---------- */

  /** 保存の前に、セルに入りきるかを確かめる（TOO_LONG はいちばん長い項目を伝える） */
  function sizeCheck(content, tpl) {
    // WS-E fills this in（spec 5.7）。いまは今までどおり、書くときに Db が確かめる
  }

  /** 同じ人の同じ保存のくり返し（通信のやり直し）か */
  function sameSaver(rec, p, ctx) {
    // WS-E fills this in（saveId・prevSaveId）
    return false;
  }

  /** 書類の枠：日誌・週案・月案の元の記録は「種類|クラス|日付」、ほかは空 */
  function slotKey(rec) {
    // WS-E fills this in（保存のときに書く・同じ枠の2つ目を別保存にする）
    if (!rec || rec.conflictOf || ['diary', 'weekly', 'monthly'].indexOf(rec.docType) < 0) return '';
    return rec.docType + '|' + U.str(rec.classId) + '|' + U.str(rec.date);
  }

  /**
   * v6 への更新：記録1件分（spec 2.7）。Setup.migrateV6 がロックの中で、Approval.migrate のあとに呼ぶ。
   * 書類の枠（slotKey）・内容の版（bodyVersion = version）・内容の指紋（contentHash）を足し、最後に schemaV = 6（この行の更新が終わった印）。
   * → 記録の行に書く patch。同じ記録に2回呼ばれても同じ結果になる（Setup が、今の値と同じものは書かない）
   */
  function backfill(rec, tx) {
    // WS-E は、slotKey の決まりを変えるときにここも合わせる（いまは slotKey() の決まりのまま）
    var body = tx && tx.body ? tx.body() : null;
    if (body) {
      tx.saveBody({
        bodyVersion: Number(rec.version) || 1,
        contentHash: U.sha256Hex(U.canonicalJson(body.content || {}))
      });
    }
    return { slotKey: slotKey(rec), schemaV: 6 };
  }

  /** 動作の点検（SelfTest.run から呼ぶ）→ [{ key, label, ok, warn, detail }] */
  function selfCheck() {
    // WS-E fills this in（TextFinder で slotKey を探せるか）
    return [];
  }

  return {
    prepare: prepare, warm: warm, cleanContent: cleanContent, autoTitle: autoTitle, insertNew: insertNew, labelOf: labelOf,
    flatten: flatten, dateOf: dateOf, summaryOf: summaryOf, facetsOf: facetsOf,
    sizeCheck: sizeCheck, sameSaver: sameSaver, slotKey: slotKey, backfill: backfill, selfCheck: selfCheck,
    META_KEYS: META_KEYS, META_LABELS: META_LABELS
  };
})();

var GS_V_RecordSave = '6.0.0';
