/**
 * ほいくAI — 書式（入力の項目と印刷の枠）
 *
 * ・法人共通の書式（facilityId = ALL）と、園ごとの書式があります。
 * ・園の書式は、今使っている用紙（週案簿・日誌など）に合わせて項目名や印刷位置を変えられます。
 * ・標準項目（locked）は名前を変えられますが、消すことはできません（消すと自動で戻ります）。
 */
var Templates = (function () {
  var FIELD_TYPES = ['text', 'textarea', 'date', 'datetime', 'month', 'time', 'number', 'select', 'table'];

  function builtin(docType) {
    var dt = DOC_TYPES[docType];
    if (!dt) throw new AppError('書類の種類が正しくありません。');
    return {
      id: 'builtin-' + docType, facilityId: 'ALL', docType: docType, name: dt.label + '（標準）',
      fields: JSON.parse(JSON.stringify(dt.fields)), print: normalizePrint(DEFAULT_PRINT[docType] || {}),
      isDefault: true, builtin: true, version: 0, view: dt.view || 'facility'
    };
  }

  function visible(ctx) {
    return Db.all('templates').filter(function (t) {
      return !t.deleted && !hiddenFrom(t, ctx);
    });
  }

  /** 担当していない園の書式か（法人共通 ALL はだれでも見られる） */
  function hiddenFrom(t, ctx) {
    return t.facilityId !== 'ALL' && ctx.facilities.indexOf(t.facilityId) < 0;
  }

  function notFound() { return new AppError('書式が見つかりません。', 'NOT_FOUND'); }

  /**
   * ID で書式を探す。ない・消した・担当していない園の書式は、どれも同じ「書式が見つかりません」（NOT_FOUND）。
   * 権限の確かめ（canManage）より先に答えて、ある ID かどうかを答えのちがいで知られないようにする（資料の保存と同じ。見直し2・G2）
   */
  function findVisible(id, ctx) {
    id = U.str(id);
    var t = id ? Db.get('templates', id) : null;
    if (!t || t.deleted || hiddenFrom(t, ctx)) throw notFound();
    return t;
  }

  function slim(t) {
    return {
      id: t.id, facilityId: t.facilityId, docType: t.docType, name: t.name, isDefault: !!t.isDefault,
      fields: t.fields, print: t.print, note: t.note || '', updatedAt: t.updatedAt, updatedBy: t.updatedBy, version: t.version,
      conflictOf: t.conflictOf || '',
      // 書式から外した項目の名前（記録に残っている文を、その名前で出す。Approval.orphanFields。見直し1・G4）
      retiredFields: retiredOf(t.retiredFields),
      // v6（WS-A）：独自の書式だけの確認の流れ（any / director / both。空欄は法人の決まり approveRoute.custom）
      route: t.docType === 'custom' ? routeOf(t.route) : ''
    };
  }

  /** 独自の書式の確認の流れ（決まった値のほかは空欄＝法人の決まり） */
  function routeOf(v) {
    v = U.str(v).trim();
    return ['any', 'director', 'both'].indexOf(v) >= 0 ? v : '';
  }

  /** 使う書式を決める：指定 → 園のいつも使う書式 → 法人共通 → 標準 */
  function resolve(docType, facilityId, templateId, ctx) {
    var list = Db.all('templates').filter(function (t) { return !t.deleted && t.docType === docType; });
    if (templateId && templateId.indexOf('builtin-') !== 0) {
      var t = list.filter(function (x) { return x.id === templateId; })[0] || Db.get('templates', templateId);
      if (t && (t.facilityId === 'ALL' || !ctx || ctx.facilities.indexOf(t.facilityId) >= 0)) return withDefaults(t);
    }
    var own = list.filter(function (t) { return t.facilityId === facilityId; });
    var pick = own.filter(function (t) { return t.isDefault; })[0] || own[0];
    if (!pick) {
      var corp = list.filter(function (t) { return t.facilityId === 'ALL'; });
      pick = corp.filter(function (t) { return t.isDefault; })[0] || corp[0];
    }
    return pick ? withDefaults(pick) : builtin(docType);
  }

  function withDefaults(t) {
    var o = slim(t);
    // v6：見られる範囲（独自の書式だけ書式ごとに変えられる。ほかは書類の種類で決まる）
    o.view = (t.docType === 'custom' && (t.view === 'class' || t.view === 'facility')) ? t.view : ((DOC_TYPES[t.docType] || {}).view || 'facility');
    o.fields = ensureLocked(t.docType, normalizeFields(t.fields || [])).fields;
    o.print = normalizePrint(t.print || {});
    return o;
  }

  function normalizeFields(fields) {
    var seen = {};
    return (fields || []).map(function (f, i) {
      var key = U.str(f.key).trim().replace(/[^A-Za-z0-9_]/g, '');
      if (!key || seen[key]) key = 'f' + (i + 1) + '_' + Utilities.getUuid().slice(0, 4);
      seen[key] = true;
      var type = FIELD_TYPES.indexOf(f.type) >= 0 ? f.type : 'textarea';
      var o = { key: key, label: U.str(f.label).trim() || '項目' + (i + 1), type: type };
      if (f.required) o.required = true;
      if (f.locked) o.locked = true;
      if (f.hint) o.hint = U.str(f.hint);
      if (f.aiHint) o.aiHint = U.str(f.aiHint);
      if (f.stage === 'review') o.stage = 'review';
      if (f.handover) o.handover = true;
      if (type === 'select') o.options = U.list(Array.isArray(f.options) ? f.options : U.str(f.options).split(/[,、\n]/)).map(String);
      if (type === 'table') {
        var cols = (f.columns || []).map(function (c, j) {
          var col = { key: U.str(c.key).replace(/[^A-Za-z0-9_]/g, '') || 'c' + (j + 1), label: U.str(c.label) || '列' + (j + 1) };
          if (c.stage === 'review') col.stage = 'review';
          return col;
        });
        o.columns = cols.length ? cols : [{ key: 'c1', label: '内容' }];
        if (f.rows && f.rows.length) o.rows = U.list(f.rows).map(String);
        // 書式から消した・キーの変わった列の名前（その列に書いてあった文を「（今の書式にない列）担当」と出すため。見直し1）
        var have = {};
        o.columns.forEach(function (c) { have[c.key] = true; });
        var ret = (Array.isArray(f.retired) ? f.retired : []).filter(function (c) { return c && U.str(c.key) && !have[U.str(c.key)]; })
          .map(function (c) { return { key: U.str(c.key).replace(/[^A-Za-z0-9_]/g, ''), label: U.str(c.label) || U.str(c.key) }; })
          .filter(function (c) { return c.key; }).slice(-RETIRED_MAX);
        if (ret.length) o.retired = ret;
      }
      return o;
    });
  }

  /** 書式に残しておく、前の列の名前の数（表ごと） */
  var RETIRED_MAX = 20;

  /** 書式に残しておく、外した項目の名前 [{ key, label }]（形を整える） */
  function retiredOf(list) {
    return (Array.isArray(list) ? list : []).filter(function (x) { return x && U.str(x.key); })
      .map(function (x) { return { key: U.str(x.key).replace(/[^A-Za-z0-9_]/g, ''), label: U.str(x.label) || U.str(x.key) }; })
      .filter(function (x) { return x.key; }).slice(-RETIRED_MAX * 2);
  }

  /**
   * 書式を保存するとき：前の書式にあって、今の書式にない項目（外した・キーの変わった項目）の名前を残す。
   * その項目に書いてあった記録の文は消えずに残るので（RecordSave.cleanContent）、画面・印刷・書き出しで、その名前で出す（見直し1・G4）
   */
  function retireFields(prior, fields) {
    var have = {};
    fields.forEach(function (f) { have[f.key] = true; });
    var ret = retiredOf(prior && prior.retiredFields);
    normalizeFields((prior && prior.fields) || []).forEach(function (f) {
      if (have[f.key]) return;
      ret = ret.filter(function (x) { return x.key !== f.key; });
      ret.push({ key: f.key, label: f.label });
    });
    return ret.filter(function (x) { return !have[x.key]; }).slice(-RETIRED_MAX * 2);
  }

  /**
   * 書式を保存するとき：前の書式の表にあって、今の書式にない列（消した・名前を変えてキーが変わった列）の名前を retired に残す。
   * その列に書いてあった記録の文は消えずに残るので（RecordSave.cleanContent）、画面・印刷・書き出しで、その名前で出す（見直し1）
   */
  function retireColumns(prevFields, fields) {
    var prev = {};
    (prevFields || []).forEach(function (f) { if (f && f.type === 'table') prev[f.key] = f; });
    fields.forEach(function (f) {
      var p = prev[f.key];
      if (f.type !== 'table' || !p) return;
      var have = {};
      (f.columns || []).forEach(function (c) { have[c.key] = true; });
      var ret = (f.retired || []).slice();
      ((p.columns || []).concat(p.retired || [])).forEach(function (c) {
        if (!c || !c.key || have[c.key]) return;
        ret = ret.filter(function (x) { return x.key !== c.key; });
        ret.push({ key: c.key, label: U.str(c.label) || c.key });
      });
      ret = ret.filter(function (x) { return !have[x.key]; }).slice(-RETIRED_MAX);
      if (ret.length) f.retired = ret; else delete f.retired;
    });
    return fields;
  }

  /**
   * 標準項目が消えていたら戻す。
   * v6：標準項目の印（stage＝振り返りで書く項目・handover＝引き継ぎに出す項目）を、保存済みの書式にも読むたびに写す。
   * 表の列は、v6 で足した「振り返りで書く列」（stage: 'review'）だけを足す（園が消した、もとからある列は戻さない）。
   * そのため、保存済みの週案の書式にも「実際・変更」の列が加わり、印刷（表ごと印刷する枠・一覧の印刷）にもその列が出る。
   * 園の用紙の枠に合わせる（列の枠・倍率・試し刷り）のは WS-E（spec 5.4・H6）
   */
  function ensureLocked(docType, fields) {
    var dt = DOC_TYPES[docType];
    var added = [];
    if (!dt) return { fields: fields, added: added };
    dt.fields.forEach(function (std) {
      var same = fields.filter(function (x) { return x.key === std.key; })[0];
      if (same) {
        if (std.stage && !same.stage) same.stage = std.stage;
        if (std.handover) same.handover = true;
        if (std.type === 'table' && same.type === 'table' && same.columns) {
          (std.columns || []).forEach(function (c) {
            var col = same.columns.filter(function (x) { return x.key === c.key; })[0];
            if (col && c.stage && !col.stage) col.stage = c.stage;
            if (!col && c.stage === 'review') same.columns.push(JSON.parse(JSON.stringify(c)));
            // 園が消した標準の列：その列に書いてあった文を「（今の書式にない列）担当」と出せるように、名前だけ残す（見直し1）
            else if (!col && !(same.retired || []).some(function (x) { return x.key === c.key; })) (same.retired = same.retired || []).push({ key: c.key, label: c.label });
          });
        }
      }
      if (!std.locked) return;
      var f = same;
      if (!f) {
        fields.push(JSON.parse(JSON.stringify(std)));
        added.push(std.label);
      } else {
        f.locked = true;
        f.required = true;
        if (std.type === 'table' && f.type !== 'table') { f.type = 'table'; f.columns = std.columns; f.rows = std.rows; }
      }
    });
    return { fields: fields, added: added };
  }

  function normalizePrint(p) {
    p = p || {};
    var paper = PAPERS[p.paper] ? p.paper : 'A4';
    return {
      paper: paper,
      orientation: p.orientation === 'landscape' ? 'landscape' : 'portrait',
      offsetX: Number(p.offsetX) || 0,
      offsetY: Number(p.offsetY) || 0,
      // v6（spec 2.4）：試し刷りで合わせた倍率（0.95〜1.05。ないときは 1）。印刷で使うのは WS-E（print.html）
      scale: printScale(p.scale),
      fontMax: Number(p.fontMax) || 10.5,
      fontMin: Number(p.fontMin) || 6,
      frame: p.frame !== false,
      labels: p.labels !== false,
      stamps: p.stamps && p.stamps.length ? U.list(p.stamps) : ['園長', '主任', '担任'],
      bgFileId: p.bgFileId || '',
      // 「枠ごとに切り取って貼る」の大きさ（項目ごとの { w, h } mm）。用紙の枠（boxes）とは別に持つ（見直し1：切り貼りの大きさを
      // 保存しても、用紙の枠に合わせて印刷するときの枠はふえない・変わらない）
      paste: pasteSizes(p.paste),
      boxes: (p.boxes || []).map(function (b, i) {
        return {
          id: b.id || 'b' + (i + 1), field: U.str(b.field), row: b.row === undefined || b.row === null || b.row === '' ? null : Number(b.row),
          col: b.col || null, x: round(b.x), y: round(b.y), w: Math.max(3, round(b.w)), h: Math.max(3, round(b.h)),
          fontMax: b.fontMax ? Number(b.fontMax) : null, label: b.label ? U.str(b.label) : ''
        };
      }).filter(function (b) { return b.field; })
    };
  }

  function round(v) { return Math.round((Number(v) || 0) * 10) / 10; }

  /** 切り貼りの大きさ（項目のキー → { w, h }）。3〜400mm におさめ、キーは書式の項目のキーの形だけ */
  function pasteSizes(v) {
    var out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    Object.keys(v).slice(0, 60).forEach(function (k) {
      var key = U.str(k).replace(/[^A-Za-z0-9_]/g, '');
      var s = v[k];
      if (!key || !s || typeof s !== 'object') return;
      var w = round(s.w), h = round(s.h);
      if (!(w > 0) || !(h > 0)) return;
      out[key] = { w: Math.min(400, Math.max(3, w)), h: Math.min(400, Math.max(3, h)) };
    });
    return out;
  }

  /** 印刷の倍率：0.95〜1.05 におさめる（小数第3位まで）。数でないときは 1 */
  function printScale(v) {
    var n = Number(v);
    if (v === '' || v === null || v === undefined || !isFinite(n) || n <= 0) return 1;
    return Math.round(Math.min(1.05, Math.max(0.95, n)) * 1000) / 1000;
  }

  function canManage(ctx, facilityId) {
    if (facilityId === 'ALL') return ctx.can.manageCorp;
    return ctx.can.manageTemplates && ctx.facilities.indexOf(facilityId) >= 0;
  }

  function list(p, ctx) {
    var rows = visible(ctx);
    if (p.docType) rows = rows.filter(function (t) { return t.docType === p.docType; });
    if (p.facilityId) rows = rows.filter(function (t) { return t.facilityId === p.facilityId || t.facilityId === 'ALL'; });
    return rows.map(slim);
  }

  function get(p, ctx) {
    if (U.str(p.id).indexOf('builtin-') === 0) return builtin(p.id.slice(8));
    var t = findVisible(p.id, ctx);
    var o = withDefaults(t);
    o.canEdit = canManage(ctx, t.facilityId);
    return o;
  }

  function save(p, ctx) {
    var t = p.template || {};
    var docType = t.docType;
    if (!DOC_TYPES[docType]) throw new AppError('書類の種類を選んでください。');
    var facilityId = t.facilityId || ctx.facilityId;
    Auth.assert(canManage(ctx, facilityId), facilityId === 'ALL' ? '法人共通の書式を変えられるのは本部・管理者です。' : '書式を変えられるのは主任・園長です。');
    var fixed = ensureLocked(docType, normalizeFields(t.fields || DOC_TYPES[docType].fields));
    var prior = t.id && U.str(t.id).indexOf('builtin-') !== 0 ? Db.get('templates', t.id) : null;
    // 担当していない園の書式の ID は、ない ID と同じ答え（見直し2・G2）。消した書式は今までどおり（ゴミ箱から戻すと直した内容が残る）
    if (prior && hiddenFrom(prior, ctx)) throw notFound();
    if (prior) retireColumns(normalizeFields(prior.fields || []), fixed.fields);
    var rec = {
      facilityId: facilityId, docType: docType, name: U.str(t.name).trim() || DOC_TYPES[docType].label,
      fields: fixed.fields, print: normalizePrint(t.print), note: U.str(t.note),
      retiredFields: prior ? retireFields(prior, fixed.fields) : [],
      updatedAt: U.now(), updatedBy: ctx.email
    };
    if (docType === 'custom') rec.route = routeOf(t.route);
    // 独自の書式だけ「見られる範囲」を選べる（class＝担当クラスの書類 / facility＝園全体の書類。spec 1.2。WS-B）
    if (docType === 'custom' && t.view !== undefined) rec.view = t.view === 'class' ? 'class' : 'facility';
    var id = t.id && U.str(t.id).indexOf('builtin-') !== 0 ? t.id : '';
    if (!id) {
      rec.id = U.id('T');
      rec.version = 1;
      rec.deleted = false;
      var hasDefault = Db.all('templates').some(function (x) { return !x.deleted && x.docType === docType && x.facilityId === facilityId && x.isDefault; });
      rec.isDefault = t.isDefault !== undefined ? !!t.isDefault : !hasDefault;
      Db.insert('templates', rec);
      History.add(ctx, 'templates', rec.id, facilityId, '作成', {}, flat(rec), ['name', 'fields', 'print']);
      Logs.op(ctx, '書式を作成', rec.id, rec.name, facilityId === 'ALL' ? '' : facilityId);
      id = rec.id;
    } else {
      // 読む → 版を比べる → 書く を、ロックの中でまとめて行う（同じ時に保存した2人が、どちらも「版が同じ」と判断しないように）
      var copied = Db.withLock(function () { return updateExisting(id, t, rec, fixed, ctx); }, ['templates']);
      if (copied) return copied;
    }
    if (t.isDefault) setDefault({ id: id }, ctx);
    var out = get({ id: id }, ctx);
    out.addedLocked = fixed.added;
    return out;
  }

  /** 今ある書式を書き換える。ほかの人が先に保存していたら「（別保存）」を作ってそれを返す（書き換えたときは null） */
  function updateExisting(id, t, rec, fixed, ctx) {
    var before = Db.get('templates', id);
    if (!before || hiddenFrom(before, ctx)) throw notFound();
    Auth.assert(canManage(ctx, before.facilityId));
    var cur = Number(before.version) || 1;
    var changed = History.diff(flat(before), flat(rec)).filter(function (k) {
      return ['name', 'fields', 'print', 'note', 'facilityId', 'route'].indexOf(k) >= 0 || (k === 'view' && rec.view !== undefined);
    });
    var base = t.version;
    if (changed.length && base !== undefined && base !== null && base !== '' && Number(base) !== cur) {
      // 開いたあとに、ほかの人がこの書式を保存していた → 上書きせずに「（別保存）」として同じ園に作る
      rec.id = U.id('T');
      rec.facilityId = before.facilityId;
      rec.name = rec.name + '（別保存）';
      rec.version = 1;
      rec.deleted = false;
      rec.isDefault = false;
      rec.conflictOf = id;
      Db.insert('templates', rec);
      History.add(ctx, 'templates', rec.id, rec.facilityId, '作成（別保存）', {}, flat(rec), ['name', 'fields', 'print']);
      Logs.op(ctx, '同時に直されたため書式を別に保存', rec.id, rec.name + '（元の書式：' + id + '）', rec.facilityId === 'ALL' ? '' : rec.facilityId);
      var copy = get({ id: rec.id }, ctx);
      copy.addedLocked = fixed.added;
      copy.conflict = {
        originalId: id, originalName: before.name, copyId: rec.id,
        savedBy: userName(before.updatedBy), savedAt: before.updatedAt, savedByMe: before.updatedBy === ctx.email
      };
      return copy;
    }
    if (changed.length) {
      rec.version = cur + 1;
      Db.update('templates', id, rec);
      History.add(ctx, 'templates', id, before.facilityId, '更新', flat(before), flat(rec), changed);
      Logs.op(ctx, '書式を更新', id, rec.name, before.facilityId === 'ALL' ? '' : before.facilityId);
    }
    return null;
  }

  function userName(email) {
    if (!email) return '';
    var u = Db.get('users', email);
    return u && u.name ? u.name : email;
  }

  function flat(t) {
    return {
      name: t.name, facilityId: t.facilityId, note: t.note || '',
      fields: JSON.stringify(t.fields || []), print: JSON.stringify(t.print || {}), route: U.str(t.route), view: t.view || ''
    };
  }

  function setDefault(p, ctx) {
    var t = findVisible(p.id, ctx);
    Auth.assert(canManage(ctx, t.facilityId));
    Db.all('templates').forEach(function (x) {
      if (x.docType === t.docType && x.facilityId === t.facilityId && !x.deleted) {
        var want = x.id === t.id;
        if (!!x.isDefault !== want) Db.update('templates', x.id, { isDefault: want });
      }
    });
    Db.invalidate('書式');
    return true;
  }

  /**
   * 書式を複製する。元にできるのは、見られる書式（標準・法人共通・担当する園の書式）だけ。
   * ほかの園の書式（表の行に子どもの名前・選ぶ項目に職員の名前・用紙の写真が入っていることがある）は、ない ID と同じ「書式が見つかりません」（見直し2・G2）
   */
  function duplicate(p, ctx) {
    var sid = U.str(p.id);
    var src = sid.indexOf('builtin-') === 0 ? builtin(sid.slice(8)) : withDefaults(findVisible(sid, ctx));
    var facilityId = p.facilityId || ctx.facilityId;
    return save({ template: {
      docType: src.docType, facilityId: facilityId, name: (p.name || src.name.replace(/（標準）$/, '') + '（' + facilityName(facilityId) + '用）'),
      fields: src.fields, print: src.print, note: src.note, isDefault: true
    } }, ctx);
  }

  function facilityName(id) {
    if (id === 'ALL') return '法人共通';
    var f = Db.get('facilities', id);
    return f ? f.name : id;
  }

  function remove(p, ctx) {
    var t = findVisible(p.id, ctx);
    Auth.assert(canManage(ctx, t.facilityId));
    Db.update('templates', p.id, { deleted: true, isDefault: false, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'templates', p.id, t.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '書式を削除', p.id, t.name, t.facilityId === 'ALL' ? '' : t.facilityId);
    return true;
  }

  /** 印刷枠だけ保存（印刷画面の「この大きさを書式に保存」） */
  function saveBoxes(p, ctx) {
    var t = get({ id: p.id }, ctx);
    if (t.builtin) throw new AppError('標準の書式は変更できません。「書式の登録」で園用の書式を作ってから保存してください。');
    if (p.version !== undefined) t.version = p.version;
    t.print.boxes = p.boxes || t.print.boxes;
    // 切り貼りの大きさ（用紙の枠とは別。送られた項目だけを今の値に足す）
    if (p.paste && typeof p.paste === 'object') t.print.paste = Object.assign({}, t.print.paste || {}, p.paste);
    if (p.offsetX !== undefined) t.print.offsetX = p.offsetX;
    if (p.offsetY !== undefined) t.print.offsetY = p.offsetY;
    // 用紙合わせ（かんたん）の倍率の補正（WS-E。0.95〜1.05 におさめるのは normalizePrint の printScale）
    if (p.scale !== undefined) t.print.scale = p.scale;
    return save({ template: t }, ctx);
  }

  /** 用紙の写真（背景）を保存 */
  function saveBackground(p, ctx) {
    if (!U.str(p.id)) throw new AppError('先に書式を保存してください。');
    var t = findVisible(p.id, ctx);
    Auth.assert(canManage(ctx, t.facilityId));
    var m = /^data:([^;]+);base64,(.*)$/.exec(p.dataUrl || '');
    if (!m) throw new AppError('画像を読み取れませんでした。');
    var blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], 'form_' + t.id + '.jpg');
    var file = Folders.get(['書式の画像']).createFile(blob);
    var print = normalizePrint(t.print);
    print.bgFileId = file.getId();
    Db.update('templates', t.id, { print: print, updatedAt: U.now(), updatedBy: ctx.email });
    return { bgFileId: file.getId() };
  }

  function background(p, ctx) {
    var t = get({ id: p.id }, ctx);
    if (!t.print.bgFileId) return { dataUrl: '' };
    try {
      var blob = DriveApp.getFileById(t.print.bgFileId).getBlob();
      return { dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
    } catch (e) {
      return { dataUrl: '' };
    }
  }

  /**
   * AIで書式を読み取る：用紙の写真・PDF、または文章の説明から、項目と印刷枠の案を作る
   * 写真・PDF はそのまま AI の会社に送るので（記入していない用紙のはず。名前の置き換えはできない）、
   * 法人の設定 aiFiles が ask で、使う人がその場で選んだ（consent:true）ときだけ（spec 1.3）。説明の文は名前を置き換えて送る
   */
  function aiPropose(p, ctx) {
    var docType = DOC_TYPES[p.docType] ? p.docType : 'custom';
    var fid = p.facilityId || ctx.facilityId;
    Auth.assert(canManage(ctx, fid), fid === 'ALL' ? '法人共通の書式を作れるのは本部・管理者です。' : '書式を作れるのは主任・園長・本部です。');
    var files = (p.files || []).filter(function (f) { return f && f.dataUrl; });
    if (files.length) {
      if (!Ai.filesAllowed()) throw new AppError(ERROR_TEXT.FILE_AI_OFF, 'FILE_AI_OFF');
      if (p.consent !== true) throw new AppError(ERROR_TEXT.NEEDS_CONSENT, 'NEEDS_CONSENT', { kind: 'file' });
    }
    var dt = DOC_TYPES[docType];
    var paper = PAPERS[p.paper] ? p.paper : 'A4';
    var orientation = p.orientation === 'landscape' ? 'landscape' : 'portrait';
    var size = PAPERS[paper];
    var W = orientation === 'landscape' ? size.h : size.w;
    var H = orientation === 'landscape' ? size.w : size.h;
    var std = dt.fields.map(function (f) {
      return '- key: ' + f.key + ' / 名前: ' + f.label + ' / 形式: ' + f.type + (f.locked ? ' / 必須' : '') +
        (f.rows ? ' / 行: ' + f.rows.join(',') : '') + (f.columns ? ' / 列: ' + f.columns.map(function (c) { return c.key + '(' + c.label + ')'; }).join(',') : '');
    }).join('\n');
    // 決まった指示と標準項目は置き換えない。園からのメモ（p.text）は名前を置き換えて送る
    var T = Ai.trusted;
    var prompt = [
      T([
        'あなたは保育園の書類（週案簿・日誌・報告書など）の書式を読み取り、入力アプリの「項目」と「印刷する枠」に変換する担当です。',
        'この書式は「' + dt.label + '」です。用紙は ' + paper + '・' + (orientation === 'landscape' ? '横向き' : '縦向き') + '（幅' + W + 'mm × 高さ' + H + 'mm）です。',
        '',
        '# アプリの標準項目',
        std,
        '',
        '# やること',
        '1. 用紙にある記入欄を、上から順に項目として並べる。標準項目と同じ意味の欄には同じ key を使い、名前（label）は用紙に書かれている言葉にする。',
        '2. 標準項目にない欄は、新しい key（英小文字と数字）を作り、形式（text / textarea / date / select / table）を選ぶ。',
        '3. 曜日ごとの表など、表になっている欄は table とし、rows（行の見出し）と columns（列の key と label）を書く。',
        '4. 記入欄（文字を書く空白部分）の位置を、用紙の左上を原点として、用紙の幅・高さに対する割合（0〜100）で boxes に書く。見出しの文字の部分は含めない。',
        '   表のセルごとに枠がある場合は、field に表の key、row に行番号（0から）、col に列の key を入れた枠を作る。表全体で1つの枠でもよい。',
        '5. 読み取れなかった点や、確認してほしい点を notes に短く書く。'
      ].join('\n')),
      p.text ? T('\n# 書式についての説明（園からのメモ）') + '\n' + p.text : '',
      '',
      T([
        '# 出力（JSONのみ）',
        '{"name":"書式の名前","fields":[{"key":"","label":"","type":"","hint":"","rows":[],"columns":[{"key":"","label":""}],"options":[]}],',
        ' "boxes":[{"field":"key","row":null,"col":null,"x":0,"y":0,"w":0,"h":0}],"notes":""}'
      ].join('\n'))
    ].join('\n');
    var messages = [{ role: 'user', content: files.length ? Ai.contentWithFiles(prompt, files) : prompt }];
    // 1つの記録に結びつかないので、その人が扱える園の名前すべてを置き換える（法人共通の書式も同じ）
    var scope = Mask.scope(ctx, fid === 'ALL' ? '' : fid);
    var send = { mask: Mask.build(scope), facilityIds: scope };
    if (files.length) send.files = 'consented';
    var res, data;
    try {
      res = Ai.chat(messages, { feature: 'template', json: true, send: send });
      data = U.extractJson(res.text);
    } catch (e) {
      Logs.ai(ctx, { feature: '書式の読み取り', facilityId: fid === 'ALL' ? '本部' : fid, instruction: '用紙から書式を作る（' + dt.label + '）', input: p.text || '（画像・PDF ' + files.length + '件）', output: res ? res.text : undefined, res: res, err: e });
      throw e;
    }
    var fields = normalizeFields(data.fields || []);
    var fixed = ensureLocked(docType, fields);
    var keys = {};
    fixed.fields.forEach(function (f) { keys[f.key] = true; });
    var boxes = (data.boxes || []).filter(function (b) { return keys[b.field]; }).map(function (b) {
      var pct = function (v) { v = Number(v) || 0; return v <= 1 && v > 0 ? v * 100 : v; };
      return {
        field: b.field, row: b.row === undefined ? null : b.row, col: b.col || null,
        x: pct(b.x) * W / 100, y: pct(b.y) * H / 100, w: pct(b.w) * W / 100, h: pct(b.h) * H / 100
      };
    });
    Logs.ai(ctx, {
      feature: '書式の読み取り', facilityId: fid === 'ALL' ? '本部' : fid, instruction: '用紙から書式を作る（' + dt.label + '・' + paper + '）',
      input: (p.text || '') + (files.length ? '\n（画像・PDF ' + files.length + '件）' : ''),
      output: res.text, res: res
    });
    return {
      template: {
        docType: docType, facilityId: p.facilityId || ctx.facilityId,
        name: U.str(data.name) || dt.label, fields: fixed.fields,
        print: normalizePrint({ paper: paper, orientation: orientation, boxes: boxes })
      },
      addedLocked: fixed.added,
      notes: U.str(data.notes)
    };
  }

  return {
    builtin: builtin, resolve: resolve, list: list, get: get, save: save, setDefault: setDefault,
    duplicate: duplicate, remove: remove, saveBoxes: saveBoxes, saveBackground: saveBackground,
    background: background, aiPropose: aiPropose, normalizePrint: normalizePrint, visible: visible, slim: slim,
    withDefaults: withDefaults, normalizeFields: normalizeFields, ensureLocked: ensureLocked
  };
})();

var GS_V_Templates = '6.0.0';
