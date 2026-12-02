/**
 * ほいくAI — 記録の一生（保存・提出・確認・差し戻し・削除・元に戻す・別保存の反映）
 *
 * v6 で Records.gs から移しました（中身は今までと同じ）。記録を書きかえる処理は、これから
 * Records.mutate（ロックの中で読み直してから書く）を通すようにします。状態の決まり・版にしばった確認・
 * 確認済みを直すときの理由などは WS-A が入れます（spec 1.1）。ほかのファイルの関数は、呼ばれたときに参照します。
 */
var RecordLife = (function () {
  var mutating = 0;

  /**
   * 記録を書きかえるときの入口：記録と記録の内容のロックを取ってから、記録を読み直して fn(rec, tx) を呼ぶ。
   *  rec：ロックの中で読んだ記録（見つからないときは NOT_FOUND）
   *  tx.body()：記録の内容の行（読むのは必要になったとき1回だけ。ないときは null）
   *  tx.content()：内容（ないときは {}）
   *  tx.saveRecord(patch)：記録の行を書く（rec にも反映）
   *  tx.saveBody(patch)：記録の内容の行を書く（なければ作る）
   * メール・ドライブ・PDF の処理は、ロックを外してから（mutate が返ったあとで）行います。
   */
  function mutate(id, ctx, fn) {
    return Db.withLock(function () {
      var rec = Db.get('records', id);
      if (!rec) throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
      var bodyRow;
      var tx = {
        body: function () {
          if (bodyRow === undefined) bodyRow = Db.get('bodies', id) || null;
          return bodyRow;
        },
        content: function () {
          var b = tx.body();
          return b ? b.content || {} : {};
        },
        saveRecord: function (patch) {
          Db.update('records', id, patch);
          Object.keys(patch).forEach(function (k) { rec[k] = patch[k]; });
          return rec;
        },
        saveBody: function (patch) {
          var b = tx.body();
          if (b) Db.update('bodies', id, patch);
          else { b = { id: id }; Db.insert('bodies', Object.assign({ id: id }, patch)); }
          Object.keys(patch).forEach(function (k) { b[k] = patch[k]; });
          bodyRow = b;
          return b;
        }
      };
      mutating++;
      try {
        return fn(rec, tx);
      } finally {
        mutating--;
      }
    }, ['records', 'bodies']);
  }

  /** いま mutate の中か（記録の内容を mutate の外で書いていないかを確かめるため） */
  function inMutate() {
    return mutating > 0;
  }

  function userName(email) {
    if (!email) return '';
    var u = Db.get('users', email);
    return u && u.name ? u.name : email;
  }

  /**
   * 提出中・確認済みの書類の内容を直したとき、状態をそのままにする人か（そうでない人が直すと「下書き」に戻る）。
   * 今までどおり、確認できる人（主任・園長・指名された本部）と管理者。v6 で管理者は確認しなくなったが、直したときの動きは変えない。
   * WS-A fills this in（確認済みは REOPEN_REQUIRED、提出中は状態のまま版だけ上げる。spec 1.1 の表）
   */
  function keepsStatusOnEdit(ctx) {
    return !!(ctx.can.approve || ctx.role === 'admin');
  }

  /** 「12/05 14:30」の形 */
  function mdhm(at) {
    var s = U.str(at);
    return s.length >= 16 ? s.slice(5, 7) + '/' + s.slice(8, 10) + ' ' + s.slice(11, 16) : s;
  }

  function missingRequired(fields, content) {
    return fields.filter(function (f) {
      if (!f.required) return false;
      var v = content[f.key];
      if (Array.isArray(v)) return !v.some(function (r) { return Object.keys(r).some(function (k) { return k !== 'row' && U.str(r[k]).trim(); }); });
      return !U.str(v).trim();
    }).map(function (f) { return f.label; });
  }

  /** 1件の記録を画面に出す形にする（RecordRead.get が、見られることを確かめてから呼ぶ） */
  function decorate(ctx, r, body) {
    var tpl = Templates.resolve(r.docType, r.facilityId, r.templateId, ctx);
    var out = RecordRead.slim(r);
    out.content = body ? (body.content || {}) : {};
    out.template = tpl;
    out.canEdit = Access.canEdit(ctx, r) && !r.deleted;
    out.canApprove = Approval.canApprove(ctx, r) && STATUS_WAITING.indexOf(r.status) >= 0 && !r.deleted;
    out.canDelete = (r.createdBy === ctx.email || ctx.can.editOthers) && !r.deleted;
    out.missing = missingRequired(tpl.fields, out.content);
    return out;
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
      RecordSave.warm();
      res = Db.withLock(function () { return writeContent(p, ctx); }, ['records', 'bodies']);
    } else {
      res = RecordSave.create(p, ctx);   // WS-E：作り直し（clientKey）・同じ日の書類（sameDay）・大きさの確かめ。spec 5.6
    }
    if (p.submit && !res.conflict) setStatus({ id: res.id, action: 'submit' }, ctx);
    var out = RecordRead.get({ id: res.id }, ctx);
    out.reopened = !!res.reopened;
    if (res.conflict) out.conflict = res.conflict;
    RecordSave.annotate(out, p, res);   // WS-E：adjusted（週のはじめ）・retried・duplicateOf
    return out;
  }

  /** 内容を書く（今までの writeExisting。ロックの中で呼ぶ） */
  function writeContent(p, ctx) {
    var existing = Access.assertView(ctx, Db.get('records', p.id));
    Auth.assertFacility(ctx, existing.facilityId);
    Auth.assert(Access.canEdit(ctx, existing), 'この記録を書き換える権限がありません。');
    if (p.untouched) return { id: existing.id, unchanged: true };
    var again = RecordSave.repeated(existing, p, ctx);   // WS-E：同じ saveId のくり返しは今の記録を返す。spec 5.6
    if (again) return again;
    var d = RecordSave.prepare(p, ctx, existing);
    var id = existing.id;
    if (existing.deleted) {
      // 開いているあいだに、ほかの人がこの記録を削除していた → 書いた内容はゴミ箱に入れず、同じ場所に新しい記録として残す
      var newId = RecordSave.insertNew(d, ctx);
      if (d.conflict) return { id: newId, conflict: d.conflict };   // WS-E：同じ日の書類がもうあった → その別保存（spec 5.6）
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
    var before = RecordSave.flatten(existing, oldContent);
    var after = RecordSave.flatten(d.meta, d.content);
    var changed = History.diff(before, after);
    if (!changed.length) return { id: id, unchanged: true };
    var cur = Number(existing.version) || 1;
    var base = p.baseVersion;
    if (base !== undefined && base !== null && base !== '' && Number(base) !== cur && !RecordSave.sameSaver(existing, p, ctx)) {   // WS-E：prevSaveId
      // 開いたあとに、ほかの人が内容を保存していた → 上書きせずに別保存
      var savedBy = existing.contentBy || existing.updatedBy;
      var savedAt = existing.contentAt || existing.updatedAt;
      d.meta.title = U.str(existing.title) + '（' + ctx.name + 'の別保存 ' + mdhm(d.now) + '）';
      var copyId = RecordSave.insertNew(d, ctx, { conflictOf: id });
      History.add(ctx, 'records', id, existing.facilityId, '別保存', {}, { conflictCopy: copyId }, ['conflictCopy']);
      return {
        id: copyId,
        conflict: {
          originalId: id, originalTitle: existing.title, copyId: copyId,
          savedBy: userName(savedBy), savedAt: savedAt, savedByMe: savedBy === ctx.email,
          canEditOriginal: Access.canEdit(ctx, existing) && !existing.deleted
        }
      };
    }
    var moved = RecordSave.moveCheck(existing, d, ctx, p);   // WS-E：日付・クラスを変えて、ほかの元の記録がある枠に移る → 別保存（spec 5.6）
    if (moved) return moved;
    var meta = d.meta;
    var reopened = false;
    meta.version = cur + 1;
    meta.contentBy = ctx.email;
    meta.contentAt = d.now;
    if ((existing.status === 'approved' || STATUS_WAITING.indexOf(existing.status) >= 0) && !keepsStatusOnEdit(ctx)) {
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
      Access.assertView(ctx, copy);
      var orig = Db.get('records', copy.conflictOf);
      if (!orig || orig.deleted) throw new AppError('元の記録が見つかりません（削除されたかもしれません）。', 'NOT_FOUND');
      Auth.assert(Access.canEdit(ctx, orig), '元の記録を書き換える権限がありません。');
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
        templateId: copy.templateId, classId: copy.classId, date: RecordSave.dateOf(orig.docType, content, orig.date),
        summary: RecordSave.summaryOf(tpl.fields, content), facets: RecordSave.facetsOf(tpl.fields, content),
        updatedBy: ctx.email, updatedAt: now, contentBy: ctx.email, contentAt: now, version: cur + 1
      };
      if ((orig.status === 'approved' || STATUS_WAITING.indexOf(orig.status) >= 0) && !keepsStatusOnEdit(ctx)) meta.status = 'draft';
      meta.slotKey = RecordSave.slotFor(orig, Object.assign({}, orig, meta), content, ctx, 'apply');   // WS-E：書類の枠（spec 5.6）
      var before = RecordSave.flatten(orig, oldContent);
      var after = RecordSave.flatten(Object.assign({}, orig, meta), content);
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
      return RecordRead.get({ id: orig.id }, ctx);
    }, ['records', 'bodies']);
  }

  function setStatus(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r || r.deleted) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Access.assertView(ctx, r);
    var approvals = r.approvals || [];
    var status = r.status;
    var now = U.now();
    var label = '';
    if (p.action === 'submit') {
      Auth.assert(Access.canEdit(ctx, r));
      RecordSave.assertNotCopy(r, ctx);   // WS-E：別保存は提出できない（COPY）。spec 5.6
      status = 'submitted';
      label = '提出';
    } else if (p.action === 'withdraw') {
      Auth.assert(Access.canEdit(ctx, r));
      status = 'draft';
      label = '提出の取り消し';
    } else if (p.action === 'approve') {
      Auth.assert(Approval.canApprove(ctx, r), '確認できるのは主任・園長です。');
      approvals = approvals.filter(function (a) { return !(a.email === ctx.email && a.type === 'approve'); });
      approvals.push({ type: 'approve', role: ctx.role, roleLabel: ctx.roleLabel, name: ctx.name, email: ctx.email, at: now, comment: U.str(p.comment) });
      var needDirector = Settings.get('approveFlow') === 'director';
      status = (needDirector && ctx.role === 'leader') ? 'submitted' : 'approved';
      label = '確認';
    } else if (p.action === 'return') {
      Auth.assert(Approval.canApprove(ctx, r), '差し戻しできるのは主任・園長です。');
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
    var out = RecordRead.get({ id: r.id }, ctx);
    if (autoPdf) out.autoPdf = autoPdf;
    return out;
  }

  function remove(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r || r.deleted) throw new AppError('記録が見つかりません。', 'NOT_FOUND');
    Access.assertView(ctx, r);
    Auth.assert(r.createdBy === ctx.email || ctx.can.editOthers, '削除できるのは作成した人か、主任・園長です。');
    Db.update('records', r.id, { deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'records', r.id, r.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '記録を削除', r.id, r.title, r.facilityId);
    return true;
  }

  function undelete(p, ctx) {
    Db.withLock(function () {
      var r = Access.assertView(ctx, Db.get('records', p.id));
      Auth.assert(r.createdBy === ctx.email || ctx.can.editOthers);
      var body = Db.get('bodies', r.id);
      // WS-E：削除していたあいだに、同じクラス・日の書類がほかに作られていたら戻さない（SLOT_TAKEN。spec 5.6）
      var slot = RecordSave.slotFor(r, Object.assign({}, r, { deleted: false }), body ? body.content || {} : {}, ctx, 'undelete');
      Db.update('records', r.id, { deleted: false, slotKey: slot, updatedAt: U.now(), updatedBy: ctx.email });
      History.add(ctx, 'records', r.id, r.facilityId, '復元', { deleted: true }, { deleted: false }, ['deleted']);
      Logs.op(ctx, '削除した記録を復元', r.id, r.title, r.facilityId);
    }, ['records', 'bodies']);
    return RecordRead.get({ id: p.id }, ctx);
  }

  /** 選んだ項目だけ元に戻す */
  function restoreFields(entry, keys, ctx) {
    // WS-E：書類の枠を確かめてから書くので、ロックの中で（spec 5.6）
    return Db.withLock(function () {
      var r = Access.assertView(ctx, Db.get('records', entry.entityId));
      Auth.assert(Access.canEdit(ctx, r), 'この記録を元に戻す権限がありません。');
      var body = Db.get('bodies', r.id);
      var content = body ? body.content || {} : {};
      var before = RecordSave.flatten(r, content);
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
        } else if (RecordSave.META_KEYS.indexOf(k) >= 0) {
          patch[k] = v;
        }
      });
      if (patch.date === undefined) patch.date = RecordSave.dateOf(r.docType, content, r.date);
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
      patch.summary = RecordSave.summaryOf(tpl.fields, content);
      patch.facets = RecordSave.facetsOf(tpl.fields, content);
      patch.slotKey = RecordSave.slotFor(r, Object.assign({}, r, patch), content, ctx, 'restore');   // WS-E：書類の枠（spec 5.6）
      if (body) Db.update('bodies', r.id, { content: content }); else Db.insert('bodies', { id: r.id, content: content });
      Db.update('records', r.id, patch);
      var after = RecordSave.flatten(Object.assign({}, r, patch), content);
      var changed = History.diff(before, after);
      History.add(ctx, 'records', r.id, r.facilityId, '復元', before, after, changed);
      Logs.op(ctx, '記録の項目を元に戻す', r.id, r.title + '：' + changed.map(function (k) { return RecordSave.labelOf(k, tpl); }).join('、'), r.facilityId);
      return RecordRead.get({ id: r.id }, ctx);
    }, ['records', 'bodies']);
  }

  /** 確認待ち（主任・園長）。確認待ち・再確認待ちで、自分がまだ確認していないもの */
  function review(p, ctx) {
    if (!ctx.can.approve) return { items: [] };
    var rows = Access.filter(ctx, Db.all('records')).filter(function (r) {
      return !r.deleted && STATUS_WAITING.indexOf(r.status) >= 0 && Approval.canApprove(ctx, r) &&
        !(r.approvals || []).some(function (a) { return a.type === 'approve' && a.email === ctx.email; });
    });
    rows.sort(function (a, b) { return a.updatedAt < b.updatedAt ? -1 : 1; });
    return { items: rows.map(RecordRead.slim) };
  }

  /** ホームの件数のうち、確認のもの（確認待ちの数） */
  function countsApproval(ctx, rows) {
    var res = { review: 0 };
    if (!ctx.can.approve) return res;
    rows.forEach(function (r) {
      if (STATUS_WAITING.indexOf(r.status) >= 0 && Approval.canApprove(ctx, r) &&
        !(r.approvals || []).some(function (a) { return a.type === 'approve' && a.email === ctx.email; })) res.review++;
    });
    return res;
  }

  /* ---------- v6 で足すもの（WS-A fills these in。spec 3.3） ---------- */

  /** 確認済みの書類を、理由を書いて開き直す（records.reopen） */
  function reopen(p, ctx) {
    // WS-A fills this in
    return U.notReady();
  }

  /** 確かめること（AIの要確認など）を「確かめた／確認中」にする（records.check） */
  function check(p, ctx) {
    // WS-A fills this in
    return U.notReady();
  }

  /** ヒヤリハットの第一報を園長・主任に知らせる（records.alert） */
  function alert(p, ctx) {
    // WS-A fills this in
    return U.notReady();
  }

  /** 確認した版（その版の内容と確認印）を開く（records.version） */
  function version(p, ctx) {
    // WS-A fills this in
    return U.notReady();
  }

  return {
    mutate: mutate, inMutate: inMutate, save: save, writeContent: writeContent, setStatus: setStatus, reopen: reopen,
    remove: remove, undelete: undelete, restoreFields: restoreFields, applyCopy: applyCopy, review: review,
    decorate: decorate, countsApproval: countsApproval, check: check, alert: alert, version: version,
    missingRequired: missingRequired
  };
})();

var GS_V_RecordLife = '6.0.0';
