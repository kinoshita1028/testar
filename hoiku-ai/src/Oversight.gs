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
    // 記録の変更の記録（確認・差し戻し・開き直しも入る）は、名前だけ返す（画面に確認した人のメールアドレスを出さない：spec 1.1）
    var rec = p.entity === 'records';
    return History.listFor(p.entity, p.id).map(function (h) {
      var keys = U.list(h.fields);
      return {
        id: h.id, part: h.part, at: h.at, name: rec ? U.str(h.name) || '（名前なし）' : h.name, email: rec ? '' : h.email, action: h.action,
        items: keys.map(function (k) {
          return {
            key: k, label: p.entity === 'records' ? Records.labelOf(k, tpl) : k,
            before: (h.before || {})[k], after: (h.after || {})[k],
            restorable: canRestoreKey(p.entity, k) && (p.entity !== 'users' || ctx.role === 'admin' || USER_ADMIN_KEYS.indexOf(k) < 0) &&
              !History.isShrunk((h.before || {})[k]),   // 長いため一部だけ記録した値には戻さない（WS-E。spec 5.7）
            shrunk: History.isShrunk((h.before || {})[k]) || History.isShrunk((h.after || {})[k])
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
    History.assertRestorable(entry, keys);   // 長いため一部だけ記録した値では上書きしない（WS-E。spec 5.7）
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
    // 職員の項目：職員の情報の保存（Master.saveUser）と同じ片づけを足す（担当クラス・所属する園を戻したら「前に担当したクラス」を残す、
    // 状態を戻したら手続きと同じ片づけと操作記録、見られる範囲が変わったらドライブの共有を見直す。統合のときの見直し。
    // 前はシートの行だけを書きかえていたので、止めても共有が外れなかった）
    if (entry.entity === 'users') Object.assign(patch, Master.restorePatch(row, patch, ctx));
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
    if (entry.entity === 'users') Master.afterRestore(ctx, row, patch);
    Logs.op(ctx, (History.LABELS[entry.entity] || entry.entity) + 'の項目を元に戻す', entry.entityId, Object.keys(flatBefore).join(','), row.facilityId || row.id);
    return { ok: true };
  }

  /** 削除したもの */
  function trash(p, ctx) {
    var out = [];
    // 一覧の形（slim）には削除した人・削除の理由が入らないので、記録の行から読む（Records.list が読んだ行を Db が覚えている）。
    // 削除した人はメールアドレスではなく名前で出す（WS-A）
    var rows = {}, names = {};
    Db.all('records').forEach(function (x) { if (x.deleted) rows[x.id] = x; });
    Db.all('users').forEach(function (u) { names[U.str(u.email).toLowerCase()] = u.name || u.email; });
    Records.list({ deleted: true, limit: 300 }, ctx).items.forEach(function (r) {
      // 削除の理由（確認済み・提出中の書類を消したときは必ずある。WS-A）
      var row = rows[r.id] || {};
      var by = U.str(row.updatedBy).toLowerCase();
      out.push({ entity: 'records', id: r.id, title: r.title, kind: (DOC_TYPES[r.docType] || {}).label, facilityId: r.facilityId, at: r.updatedAt, by: by ? (names[by] || by) : '', canRestore: row.id ? RecordLife.restoreRuleOf(ctx, row).can : false, reason: U.str(row.deleteReason) });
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

  /**
   * 確認できる行か（Auth.build：園長は自分の園・本部は auditScope・管理者は auditScope か記録を扱う範囲。spec 1.2）。
   * いくつもの園にまたがる AI の利用（ヒヤリハットの分析・法人共通の資料の要約）は「本部」として facilityIds つきで残るので、
   * その園がすべて確認できる園なら見られる（facilityIds のない本部の行は、すべてを確認できる人だけ。見直し1・G2）
   */
  function inScope(ctx, r) {
    if (ctx.auditAll) return true;
    var list = ctx.auditFacilities || [];
    var fid = r && r.facilityId;
    if (!fid) return false;
    if (list.indexOf(fid) >= 0) return true;
    if (fid !== '本部') return false;
    var ids = U.list(r.facilityIds);
    return ids.length > 0 && ids.every(function (id) { return list.indexOf(id) >= 0; });
  }

  /**
   * AIの利用記録の一覧に読む列（AIに送った内容・送ったファイルなどの大きな列は読まない。詳しくは audit.detail が1行だけ読む。
   * 月のシートが大きくなっても、一覧を軽く。WS-C の見直し）
   */
  var AI_LIST_COLS = ['id', 'at', 'email', 'name', 'role', 'facilityId', 'facilityIds', 'feature', 'instruction', 'input', 'output', 'ok', 'masked'];

  /** opts.full：すべての列を読む（書き出し） */
  function rowsFor(kind, p, ctx, opts) {
    var table = KINDS[kind] || 'aiLog';
    var to = p.to || U.today();
    var from = p.from || U.addDays(to, -30);
    var len = table === 'history' ? 4 : 7;
    var parts = Db.parts(table).filter(function (k) { return k >= from.slice(0, len) && k <= to.slice(0, len); });
    var q = U.str(p.q).trim().toLowerCase();
    var out = [];
    var read = function (part) {
      var name = Db.partName(table, part);
      return table === 'aiLog' && !(opts && opts.full) ? Db.columns(table, AI_LIST_COLS, name) : Db.all(table, name);
    };
    parts.forEach(function (part) {
      read(part).forEach(function (r) {
        var day = U.str(r.at).slice(0, 10);
        if (day < from || day > to) return;
        if (!inScope(ctx, r)) return;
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
    if (!inScope(ctx, r)) throw new AppError('この園の利用記録を確認する権限がありません。', 'FORBIDDEN');
    Logs.op(ctx, '利用記録の詳細を確認', p.id, (r.name || r.email) + '／' + (r.feature || r.action || r.entity) + '／' + r.at);
    var o = {};
    Object.keys(r).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = r[k]; });
    // AIに送ったもの（v6。spec 1.3・2.4）：名前を置き換えたあとの文と、送ったファイルの種類・大きさ・指紋（ファイルそのものは残していない）。
    // 前の版の行（列が空）は、送ったものの記録がないことがわかるように sentKnown:false
    if (table === 'aiLog') {
      o.sentKnown = !!(r.consent || r.sentHash || (Array.isArray(r.files) && r.files.length));
      o.files = Array.isArray(r.files) ? r.files : [];
      o.refs = r.refs && typeof r.refs === 'object' ? r.refs : null;
      o.consentLabel = Ai.consentLabel(r.consent);
      o.facilityIds = U.list(r.facilityIds);
    }
    // 相談の場合は、その相談のやり取り全体も見られるようにする
    if (table === 'aiLog' && r.feature === 'AIに相談' && r.refId) {
      o.thread = Db.whereEquals('messages', 'threadId', r.refId).map(function (m) { return { at: m.at, role: m.role, content: m.content }; });
    }
    return o;
  }

  var EXPORT_BLOCK = 2000;
  /** スプレッドシートに書き出して、確認した人に閲覧で共有 */
  function exportSheet(p, ctx) {
    assertAuditor(ctx);
    var kind = KINDS[p.kind] ? p.kind : 'ai';
    var res = rowsFor(kind, p, ctx, { full: true });
    var table = KINDS[kind];
    var cols = TABLES[table].cols;
    var values = [cols.map(function (c) { return c[1]; })];
    res.rows.forEach(function (r) {
      values.push(cols.map(function (c) {
        var v = r[c[0]];
        if (v && typeof v === 'object') v = JSON.stringify(v);
        v = U.str(v);
        return v.length > 45000 ? v.slice(0, 45000) + '…' : v;
      }));
    });
    var ss = SpreadsheetApp.create('利用記録_' + ({ ai: 'AI', op: '操作', history: '変更' })[kind] + '_' + res.from + '_' + res.to);
    try {
      var sh = ss.getSheets()[0];
      // 新しいスプレッドシートは1000行・26列しかない。範囲が外に出ると書けないので、先に広げる（Export.list と同じ。見直し1・G4）
      if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
      if (sh.getMaxRows() < values.length) sh.insertRowsAfter(sh.getMaxRows(), values.length - sh.getMaxRows());
      // 2000行ずつ書く（1回の書き込みを小さくする）
      for (var i = 0; i < values.length; i += EXPORT_BLOCK) {
        var part = values.slice(i, i + EXPORT_BLOCK);
        sh.getRange(i + 1, 1, part.length, cols.length).setNumberFormat('@').setValues(part);
      }
      sh.setFrozenRows(1);
      Exporter.moveToFolder(DriveApp.getFileById(ss.getId()), Folders.get(['利用記録の書き出し']));
    } catch (e) {
      // 書き出せなかったスプレッドシートは、持ち主のドライブ（アプリのフォルダの外）に残さない
      try { DriveApp.getFileById(ss.getId()).setTrashed(true); } catch (e2) { console.error('書き出せなかった利用記録を片づけられませんでした: ' + e2); }
      throw e;
    }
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
      Db.columns('aiLog', ['facilityId'], Db.partName('aiLog', month)).forEach(function (l) { aiCount[l.facilityId] = (aiCount[l.facilityId] || 0) + 1; });   // 数えるだけ（大きな列は読まない）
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

  /**
   * AIでヒヤリハットの傾向と対策をまとめる。報告の文は、報告のある園の名前すべてを置き換えて送る（spec 1.3）。
   * いくつもの園の報告をまとめたときは、利用記録には「本部」として残し、facilityIds に園を並べる
   */
  function analyze(p, ctx) {
    Auth.assert(ctx.can.dashboard || ctx.can.approve);
    var rows = incidentRows(p, ctx).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 60);
    if (!rows.length) throw new AppError('この期間のヒヤリハット報告がありません。');
    var at = Records.asText(ctx, rows.map(function (r) { return r.id; }), 600);
    var facIds = [];
    rows.forEach(function (r) { if (facIds.indexOf(r.facilityId) < 0) facIds.push(r.facilityId); });
    var T = Ai.trusted;
    var prompt = T([
      '保育園のヒヤリハット・事故報告（' + rows.length + '件）です。法人の安全会議で使う資料として、次の内容をまとめてください。',
      '1. 全体の傾向（多い場所・時間帯・種類）',
      '2. 気になる点・重大事故につながりうるもの',
      '3. 要因として共通するもの（人・物・環境・しくみ）',
      '4. 園全体で取り組める対策（すぐできること／計画して進めること）',
      '5. 職員研修のテーマの提案',
      '見出しと箇条書きで、A4・1枚程度に。個人を責める表現は避ける。',
      ''
    ].join('\n')) + '\n' + at.text;
    var instruction = '傾向と対策をまとめる（' + (p.from || '') + '〜' + (p.to || '') + '）';
    var log = {
      feature: 'ヒヤリハットの傾向分析', facilityId: facIds.length === 1 ? facIds[0] : '本部', facilityIds: facIds,
      instruction: instruction, input: rows.length + '件の報告', refs: { records: rows.map(function (r) { return r.id; }), dropped: at.dropped }
    };
    var res;
    try {
      res = Ai.chat([{ role: 'system', content: T(Generate.BASE_RULES) }, { role: 'user', content: prompt }],
        { feature: 'analyze', send: { mask: Mask.build(facIds), facilityIds: facIds } });
    } catch (e) {
      log.err = e;
      Logs.ai(ctx, log);
      throw e;
    }
    var out = res.text.trim();
    log.output = out;
    log.res = res;
    Logs.ai(ctx, log);
    return { text: out, maskOn: res.sent.maskOn, tokensLeft: !!res.tokensLeft };
  }

  return { overview: overview, incidents: incidents, analyze: analyze };
})();

/** お試し運用の数字（本部が見る）と、「こまったこと・ほしいこと」（spec 1.6・V8） */
/**
 * 試行のようす（dash.trial）と、職員からの声（feedback.*）。spec 1.6・V8（WS-B）
 * 1園・1クラスの試行で、本部が「使える」と決めるための数字：書きはじめから提出まで・提出から確認まで（どちらも中央値）・差し戻し・
 * 確かめた要確認と確認中・AIの使われ方（機能ごと）・職員からの声の数
 */
var Trial = {
  STATES: { 'new': '新しい', seen: '見た', done: '対応した' },

  /** 見られる園（本部・管理者は記録を扱う範囲、園長は自分の園）。p.facilityId があればその園だけ */
  facilities_: function (p, ctx) {
    Auth.assert(['hq', 'admin', 'director'].indexOf(ctx.role) >= 0, '試行のようすを見られるのは、本部・管理者と園長です。');
    var scope = ctx.role === 'director' ? [ctx.facilityId] : Access.recordScope(ctx).filter(function (id) { return id !== 'ALL'; });
    var fid = U.str(p.facilityId);
    if (fid && scope.indexOf(fid) < 0) throw new AppError('この園の情報を扱う権限がありません。', 'FORBIDDEN');
    var facs = fid ? [fid] : scope;
    if (!facs.length) throw new AppError('担当する園が決まっていません。管理者に担当範囲を設定してもらってください。', 'FORBIDDEN');
    return facs;
  },

  /** 期間（既定は今日までの30日）→ { from, to } */
  range_: function (p) {
    var ok = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(U.str(d)); };
    var to = ok(p.to) ? p.to : U.today();
    var from = ok(p.from) ? p.from : U.addDays(to, -29);
    if (from > to) { var x = from; from = to; to = x; }
    return { from: from, to: to };
  },

  /** 中央値（時間。小数1けた）と件数 */
  median_: function (hours) {
    var a = hours.filter(function (h) { return h >= 0 && isFinite(h); }).sort(function (x, y) { return x - y; });
    if (!a.length) return { hours: null, n: 0 };
    var m = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
    return { hours: Math.round(m * 10) / 10, n: a.length };
  },

  /**
   * 試行のようす（dash.trial { facilityId, from, to }）。本部・管理者（担当する園）、園長（自分の園）。
   * 記録は Access の決まりで見られるものだけ数える（日付が期間の中の記録）
   */
  measures: function (p, ctx) {
    p = p || {};
    var facs = Trial.facilities_(p, ctx);
    var r = Trial.range_(p);
    var ms = function (s) { return Shares.msOf(U.str(s).slice(0, 19)); };
    var recs = Access.filter(ctx, Db.all('records').filter(function (x) {
      return !x.deleted && facs.indexOf(x.facilityId) >= 0 && U.str(x.date) >= r.from && U.str(x.date) <= r.to;
    }));
    var toSubmit = [], toApprove = [], returns = 0, returned = 0, byStatus = {}, byType = {};
    recs.forEach(function (x) {
      byStatus[x.status] = (byStatus[x.status] || 0) + 1;
      byType[x.docType] = (byType[x.docType] || 0) + 1;
      var sub = ms(x.submittedAt), made = ms(x.createdAt);
      if (sub && made && sub >= made) toSubmit.push((sub - made) / 3600000);
      var aps = (x.approvals || []).filter(function (a) { return a && a.type === 'approve'; });
      var appr = ms(x.approvedAt || (aps.length ? aps[aps.length - 1].at : ''));
      if (x.status === 'approved' && sub && appr && appr >= sub) toApprove.push((appr - sub) / 3600000);
      var n = (x.approvals || []).filter(function (a) { return a && a.type === 'return'; }).length;
      returns += n;
      if (n) returned++;
    });
    // 要確認・確認中（記録の内容の checks。見られる記録の行だけを読む）
    //   resolved：「確かめた」にしたAIからの確認／pending：確認中にしたもの（文の中の【要確認】を確認中にした source 'pending' と、
    //   AIからの確認を「確認中として残す」にした pending:true。提出の画面の「確認中」と同じ数え方）／open：まだ（AIからの確認だけ）。
    //   文を直して消した【要確認】は checks に残らないので数えない
    var checks = { resolved: 0, pending: 0, open: 0 };
    var bodies = recs.length ? Db.rowsById('bodies', recs.map(function (x) { return x.id; })) : {};
    Object.keys(bodies).forEach(function (id) {
      var list = bodies[id].obj.checks;
      (Array.isArray(list) ? list : []).forEach(function (c) {
        if (!c) return;
        if (c.done) checks.resolved++;
        else if (c.source === 'pending' || c.pending) checks.pending++;
        else checks.open++;
      });
    });
    // AIの使われ方（機能ごと）
    var ai = {}, aiTotal = 0;
    U.monthsBetween(r.from, r.to).forEach(function (m) {
      Db.columns('aiLog', ['at', 'facilityId', 'feature'], Db.partName('aiLog', m)).forEach(function (l) {   // 数えるだけ（大きな列は読まない）
        var d = U.str(l.at).slice(0, 10);
        if (d < r.from || d > r.to || facs.indexOf(l.facilityId) < 0) return;
        var k = U.str(l.feature) || 'その他';
        ai[k] = (ai[k] || 0) + 1;
        aiTotal++;
      });
    });
    // 保存の混み合い（ロックを長く待った。Db.withLock が操作記録に残す。spec 5.6・1.6）。ロックは1つで、すべての園の保存が並ぶので、
    // 園ごとではなくアプリ全体の数。操作記録の「操作」の列だけを探して、その行だけ読む
    var lockWaits = { count: 0, maxSec: 0, busy: 0 };
    U.monthsBetween(r.from, r.to).forEach(function (m) {
      Db.whereEquals('opLog', 'action', Db.LOCK_WAIT_ACTION, Db.partName('opLog', m)).forEach(function (l) {
        var d = U.str(l.at).slice(0, 10);
        if (d < r.from || d > r.to) return;
        var w = Db.lockWaitOf(l);
        lockWaits.count += w.count;
        lockWaits.busy += w.busy;
        lockWaits.maxSec = Math.max(lockWaits.maxSec, w.maxSec);
      });
    });
    // まだ行に書いていない待ち（10分に1行にまとめているあいだの分）も、今日が期間に入っていれば足す
    if (r.from <= U.today() && U.today() <= r.to) {
      var pend = Db.lockWaitPending();
      lockWaits.count += pend.count;
      lockWaits.busy += pend.busy;
      lockWaits.maxSec = Math.max(lockWaits.maxSec, pend.maxSec);
    }
    var fb = Db.all('feedback').filter(function (f) {
      var d = U.str(f.at).slice(0, 10);
      return d >= r.from && d <= r.to && facs.indexOf(f.facilityId) >= 0;
    });
    var facName = {};
    Db.all('facilities').forEach(function (f) { facName[f.id] = f.name; });
    return {
      from: r.from, to: r.to, facilityId: U.str(p.facilityId),
      facilities: facs.map(function (id) { return { id: id, name: facName[id] || id }; }),
      records: {
        total: recs.length, byStatus: byStatus,
        byType: Object.keys(byType).map(function (k) { return { docType: k, label: (DOC_TYPES[k] || {}).label || k, count: byType[k] }; })
      },
      createToSubmit: Trial.median_(toSubmit),
      submitToApprove: Trial.median_(toApprove),
      returns: { count: returns, records: returned },
      checks: checks,
      lockWaits: lockWaits,
      ai: { total: aiTotal, features: Object.keys(ai).map(function (k) { return { feature: k, count: ai[k] }; }).sort(function (a, b) { return b.count - a.count; }) },
      feedback: { count: fb.length, 'new': fb.filter(function (f) { return U.str(f.state || 'new') === 'new'; }).length }
    };
  },

  /** 「こまったこと・ほしいこと」を送る（feedback.add。利用中の人ならだれでも）。書いた文はそのまま残す（入力を止めたり変えたりしない） */
  feedbackAdd: function (p, ctx) {
    p = p || {};
    var text = U.str(p.text).trim();
    if (!text) throw new AppError('こまったこと・ほしいことを書いてください。');
    if (text.length > 2000) throw new AppError('長すぎます（2000字まで）。分けて送ってください。');
    // たくさん続けて送られたとき（まちがいで何回も押したなど）は、少し待ってもらう
    try {
      var cache = CacheService.getScriptCache(), key = 'feedback:' + ctx.email;
      var n = Number(cache.get(key)) || 0;
      if (n >= 30) throw new AppError('続けてたくさん送られました。少し時間をおいてから送ってください。', 'BUSY');
      cache.put(key, String(n + 1), 3600);
    } catch (e) { if (e && e.code === 'BUSY') throw e; }
    var row = {
      id: U.id('FB'), at: U.now(), email: ctx.email, name: ctx.name, facilityId: ctx.facilityId || '本部', role: ctx.role,
      route: U.truncate(U.str(p.route), 100), device: U.truncate(U.str(p.device), 200), text: text, state: 'new', note: ''
    };
    Db.insert('feedback', row);
    return { id: row.id, ok: true };
  },

  /** 届いた声の一覧（feedback.list { state, facilityId, from, to }。管理者はすべて、本部は担当する園と本部）→ { items, counts } */
  feedbackList: function (p, ctx) {
    p = p || {};
    Auth.assert(ctx.role === 'admin' || ctx.role === 'hq', '職員からの声を見られるのは、本部・管理者です。');
    var scope = ctx.role === 'admin' ? null : Access.recordScope(ctx).concat(['本部']);
    var ok = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(U.str(d)); };
    var facName = { '本部': '本部' };
    Db.all('facilities').forEach(function (f) { facName[f.id] = f.name; });
    var all = Db.all('feedback').filter(function (f) { return !scope || scope.indexOf(U.str(f.facilityId)) >= 0; });
    var counts = { 'new': 0, seen: 0, done: 0 };
    all.forEach(function (f) { var s = Trial.STATES[f.state] ? f.state : 'new'; counts[s]++; });
    var items = all.filter(function (f) {
      var d = U.str(f.at).slice(0, 10);
      if (p.state && (Trial.STATES[f.state] ? f.state : 'new') !== p.state) return false;
      if (p.facilityId && f.facilityId !== p.facilityId) return false;
      if (ok(p.from) && d < p.from) return false;
      if (ok(p.to) && d > p.to) return false;
      return true;
    }).sort(function (a, b) { return U.str(a.at) < U.str(b.at) ? 1 : -1; }).slice(0, 300).map(function (f) {
      var s = Trial.STATES[f.state] ? f.state : 'new';
      return { id: f.id, at: f.at, name: f.name, email: f.email, facilityId: f.facilityId, facilityName: facName[f.facilityId] || f.facilityId,
        role: f.role, roleLabel: (ROLE_DEFS[f.role] || {}).label || '', route: U.str(f.route), device: U.str(f.device), text: U.str(f.text),
        state: s, stateLabel: Trial.STATES[s], note: U.str(f.note) };
    });
    return { items: items, counts: counts, states: Trial.STATES };
  },

  /** 声の状態を変える（feedback.mark { id, state: new|seen|done, note }。本部・管理者。見つからない・担当外は同じ答え） */
  feedbackMark: function (p, ctx) {
    Auth.assert(ctx.role === 'admin' || ctx.role === 'hq', '職員からの声を扱えるのは、本部・管理者です。');
    if (!Trial.STATES[p.state]) throw new AppError('状態（新しい・見た・対応した）を選んでください。');
    var f = p.id ? Db.get('feedback', p.id) : null;
    var scope = ctx.role === 'admin' ? null : Access.recordScope(ctx).concat(['本部']);
    if (!f || (scope && scope.indexOf(U.str(f.facilityId)) < 0)) throw new AppError('見つかりません。', 'NOT_FOUND');
    var patch = { state: p.state };
    if (p.note !== undefined) patch.note = U.truncate(U.str(p.note), 500);
    Db.update('feedback', f.id, patch);
    Logs.op(ctx, '職員からの声：' + Trial.STATES[p.state], f.id, U.str(patch.note || ''), f.facilityId);
    return { id: f.id, state: p.state, stateLabel: Trial.STATES[p.state], note: patch.note !== undefined ? patch.note : U.str(f.note) };
  }
};

var GS_V_Oversight = '6.0.0';
