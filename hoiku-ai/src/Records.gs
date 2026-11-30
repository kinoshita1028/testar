/**
 * ほいくAI — 書類・記録（日誌、週案、連絡文、園だより、行事、ヒヤリハット、会議録…）
 *
 * 一覧用の情報は「記録」シート、内容は「記録の内容」シートに分けて保存します。
 * 保存のたびに変わった項目を「変更履歴」に残し、項目を選んで元に戻せます。
 */
var Records = (function () {
  var META_KEYS = ['title', 'classId', 'date', 'templateId'];
  var META_LABELS = { title: 'タイトル', classId: 'クラス', date: '日付', templateId: '書式', status: '状態', deleted: '削除', conflictCopy: '別保存' };

  function slim(r) {
    return {
      id: r.id, facilityId: r.facilityId, classId: r.classId, docType: r.docType, templateId: r.templateId,
      date: r.date, title: r.title, summary: r.summary, status: r.status, approvals: r.approvals || [],
      createdBy: r.createdBy, createdByName: r.createdByName, createdAt: r.createdAt, submittedAt: r.submittedAt || '',
      updatedBy: r.updatedBy, updatedAt: r.updatedAt, deleted: !!r.deleted, hasDoc: !!r.docUrl, hasPdf: !!r.pdfUrl,
      facets: r.facets || {}, version: Number(r.version) || 1, conflictOf: r.conflictOf || ''
    };
  }

  function flatten(rec, content) {
    var o = {};
    META_KEYS.forEach(function (k) { o[k] = rec[k] === undefined ? '' : rec[k]; });
    Object.keys(content || {}).forEach(function (k) {
      var v = content[k];
      o['c.' + k] = v && typeof v === 'object' ? JSON.stringify(v) : U.str(v);
    });
    return o;
  }

  function className(id) {
    if (!id) return '';
    var c = Db.all('classes').filter(function (x) { return x.id === id; })[0];
    return c ? c.name : '';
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
    var cls = className(classId);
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

  function missingRequired(fields, content) {
    return fields.filter(function (f) {
      if (!f.required) return false;
      var v = content[f.key];
      if (Array.isArray(v)) return !v.some(function (r) { return Object.keys(r).some(function (k) { return k !== 'row' && U.str(r[k]).trim(); }); });
      return !U.str(v).trim();
    }).map(function (f) { return f.label; });
  }

  function list(p, ctx) {
    var facs = ctx.facilities;
    var rows = Db.all('records').filter(function (r) { return facs.indexOf(r.facilityId) >= 0; });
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

  function get(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assert(Auth.canView(ctx, r), 'この記録を見る権限がありません。');
    var body = Db.get('bodies', p.id);
    var tpl = Templates.resolve(r.docType, r.facilityId, r.templateId, ctx);
    var out = slim(r);
    out.content = body ? (body.content || {}) : {};
    out.template = tpl;
    out.canEdit = Auth.canEdit(ctx, r) && !r.deleted;
    out.canApprove = Auth.canApprove(ctx, r) && r.status === 'submitted' && !r.deleted;
    out.canDelete = (r.createdBy === ctx.email || ctx.can.editOthers) && !r.deleted;
    out.missing = missingRequired(tpl.fields, out.content);
    return out;
  }

  /** 画面から届いた内容を、保存する形に整える */
  function prepare(p, ctx, existing) {
    var docType = p.docType;
    var facilityId = existing ? existing.facilityId : (p.facilityId || ctx.facilityId);
    Auth.assertFacility(ctx, facilityId);
    var tpl = Templates.resolve(docType, facilityId, p.templateId || (existing && existing.templateId), ctx);
    var content = cleanContent(tpl.fields, p.content);
    var classId = p.classId !== undefined ? U.str(p.classId) : (existing ? existing.classId : '');
    if (classId) {
      var cls = Db.all('classes').filter(function (c) { return c.id === classId; })[0];
      if (!cls || cls.facilityId !== facilityId) classId = '';
    }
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

  /** 新しい記録として保存（opts.conflictOf があれば「別保存」） */
  function insertNew(d, ctx, opts) {
    opts = opts || {};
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
    Db.insert('bodies', { id: id, content: d.content });
    Db.insert('records', meta);
    var flatAfter = flatten(meta, d.content);
    History.add(ctx, 'records', id, meta.facilityId, opts.conflictOf ? '作成（別保存）' : '作成', {}, flatAfter, Object.keys(flatAfter).filter(function (k) { return flatAfter[k] !== ''; }));
    Logs.op(ctx, opts.conflictOf ? '同時に直されたため別に保存' : '記録を作成', id,
      DOC_TYPES[meta.docType].label + '：' + meta.title + (opts.conflictOf ? '（元の記録：' + opts.conflictOf + '）' : ''), meta.facilityId);
    return id;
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
   * 保存する
   * baseVersion：画面で開いたときの「内容の版」。開いたあとにほかの人が内容を変えていたら、
   * 上書きせずに、同じ場所（園・クラス・書類の種類・日付）へ「別保存」として新しい記録を作る。
   * untouched：画面で何も変えていない（提出だけなど）。内容は書き込まない。
   */
  function save(p, ctx) {
    if (!DOC_TYPES[p.docType]) throw new AppError('書類の種類が正しくありません。');
    var res;
    if (p.id) {
      res = Db.withLock(function () { return writeExisting(p, ctx); }, ['records', 'bodies']);
    } else {
      res = { id: insertNew(prepare(p, ctx, null), ctx) };
    }
    if (p.submit && !res.conflict) setStatus({ id: res.id, action: 'submit' }, ctx);
    var out = get({ id: res.id }, ctx);
    out.reopened = !!res.reopened;
    if (res.conflict) out.conflict = res.conflict;
    return out;
  }

  function writeExisting(p, ctx) {
    var existing = Db.get('records', p.id);
    if (!existing) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assertFacility(ctx, existing.facilityId);
    Auth.assert(Auth.canEdit(ctx, existing), 'この記録を書き換える権限がありません。');
    if (p.untouched) return { id: existing.id, unchanged: true };
    var d = prepare(p, ctx, existing);
    var id = existing.id;
    if (existing.deleted) {
      // 開いているあいだに、ほかの人がこの記録を削除していた → 書いた内容はゴミ箱に入れず、同じ場所に新しい記録として残す
      var newId = insertNew(d, ctx);
      History.add(ctx, 'records', id, existing.facilityId, '別保存', {}, { conflictCopy: newId }, ['conflictCopy']);
      return {
        id: newId,
        conflict: {
          originalId: id, originalTitle: existing.title, copyId: newId, originalDeleted: true,
          savedBy: userName(existing.updatedBy), savedAt: existing.updatedAt, savedByMe: existing.updatedBy === ctx.email, canEditOriginal: false
        }
      };
    }
    var oldBody = Db.get('bodies', id);
    var oldContent = oldBody ? oldBody.content || {} : {};
    var before = flatten(existing, oldContent);
    var after = flatten(d.meta, d.content);
    var changed = History.diff(before, after);
    if (!changed.length) return { id: id, unchanged: true };
    var cur = Number(existing.version) || 1;
    var base = p.baseVersion;
    if (base !== undefined && base !== null && base !== '' && Number(base) !== cur) {
      // 開いたあとに、ほかの人が内容を保存していた → 上書きせずに別保存
      var savedBy = existing.contentBy || existing.updatedBy;
      var savedAt = existing.contentAt || existing.updatedAt;
      d.meta.title = U.str(existing.title) + '（' + ctx.name + 'の別保存 ' + mdhm(d.now) + '）';
      var copyId = insertNew(d, ctx, { conflictOf: id });
      History.add(ctx, 'records', id, existing.facilityId, '別保存', {}, { conflictCopy: copyId }, ['conflictCopy']);
      return {
        id: copyId,
        conflict: {
          originalId: id, originalTitle: existing.title, copyId: copyId,
          savedBy: userName(savedBy), savedAt: savedAt, savedByMe: savedBy === ctx.email,
          canEditOriginal: Auth.canEdit(ctx, existing) && !existing.deleted
        }
      };
    }
    var meta = d.meta;
    var reopened = false;
    meta.version = cur + 1;
    meta.contentBy = ctx.email;
    meta.contentAt = d.now;
    if ((existing.status === 'approved' || existing.status === 'submitted') && !ctx.can.approve) {
      meta.status = 'draft';
      reopened = true;
    }
    if (oldBody) Db.update('bodies', id, { content: d.content });
    else Db.insert('bodies', { id: id, content: d.content });
    Db.update('records', id, meta);
    History.add(ctx, 'records', id, existing.facilityId, '更新', before, after, changed);
    Logs.op(ctx, '記録を更新', id, meta.title + '（' + changed.length + '項目）', existing.facilityId);
    return { id: id, reopened: reopened };
  }

  /**
   * 「別保存」の内容を元の記録に反映する（はっきり選んだときだけの上書き。変更の記録に残る）
   * p.id：別保存の記録 p.originalVersion：見くらべたときの元の記録の版
   */
  function applyCopy(p, ctx) {
    return Db.withLock(function () {
      var copy = Db.get('records', p.id);
      if (!copy || copy.deleted || !copy.conflictOf) throw new AppError('別保存の記録が見つかりません。', 'NOT_FOUND');
      Auth.assert(Auth.canView(ctx, copy), 'この記録を見る権限がありません。');
      var orig = Db.get('records', copy.conflictOf);
      if (!orig || orig.deleted) throw new AppError('元の記録が見つかりません（削除されたかもしれません）。', 'NOT_FOUND');
      Auth.assert(Auth.canEdit(ctx, orig), '元の記録を書き換える権限がありません。');
      var cur = Number(orig.version) || 1;
      if (p.originalVersion !== undefined && p.originalVersion !== '' && Number(p.originalVersion) !== cur) {
        throw new AppError('見くらべているあいだに、元の記録がまた保存されました。もう一度「見くらべる」を開いてください。', 'CONFLICT');
      }
      var copyBody = Db.get('bodies', copy.id);
      var content = copyBody ? copyBody.content || {} : {};
      var origBody = Db.get('bodies', orig.id);
      var oldContent = origBody ? origBody.content || {} : {};
      var tpl = Templates.resolve(orig.docType, orig.facilityId, copy.templateId || orig.templateId, ctx);
      var now = U.now();
      var meta = {
        templateId: copy.templateId, classId: copy.classId, date: dateOf(orig.docType, content, orig.date),
        summary: summaryOf(tpl.fields, content), facets: facetsOf(tpl.fields, content),
        updatedBy: ctx.email, updatedAt: now, contentBy: ctx.email, contentAt: now, version: cur + 1
      };
      if ((orig.status === 'approved' || orig.status === 'submitted') && !ctx.can.approve) meta.status = 'draft';
      var before = flatten(orig, oldContent);
      var after = flatten(Object.assign({}, orig, meta), content);
      var changed = History.diff(before, after);
      if (origBody) Db.update('bodies', orig.id, { content: content }); else Db.insert('bodies', { id: orig.id, content: content });
      Db.update('records', orig.id, meta);
      History.add(ctx, 'records', orig.id, orig.facilityId, '別保存から反映', before, after, changed);
      Logs.op(ctx, '別保存の内容を元の記録に反映', orig.id, orig.title + '（' + changed.length + '項目・別保存 ' + copy.id + '）', orig.facilityId);
      // 反映した別保存は「削除したもの」へ（あとから戻せる）
      if (copy.createdBy === ctx.email || ctx.can.editOthers) {
        Db.update('records', copy.id, { deleted: true, updatedAt: now, updatedBy: ctx.email });
        History.add(ctx, 'records', copy.id, copy.facilityId, '削除（反映済み）', { deleted: false }, { deleted: true }, ['deleted']);
      }
      return get({ id: orig.id }, ctx);
    }, ['records', 'bodies']);
  }

  function setStatus(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r || r.deleted) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assert(Auth.canView(ctx, r));
    var approvals = r.approvals || [];
    var status = r.status;
    var now = U.now();
    var label = '';
    if (p.action === 'submit') {
      Auth.assert(Auth.canEdit(ctx, r));
      status = 'submitted';
      label = '提出';
    } else if (p.action === 'withdraw') {
      Auth.assert(Auth.canEdit(ctx, r));
      status = 'draft';
      label = '提出の取り消し';
    } else if (p.action === 'approve') {
      Auth.assert(Auth.canApprove(ctx, r), '確認できるのは主任・園長です。');
      approvals = approvals.filter(function (a) { return !(a.email === ctx.email && a.type === 'approve'); });
      approvals.push({ type: 'approve', role: ctx.role, roleLabel: ctx.roleLabel, name: ctx.name, email: ctx.email, at: now, comment: U.str(p.comment) });
      var needDirector = Settings.get('approveFlow') === 'director';
      status = (needDirector && ctx.role === 'leader') ? 'submitted' : 'approved';
      label = '確認';
    } else if (p.action === 'return') {
      Auth.assert(Auth.canApprove(ctx, r), '差し戻しできるのは主任・園長です。');
      if (!U.str(p.comment).trim()) throw new AppError('差し戻す理由を書いてください。');
      approvals.push({ type: 'return', role: ctx.role, roleLabel: ctx.roleLabel, name: ctx.name, email: ctx.email, at: now, comment: U.str(p.comment) });
      status = 'returned';
      label = '差し戻し';
    } else {
      throw new AppError('操作が正しくありません。');
    }
    var upd = { status: status, approvals: approvals, updatedAt: now, updatedBy: ctx.email };
    if (p.action === 'submit') upd.submittedAt = now;
    Db.update('records', r.id, upd);
    History.add(ctx, 'records', r.id, r.facilityId, label, { status: r.status }, { status: status }, ['status']);
    Logs.op(ctx, '記録の' + label, r.id, r.title + (p.comment ? '／' + p.comment : ''), r.facilityId);
    if (p.action === 'submit') Notify.submitted(r, ctx);
    if (p.action === 'return') Notify.returned(r, ctx, p.comment);
    // 確認済みになったら PDF で保管（設定）。うまくいかなくても確認は止めず、結果を画面と管理者に知らせる
    var autoPdf = status === 'approved' && Settings.bool('autoPdf') ? Exporter.autoArchive(r.id, ctx) : null;
    var out = get({ id: r.id }, ctx);
    if (autoPdf) out.autoPdf = autoPdf;
    return out;
  }

  function remove(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r || r.deleted) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assert(Auth.canView(ctx, r) && (r.createdBy === ctx.email || ctx.can.editOthers), '削除できるのは作成した人か、主任・園長です。');
    Db.update('records', r.id, { deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'records', r.id, r.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '記録を削除', r.id, r.title, r.facilityId);
    return true;
  }

  function undelete(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assert(Auth.canView(ctx, r) && (r.createdBy === ctx.email || ctx.can.editOthers));
    Db.update('records', r.id, { deleted: false, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'records', r.id, r.facilityId, '復元', { deleted: true }, { deleted: false }, ['deleted']);
    Logs.op(ctx, '削除した記録を復元', r.id, r.title, r.facilityId);
    return get({ id: r.id }, ctx);
  }

  /** 選んだ項目だけ元に戻す */
  function restoreFields(entry, keys, ctx) {
    var r = Db.get('records', entry.entityId);
    if (!r) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Auth.assert(Auth.canEdit(ctx, r), 'この記録を元に戻す権限がありません。');
    var body = Db.get('bodies', r.id);
    var content = body ? body.content || {} : {};
    var before = flatten(r, content);
    var patch = {};
    keys.forEach(function (k) {
      if (!(k in (entry.before || {})) && !(k in (entry.after || {}))) return;
      var v = (entry.before || {})[k];
      if (v === undefined) v = '';
      if (k.indexOf('c.') === 0) {
        var key = k.slice(2);
        var parsed = U.str(v);
        if (/^[\[{]/.test(parsed)) parsed = U.parseJson(parsed, parsed);
        content[key] = parsed;
      } else if (META_KEYS.indexOf(k) >= 0) {
        patch[k] = v;
      }
    });
    if (patch.date === undefined) patch.date = dateOf(r.docType, content, r.date);
    if (patch.classId) {
      // 別の園のクラスには戻さない
      var cls = Db.all('classes').filter(function (c) { return c.id === patch.classId; })[0];
      if (!cls || cls.facilityId !== r.facilityId) delete patch.classId;
    }
    patch.updatedAt = U.now();
    patch.updatedBy = ctx.email;
    patch.contentAt = patch.updatedAt;
    patch.contentBy = ctx.email;
    patch.version = (Number(r.version) || 1) + 1;
    var tpl = Templates.resolve(r.docType, r.facilityId, r.templateId, ctx);
    patch.summary = summaryOf(tpl.fields, content);
    patch.facets = facetsOf(tpl.fields, content);
    if (body) Db.update('bodies', r.id, { content: content }); else Db.insert('bodies', { id: r.id, content: content });
    Db.update('records', r.id, patch);
    var after = flatten(Object.assign({}, r, patch), content);
    var changed = History.diff(before, after);
    History.add(ctx, 'records', r.id, r.facilityId, '復元', before, after, changed);
    Logs.op(ctx, '記録の項目を元に戻す', r.id, r.title + '：' + changed.map(function (k) { return labelOf(k, tpl); }).join('、'), r.facilityId);
    return get({ id: r.id }, ctx);
  }

  function labelOf(k, tpl) {
    if (META_LABELS[k]) return META_LABELS[k];
    if (k.indexOf('c.') === 0 && tpl) {
      var f = tpl.fields.filter(function (x) { return x.key === k.slice(2); })[0];
      if (f) return f.label;
    }
    return k;
  }

  /** 確認待ち（主任・園長） */
  function review(p, ctx) {
    if (!ctx.can.approve) return { items: [] };
    var rows = Db.all('records').filter(function (r) {
      return !r.deleted && r.status === 'submitted' && ctx.facilities.indexOf(r.facilityId) >= 0 &&
        !(r.approvals || []).some(function (a) { return a.type === 'approve' && a.email === ctx.email; });
    });
    rows.sort(function (a, b) { return a.updatedAt < b.updatedAt ? -1 : 1; });
    return { items: rows.map(slim) };
  }

  /** AIに渡す参考資料の候補（前の日の日誌、先週の日誌など） */
  function suggestRefs(p, ctx) {
    var facilityId = p.facilityId || ctx.facilityId;
    Auth.assertFacility(ctx, facilityId);
    var date = p.date || U.today();
    // 「別保存」は同じ日の記録が2つあるのと同じなので、参考の候補には元の記録だけを出す
    var all = Db.all('records').filter(function (r) { return !r.deleted && !r.conflictOf && r.facilityId === facilityId && r.id !== p.excludeId; });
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

  /** ホームに出す件数 */
  function counts(ctx) {
    var rows = Db.all('records').filter(function (r) { return !r.deleted && ctx.facilities.indexOf(r.facilityId) >= 0; });
    var today = U.today();
    var month = U.month();
    // 今月、自分が提出した記録の数（ホームの「がんばりシール」用。自分の分だけで、ほかの人とは比べない）
    var res = { review: 0, drafts: 0, returned: 0, todayDiary: {}, mySubmittedThisMonth: 0 };
    rows.forEach(function (r) {
      if (r.createdBy === ctx.email && (r.status === 'submitted' || r.status === 'approved') &&
        String(r.submittedAt || (r.status === 'submitted' ? r.updatedAt : '') || '').slice(0, 7) === month) res.mySubmittedThisMonth++;
      if (r.status === 'submitted' && ctx.can.approve && !(r.approvals || []).some(function (a) { return a.type === 'approve' && a.email === ctx.email; })) res.review++;
      if (r.createdBy === ctx.email && r.status === 'draft') res.drafts++;
      if (r.createdBy === ctx.email && r.status === 'returned') res.returned++;
      // 今日の日誌は元の記録を指す（別保存しかなければ別保存）
      if (r.docType === 'diary' && r.date === today && r.classId && (!r.conflictOf || !res.todayDiary[r.classId])) res.todayDiary[r.classId] = { id: r.id, status: r.status, copy: !!r.conflictOf };
    });
    return res;
  }

  /** 記録をAIに渡すための文章にする */
  function asText(ids, ctx, maxEach) {
    var recs = Db.getMany('records', ids);
    var bodies = Db.getMany('bodies', ids);
    return ids.map(function (id) {
      var r = recs[id];
      if (!r || !Auth.canView(ctx, r)) return '';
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
  }

  return {
    list: list, get: get, save: save, setStatus: setStatus, remove: remove, undelete: undelete,
    restoreFields: restoreFields, applyCopy: applyCopy, review: review, suggestRefs: suggestRefs, counts: counts, asText: asText,
    slim: slim, labelOf: labelOf, className: className, missingRequired: missingRequired, META_LABELS: META_LABELS
  };
})();
