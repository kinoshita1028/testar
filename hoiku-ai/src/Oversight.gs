/**
 * ほいくAI — 復元・利用記録の確認・園の状況（本部・経営層向け）
 */

/** 変更履歴から選んだ項目だけ元に戻す・削除したものを戻す */
var Restore = (function () {
  var RESTORABLE = {
    templates: ['name', 'fields', 'print', 'note', 'facilityId'],
    materials: ['facilityId', 'category', 'title', 'text', 'summary', 'tags'],
    facilities: ['name', 'kind', 'address', 'tel', 'director', 'policy', 'order', 'active'],
    classes: ['name', 'age', 'teachers', 'count', 'order', 'active', 'facilityId'],
    children: ['name', 'kana', 'nickname', 'classId', 'active', 'facilityId'],
    users: ['name', 'facilityId', 'role', 'classIds', 'status', 'scope', 'auditor', 'auditScope']
  };

  function list(p, ctx) {
    var row = assertEntity(p.entity, p.id, ctx);
    var tpl = null;
    if (p.entity === 'records') tpl = Templates.resolve(row.docType, row.facilityId, row.templateId, ctx);
    return History.listFor(p.entity, p.id).map(function (h) {
      var keys = U.list(h.fields);
      return {
        id: h.id, part: h.part, at: h.at, name: h.name, email: h.email, action: h.action,
        items: keys.map(function (k) {
          return {
            key: k, label: p.entity === 'records' ? Records.labelOf(k, tpl) : k,
            before: (h.before || {})[k], after: (h.after || {})[k],
            restorable: canRestoreKey(p.entity, k) && (p.entity !== 'users' || ctx.role === 'admin' || USER_ADMIN_KEYS.indexOf(k) < 0)
          };
        })
      };
    });
  }

  function canRestoreKey(entity, k) {
    if (entity === 'records') return k.indexOf('c.') === 0 || ['title', 'classId', 'date'].indexOf(k) >= 0;
    return (RESTORABLE[entity] || []).indexOf(k) >= 0;
  }

  /** 変更の記録を見られる種類 */
  var ENTITIES = ['records', 'templates', 'materials', 'facilities', 'classes', 'children', 'users', 'threads'];

  /**
   * 変更の記録の対象を確かめる（WS-B：spec 1.2）。種類と役割を先に確かめてから行を読み、
   * 見られないもの（ほかの園・ほかの人の相談・見られない記録）は、ないときと同じ NOT_FOUND で答える（IDで探られないように）
   */
  function assertEntity(entity, id, ctx) {
    if (ENTITIES.indexOf(entity) < 0) throw new AppError('この種類の変更の記録はありません。');
    if (entity === 'users') Auth.assert(ctx.can.manageUsers, '職員の変更の記録を見られるのは園長・本部・管理者です。');
    var row = id ? Db.get(entity, id) : null;
    // 記録は、見られないときも「見つからない」と同じにする
    if (entity === 'records') return Access.assertView(ctx, row);
    var hidden = function () { return new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND'); };
    if (!row) throw hidden();
    var fid = entity === 'facilities' ? row.id : row.facilityId;
    if (entity === 'threads') { if (row.email !== ctx.email) throw hidden(); }
    else if (fid === 'ALL') Auth.assert(ctx.can.manageCorp || entity === 'materials');
    else if (ctx.role !== 'admin' && ctx.facilities.indexOf(fid) < 0) throw hidden();
    return row;
  }

  /** 職員の項目のうち、権限にかかわるもの（管理者だけが戻せる） */
  var USER_ADMIN_KEYS = ['role', 'facilityId', 'scope', 'auditor', 'auditScope', 'status'];

  /** 戻す操作そのものができるか（保存するときと同じ決まり） */
  function assertRestorer(entity, row, ctx) {
    if (entity === 'templates') Auth.assert(row.facilityId === 'ALL' ? ctx.can.manageCorp : ctx.can.manageTemplates, '書式を元に戻せるのは主任・園長・本部です。');
    else if (entity === 'materials') Auth.assert(Materials.canEdit(ctx, row), 'この資料を元に戻す権限がありません。');
    else if (entity === 'classes') Auth.assert(ctx.can.manageClasses, 'クラスを元に戻せるのは主任・園長です。');
    else if (entity === 'children') Auth.assert(ctx.can.manageChildren, '園児を元に戻せるのは主任・園長です。');
    else if (entity === 'facilities') Auth.assert((ctx.can.manageFacilities || ctx.role === 'director') && (ctx.role === 'admin' || ctx.facilities.indexOf(row.id) >= 0), '園の情報を元に戻す権限がありません。');
    else if (entity === 'users') {
      Auth.assert(ctx.can.manageUsers, '職員の情報を元に戻せるのは園長・本部・管理者です。');
      if (ctx.role !== 'admin') {
        Auth.assert(['admin', 'hq'].indexOf(Auth.roleKey(row.role)) < 0, 'この職員の情報を元に戻せるのは管理者です。');
        Auth.assertFacility(ctx, row.facilityId);
      }
    } else if (entity !== 'threads') throw new AppError('元に戻せない種類です。');
  }

  /** その値に戻してよいか（範囲の外の園へ移す・権限を広げる、は不可） */
  function canRestoreValue(entity, row, k, v, ctx) {
    var isAdmin = ctx.role === 'admin';
    if (entity === 'users') {
      if (USER_ADMIN_KEYS.indexOf(k) >= 0 && !isAdmin) return false;
      return true;
    }
    if (k === 'facilityId') {
      v = U.str(v);
      if (v === 'ALL') return (entity === 'templates' || entity === 'materials') && ctx.can.manageCorp;
      return !!v && (isAdmin || ctx.facilities.indexOf(v) >= 0);
    }
    if (entity === 'children' && k === 'classId' && v) {
      var cls = Db.get('classes', U.str(v));
      return !!cls && cls.facilityId === row.facilityId && ctx.facilities.indexOf(cls.facilityId) >= 0;
    }
    return true;
  }

  /** 選んだ項目を「変更前」の内容に戻す */
  function apply(p, ctx) {
    var entry = History.getEntry(p.historyId, p.part);
    // 見られない対象の変更の記録と同じ答え方にする（WS-B）
    if (!entry) throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
    var keys = (p.keys || []).filter(function (k) { return canRestoreKey(entry.entity, k); });
    if (!keys.length) throw new AppError('元に戻す項目を選んでください。');
    var row = assertEntity(entry.entity, entry.entityId, ctx);
    if (entry.entity === 'records') return { record: Records.restoreFields(entry, keys, ctx) };

    assertRestorer(entry.entity, row, ctx);
    var patch = {};
    var before = {};
    var refused = [];
    keys.forEach(function (k) {
      var v = (entry.before || {})[k];
      if (v === undefined) v = '';
      if (entry.entity === 'templates' && (k === 'fields' || k === 'print')) v = U.parseJson(v, k === 'fields' ? [] : {});
      if (!canRestoreValue(entry.entity, row, k, v, ctx)) { refused.push(k); return; }
      patch[k] = v;
      before[k] = row[k];
    });
    if (refused.length) {
      Logs.op(ctx, '元に戻す操作を断った（権限なし）', entry.entityId, refused.join(','), row.facilityId || row.id);
      throw new AppError(entry.entity === 'users'
        ? '役割・所属する園・担当範囲・利用記録の確認・状態を元に戻せるのは管理者です。ほかの項目だけを選んでください。'
        : '担当していない園へは元に戻せません。その項目を外して、もう一度お試しください。', 'FORBIDDEN');
    }
    if (!Object.keys(patch).length) throw new AppError('元に戻せる項目がありません。');
    patch.updatedAt = U.now();
    patch.updatedBy = ctx.email;
    if (entry.entity === 'templates') patch.version = (Number(row.version) || 1) + 1;
    Db.update(entry.entity, entry.entityId, patch);
    var flatBefore = {}, flatAfter = {};
    Object.keys(before).forEach(function (k) { flatBefore[k] = before[k]; flatAfter[k] = patch[k]; });
    if (entry.entity === 'templates') {
      Object.keys(flatBefore).forEach(function (k) {
        if (typeof flatBefore[k] === 'object') flatBefore[k] = JSON.stringify(flatBefore[k]);
        if (typeof flatAfter[k] === 'object') flatAfter[k] = JSON.stringify(flatAfter[k]);
      });
    }
    History.add(ctx, entry.entity, entry.entityId, row.facilityId || row.id, '復元', flatBefore, flatAfter, Object.keys(flatBefore));
    Logs.op(ctx, (History.LABELS[entry.entity] || entry.entity) + 'の項目を元に戻す', entry.entityId, Object.keys(flatBefore).join(','), row.facilityId || row.id);
    return { ok: true };
  }

  /** 削除したもの */
  function trash(p, ctx) {
    var out = [];
    Records.list({ deleted: true, limit: 300 }, ctx).items.forEach(function (r) {
      out.push({ entity: 'records', id: r.id, title: r.title, kind: (DOC_TYPES[r.docType] || {}).label, facilityId: r.facilityId, at: r.updatedAt, by: r.updatedBy, canRestore: r.createdBy === ctx.email || ctx.can.editOthers });
    });
    Materials.list({ deleted: true }, ctx).forEach(function (m) {
      out.push({ entity: 'materials', id: m.id, title: m.title, kind: '資料', facilityId: m.facilityId, at: m.updatedAt, canRestore: m.createdBy === ctx.email || ctx.can.editOthers });
    });
    if (ctx.can.manageTemplates) {
      Db.all('templates').filter(function (t) { return t.deleted && (t.facilityId === 'ALL' ? ctx.can.manageCorp : ctx.facilities.indexOf(t.facilityId) >= 0); }).forEach(function (t) {
        out.push({ entity: 'templates', id: t.id, title: t.name, kind: '書式', facilityId: t.facilityId, at: t.updatedAt, by: t.updatedBy, canRestore: true });
      });
    }
    if (ctx.can.manageClasses || ctx.can.manageChildren) {
      Db.all('classes').filter(function (c) { return c.deleted && ctx.facilities.indexOf(c.facilityId) >= 0; }).forEach(function (c) {
        out.push({ entity: 'classes', id: c.id, title: c.name, kind: 'クラス', facilityId: c.facilityId, at: c.updatedAt, by: c.updatedBy, canRestore: ctx.can.manageClasses });
      });
      Db.all('children').filter(function (c) { return c.deleted && ctx.facilities.indexOf(c.facilityId) >= 0; }).forEach(function (c) {
        out.push({ entity: 'children', id: c.id, title: c.name, kind: '園児', facilityId: c.facilityId, at: c.updatedAt, by: c.updatedBy, canRestore: ctx.can.manageChildren });
      });
    }
    if (ctx.can.manageUsers) {
      Db.all('users').filter(function (u) { return u.deleted && (ctx.role === 'admin' || ctx.facilities.indexOf(u.facilityId) >= 0); }).forEach(function (u) {
        out.push({ entity: 'users', id: u.email, title: u.name + '（' + u.email + '）', kind: '職員', facilityId: u.facilityId, at: u.updatedAt, by: u.updatedBy, canRestore: ctx.role === 'admin' || ['admin', 'hq'].indexOf(Auth.roleKey(u.role)) < 0 });
      });
    }
    if (ctx.can.manageFacilities && ctx.scopeAll) {
      Db.all('facilities').filter(function (f) { return f.deleted; }).forEach(function (f) {
        out.push({ entity: 'facilities', id: f.id, title: f.name, kind: '園', facilityId: f.id, at: f.updatedAt, by: f.updatedBy, canRestore: true });
      });
    }
    Db.all('threads').filter(function (t) { return t.deleted && t.email === ctx.email; }).forEach(function (t) {
      out.push({ entity: 'threads', id: t.id, title: t.title, kind: '相談', facilityId: t.facilityId, at: t.updatedAt, canRestore: true });
    });
    out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
    return out;
  }

  function undelete(p, ctx) {
    if (p.entity === 'records') return Records.undelete(p, ctx);
    if (p.entity === 'threads') return Consult.undelete(p, ctx);
    if (['materials', 'templates', 'facilities', 'users', 'classes', 'children'].indexOf(p.entity) < 0) throw new AppError('元に戻せない種類です。');
    var row = p.id ? Db.get(p.entity, p.id) : null;
    // ほかの園のもの・ないものは、同じ「見つからない」で答える（WS-B）
    var fid = row ? (p.entity === 'facilities' ? row.id : row.facilityId) : '';
    if (!row || (fid !== 'ALL' && ctx.role !== 'admin' && ctx.facilities.indexOf(fid) < 0 && !(p.entity === 'facilities' && ctx.scopeAll))) {
      throw new AppError('見つかりません。', 'NOT_FOUND');
    }
    if (p.entity === 'materials') Auth.assert(Materials.canEdit(ctx, row));
    else if (p.entity === 'templates') Auth.assert(row.facilityId === 'ALL' ? ctx.can.manageCorp : ctx.can.manageTemplates && ctx.facilities.indexOf(row.facilityId) >= 0);
    else if (p.entity === 'facilities') Auth.assert(ctx.can.manageFacilities && ctx.scopeAll, '削除した園を戻せるのは、すべての園を担当する本部・管理者です。');
    else if (p.entity === 'users') {
      Auth.assert(ctx.can.manageUsers && (ctx.role === 'admin' || ctx.facilities.indexOf(row.facilityId) >= 0));
      if (ctx.role !== 'admin') Auth.assert(['admin', 'hq'].indexOf(Auth.roleKey(row.role)) < 0, '本部・管理者の職員を戻せるのは管理者です。');
    }
    else if (p.entity === 'classes') Auth.assert(ctx.can.manageClasses && ctx.facilities.indexOf(row.facilityId) >= 0);
    else if (p.entity === 'children') Auth.assert(ctx.can.manageChildren && ctx.facilities.indexOf(row.facilityId) >= 0);
    else throw new AppError('元に戻せない種類です。');
    Db.update(p.entity, p.id, { deleted: false, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, p.entity, p.id, row.facilityId || row.id, '復元', { deleted: true }, { deleted: false }, ['deleted']);
    Logs.op(ctx, '削除した' + (History.LABELS[p.entity] || '') + 'を復元', p.id, row.title || row.name || p.id, row.facilityId || row.id);
    return true;
  }

  return { list: list, apply: apply, trash: trash, undelete: undelete, canRestoreValue: canRestoreValue };
})();

/** 利用記録の確認（法人が指名した人だけ・担当範囲の園だけ） */
var Audit = (function () {
  var KINDS = { ai: 'aiLog', op: 'opLog', history: 'history' };

  function assertAuditor(ctx) {
    Auth.assert(ctx.auditor, '利用記録を確認できるのは、法人が指名した人だけです。');
  }

  /** 確認できる園か（Auth.build：園長は自分の園・本部は auditScope・管理者は auditScope か記録を扱う範囲。spec 1.2） */
  function inScope(ctx, fid) {
    if (ctx.auditAll) return true;
    return !!fid && (ctx.auditFacilities || []).indexOf(fid) >= 0;
  }

  function rowsFor(kind, p, ctx) {
    var table = KINDS[kind] || 'aiLog';
    var to = p.to || U.today();
    var from = p.from || U.addDays(to, -30);
    var len = table === 'history' ? 4 : 7;
    var parts = Db.parts(table).filter(function (k) { return k >= from.slice(0, len) && k <= to.slice(0, len); });
    var q = U.str(p.q).trim().toLowerCase();
    var out = [];
    parts.forEach(function (part) {
      Db.all(table, Db.partName(table, part)).forEach(function (r) {
        var day = U.str(r.at).slice(0, 10);
        if (day < from || day > to) return;
        if (!inScope(ctx, r.facilityId)) return;
        if (p.facilityId && r.facilityId !== p.facilityId) return;
        if (p.email && U.str(r.email).toLowerCase().indexOf(U.str(p.email).toLowerCase()) < 0 && U.str(r.name).indexOf(p.email) < 0) return;
        if (p.feature && U.str(r.feature || r.action || r.entity).indexOf(p.feature) < 0) return;
        if (q) {
          var hay = [r.feature, r.action, r.entity, r.instruction, r.input, r.output, r.detail, r.target, r.name, r.email, JSON.stringify(r.before || ''), JSON.stringify(r.after || '')].join(' ').toLowerCase();
          if (hay.indexOf(q) < 0) return;
        }
        r.part = part;
        out.push(r);
      });
    });
    out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
    return { rows: out, from: from, to: to };
  }

  function search(p, ctx) {
    assertAuditor(ctx);
    var kind = KINDS[p.kind] ? p.kind : 'ai';
    var res = rowsFor(kind, p, ctx);
    Logs.op(ctx, '利用記録を確認', kind, '期間 ' + res.from + '〜' + res.to + (p.facilityId ? '／園 ' + p.facilityId : '') + (p.email ? '／人 ' + p.email : '') + (p.q ? '／言葉 ' + p.q : '') + '／' + res.rows.length + '件');
    return {
      total: res.rows.length, from: res.from, to: res.to,
      items: res.rows.slice(0, 300).map(function (r) {
        if (kind === 'ai') {
          return { id: r.id, part: r.part, at: r.at, email: r.email, name: r.name, role: r.role, facilityId: r.facilityId, feature: r.feature,
            instruction: U.truncate(r.instruction, 140), input: U.truncate(r.input, 140), output: U.truncate(r.output, 100), ok: r.ok, masked: r.masked };
        }
        if (kind === 'op') {
          return { id: r.id, part: r.part, at: r.at, email: r.email, name: r.name, facilityId: r.facilityId, action: r.action, target: r.target, detail: U.truncate(r.detail, 200) };
        }
        return { id: r.id, part: r.part, at: r.at, email: r.email, name: r.name, facilityId: r.facilityId, entity: History.LABELS[r.entity] || r.entity, entityKey: r.entity, entityId: r.entityId, action: r.action, fields: r.fields };
      })
    };
  }

  function detail(p, ctx) {
    assertAuditor(ctx);
    var table = KINDS[p.kind] || 'aiLog';
    var part = U.str(p.part);
    if (!/^\d{4}(-\d{2})?$/.test(part)) throw new AppError('見つかりません。', 'NOT_FOUND');
    var r = Db.get(table, p.id, Db.partName(table, part));
    if (!r) throw new AppError('見つかりません。', 'NOT_FOUND');
    // 確認できる園の外は、役割での断り（spec 6.4.5：園長は自分の園だけ。IT担当の管理者は中身を見ない）
    if (!inScope(ctx, r.facilityId)) throw new AppError('この園の利用記録を確認する権限がありません。', 'FORBIDDEN');
    Logs.op(ctx, '利用記録の詳細を確認', p.id, (r.name || r.email) + '／' + (r.feature || r.action || r.entity) + '／' + r.at);
    var o = {};
    Object.keys(r).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = r[k]; });
    // 相談の場合は、その相談のやり取り全体も見られるようにする
    if (table === 'aiLog' && r.feature === 'AIに相談' && r.refId) {
      o.thread = Db.whereEquals('messages', 'threadId', r.refId).map(function (m) { return { at: m.at, role: m.role, content: m.content }; });
    }
    return o;
  }

  /** スプレッドシートに書き出して、確認した人に閲覧で共有 */
  function exportSheet(p, ctx) {
    assertAuditor(ctx);
    var kind = KINDS[p.kind] ? p.kind : 'ai';
    var res = rowsFor(kind, p, ctx);
    var table = KINDS[kind];
    var cols = TABLES[table].cols;
    var ss = SpreadsheetApp.create('利用記録_' + ({ ai: 'AI', op: '操作', history: '変更' })[kind] + '_' + res.from + '_' + res.to);
    var sh = ss.getSheets()[0];
    var values = [cols.map(function (c) { return c[1]; })];
    res.rows.forEach(function (r) {
      values.push(cols.map(function (c) {
        var v = r[c[0]];
        if (v && typeof v === 'object') v = JSON.stringify(v);
        v = U.str(v);
        return v.length > 45000 ? v.slice(0, 45000) + '…' : v;
      }));
    });
    sh.getRange(1, 1, values.length, cols.length).setNumberFormat('@').setValues(values);
    sh.setFrozenRows(1);
    Exporter.moveToFolder(DriveApp.getFileById(ss.getId()), Folders.get(['利用記録の書き出し']));
    Shares.grant(ss.getId(), ctx.email, 'reader', { kind: 'audit', reason: '利用記録を書き出し' });
    Logs.op(ctx, '利用記録を書き出し', ss.getId(), kind + '／' + res.rows.length + '件');
    return { url: ss.getUrl(), count: res.rows.length };
  }

  return { search: search, detail: detail, exportSheet: exportSheet };
})();

/** 園の状況（園長・本部・経営層） */
var Dashboard = (function () {

  function overview(p, ctx) {
    Auth.assert(ctx.can.dashboard, 'この画面は園長・本部・管理者が使えます。');
    var month = /^\d{4}-\d{2}$/.test(p.month || '') ? p.month : U.month();
    var from = month + '-01';
    var to = U.addDays(U.addDays(from, 32).slice(0, 7) + '-01', -1);
    var prevFrom = U.addDays(from, -1).slice(0, 7) + '-01';
    var today = U.today();
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted && ctx.facilities.indexOf(f.id) >= 0; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
    var classes = Db.all('classes').filter(function (c) { return !c.deleted && c.active !== false; });
    // 園ごとの数だけを返す（中身は出さない）ので、園長・本部・管理者は担当する園の記録をすべて数える（spec 1.2）
    var recs = Db.all('records').filter(function (r) { return !r.deleted && ctx.facilities.indexOf(r.facilityId) >= 0; });
    // 平日（月〜金）の数（今月は今日まで）
    var days = 0;
    for (var d = from; d <= to && d <= today; d = U.addDays(d, 1)) {
      var dow = U.dateUtc(d).getUTCDay();
      if (dow >= 1 && dow <= 5) days++;
    }
    var aiCount = {};
    try {
      Db.all('aiLog', Db.partName('aiLog', month)).forEach(function (l) { aiCount[l.facilityId] = (aiCount[l.facilityId] || 0) + 1; });
    } catch (e) { /* その月の記録なし */ }
    var rows = facs.map(function (f) {
      var mine = recs.filter(function (r) { return r.facilityId === f.id; });
      // 書類の数・日誌の数は「別保存」を数えない（同じクラス・同じ日の日誌が2件にならないように）
      var inMonth = mine.filter(function (r) { return !r.conflictOf && r.date >= from && r.date <= to; });
      var diaryClasses = classes.filter(function (c) { return c.facilityId === f.id; });
      var diaries = inMonth.filter(function (r) { return r.docType === 'diary'; });
      return {
        id: f.id, name: f.name,
        classes: diaryClasses.length,
        diaryExpected: diaryClasses.length * days,
        diaryCount: diaries.length,
        diaryDone: diaries.filter(function (r) { return STATUS_WAITING.indexOf(r.status) >= 0 || r.status === 'approved'; }).length,
        waiting: mine.filter(function (r) { return STATUS_WAITING.indexOf(r.status) >= 0; }).length,
        returned: mine.filter(function (r) { return r.status === 'returned'; }).length,
        incidents: inMonth.filter(function (r) { return r.docType === 'incident'; }).length,
        incidentsPrev: mine.filter(function (r) { return !r.conflictOf && r.docType === 'incident' && r.date >= prevFrom && r.date < from; }).length,
        documents: inMonth.length,
        ai: aiCount[f.id] || 0
      };
    });
    return { month: month, from: from, to: to, weekdays: days, facilities: rows };
  }

  function incidentRows(p, ctx) {
    var to = p.to || U.today();
    var from = p.from || U.addDays(to, -90);
    return Access.filter(ctx, Db.all('records')).filter(function (r) {
      return !r.deleted && !r.conflictOf && r.docType === 'incident' &&
        (!p.facilityId || r.facilityId === p.facilityId) && r.date >= from && r.date <= to;
    });
  }

  function incidents(p, ctx) {
    Auth.assert(ctx.can.dashboard || ctx.can.approve, 'この画面は主任・園長・本部が使えます。');
    var rows = incidentRows(p, ctx);
    var count = function (fn) {
      var m = {};
      rows.forEach(function (r) { var k = fn(r) || '未記入'; m[k] = (m[k] || 0) + 1; });
      return Object.keys(m).map(function (k) { return { label: k, value: m[k] }; }).sort(function (a, b) { return b.value - a.value; });
    };
    var facName = {};
    Db.all('facilities').forEach(function (f) { facName[f.id] = f.name; });
    var hourBand = function (h) {
      if (h === undefined || h === null || h === '') return '';
      h = Number(h);
      if (h < 9) return '〜9時'; if (h < 11) return '9〜11時'; if (h < 13) return '11〜13時';
      if (h < 15) return '13〜15時'; if (h < 17) return '15〜17時'; return '17時〜';
    };
    var byMonth = {};
    U.monthsBetween(p.from || U.addDays(p.to || U.today(), -90), p.to || U.today()).forEach(function (m) { byMonth[m] = 0; });
    rows.forEach(function (r) { var m = r.date.slice(0, 7); byMonth[m] = (byMonth[m] || 0) + 1; });
    return {
      total: rows.length,
      byPlace: count(function (r) { return (r.facets || {}).place; }),
      byCategory: count(function (r) { return (r.facets || {}).category; }),
      byLevel: count(function (r) { return (r.facets || {}).level; }),
      byHour: count(function (r) { return hourBand((r.facets || {}).hour); }),
      byFacility: count(function (r) { return facName[r.facilityId] || r.facilityId; }),
      byMonth: Object.keys(byMonth).sort().map(function (k) { return { label: k, value: byMonth[k] }; }),
      items: rows.sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 100).map(Records.slim)
    };
  }

  /** AIでヒヤリハットの傾向と対策をまとめる */
  function analyze(p, ctx) {
    Auth.assert(ctx.can.dashboard || ctx.can.approve);
    var rows = incidentRows(p, ctx).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 60);
    if (!rows.length) throw new AppError('この期間のヒヤリハット報告がありません。');
    var text = Records.asText(ctx, rows.map(function (r) { return r.id; }), 600).text;
    var facIds = {};
    rows.forEach(function (r) { facIds[r.facilityId] = true; });
    var mask = Mask.build(Object.keys(facIds));
    var prompt = [
      '保育園のヒヤリハット・事故報告（' + rows.length + '件）です。法人の安全会議で使う資料として、次の内容をまとめてください。',
      '1. 全体の傾向（多い場所・時間帯・種類）',
      '2. 気になる点・重大事故につながりうるもの',
      '3. 要因として共通するもの（人・物・環境・しくみ）',
      '4. 園全体で取り組める対策（すぐできること／計画して進めること）',
      '5. 職員研修のテーマの提案',
      '見出しと箇条書きで、A4・1枚程度に。個人を責める表現は避ける。',
      '',
      Mask.apply(text, mask)
    ].join('\n');
    var instruction = '傾向と対策をまとめる（' + (p.from || '') + '〜' + (p.to || '') + '）';
    var res;
    try {
      res = Ai.chat([{ role: 'system', content: Generate.BASE_RULES }, { role: 'user', content: prompt }], { feature: 'analyze' });
    } catch (e) {
      Logs.ai(ctx, { feature: 'ヒヤリハットの傾向分析', facilityId: p.facilityId || '', instruction: instruction, input: rows.length + '件の報告', err: e, masked: mask.count });
      throw e;
    }
    var out = Mask.restore(res.text.trim(), mask);
    Logs.ai(ctx, { feature: 'ヒヤリハットの傾向分析', facilityId: p.facilityId || '', instruction: instruction, input: rows.length + '件の報告', output: out, res: res, masked: mask.count });
    return { text: out };
  }

  return { overview: overview, incidents: incidents, analyze: analyze };
})();

/** お試し運用の数字（本部が見る）と、「こまったこと・ほしいこと」（spec 1.6・V8） */
var Trial = {
  /** お試しの園の数字（dash.trial） */
  measures: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  },

  /** 「こまったこと・ほしいこと」を送る（feedback.add） */
  feedbackAdd: function (p, ctx) {
    // WS-B fills this in（「意見」シート）
    return U.notReady();
  },

  /** 届いた意見の一覧（feedback.list） */
  feedbackList: function (p, ctx) {
    // WS-B fills this in
    return U.notReady();
  }
};

var GS_V_Oversight = '6.0.0';
