/**
 * ほいくAI — 記録の一生（保存・提出・確認・差し戻し・開き直し・削除・元に戻す・別保存の反映）
 *
 * 状態の決まり（spec 1.1 の表）
 *  下書き・差し戻し  … 提出（確かめが通れば 確認待ち。前に確認された版があれば 再確認待ち）・内容の保存（版+1）・削除
 *  確認待ち・再確認待ち … 提出の取り消し・確認・差し戻し（開いた版にだけ）・内容の保存（状態のまま版+1。確かめが通らなくなったら下書き）
 *  確認済み          … 内容は直せない（REOPEN_REQUIRED）。理由を書いて「直す」（records.reopen）で開き直す
 * 記録を書きかえる処理は、すべて mutate（記録と記録の内容のロックを取り、ロックの中で読み直してから書く）を通ります。
 * メール・ドライブ・PDF の処理は、ロックを外してから行います。ほかのファイルの関数は、呼ばれたときに参照します。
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
   * 記録・記録の内容の行に書くのは、ここ（と新しい記録を作る RecordSave.insertNew）だけです（静的な確かめ recordsWrite）。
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

  /* ---------- 小さな道具 ---------- */

  function lower(e) { return U.str(e).trim().toLowerCase(); }

  function jsonList(v) {
    var x = U.parseJson(v, []);
    return Array.isArray(x) ? x : [];
  }

  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }

  function userName(email) {
    if (!email) return '';
    var u = Db.get('users', email);
    return u && u.name ? u.name : email;
  }

  /** 内容の指紋（sha256。spec 1.1-8） */
  function hashOf(content) {
    return U.sha256Hex(U.canonicalJson(content || {}));
  }

  /** 新しく作る記録の内容の行に足すもの（RecordSave.insertNew から呼ぶ） */
  function contentStamp(content, version) {
    return { bodyVersion: Number(version) || 1, contentHash: hashOf(content) };
  }

  function tplOf(rec, ctx) {
    return Templates.resolve(rec.docType, rec.facilityId, rec.templateId, ctx);
  }

  /** 「12/05 14:30」の形 */
  function mdhm(at) {
    var s = U.str(at);
    return s.length >= 16 ? s.slice(5, 7) + '/' + s.slice(8, 10) + ' ' + s.slice(11, 16) : s;
  }

  function invalid(rec) {
    return new AppError(ERROR_TEXT.INVALID_STATE, 'INVALID_STATE', { status: rec.status });
  }

  /** 削除されていない、見られる記録（ほかは「見つからない」） */
  function live(ctx, rec) {
    if (!rec || rec.deleted) throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
    return Access.assertView(ctx, rec);
  }

  /** 確認済みの書類を直せる人の決まり（creator＝作った人も / approver＝確認する人だけ） */
  function reopenByOf(rec) {
    var v = U.str(Settings.get('reopenBy.' + rec.docType)).trim();
    return v === 'creator' || v === 'approver' ? v : (REOPEN_BY_PRESET[rec.docType] || 'creator');
  }

  function reopenRequired(rec) {
    return new AppError(ERROR_TEXT.REOPEN_REQUIRED, 'REOPEN_REQUIRED', {
      approvedByName: U.str(rec.approvedBy), approvedAt: U.str(rec.approvedAt), reopenBy: reopenByOf(rec)
    });
  }

  /** 確認・差し戻しは、開いた版にだけ（版がない＝古い画面、版がちがう＝開いたあとに直された） */
  function checkVersion(p, rec) {
    if (p.version === undefined || p.version === null || p.version === '') throw new AppError(ERROR_TEXT.STALE_CLIENT, 'STALE_CLIENT');
    var cur = Number(rec.version) || 1;
    if (Number(p.version) !== cur) {
      throw new AppError(ERROR_TEXT.CHANGED, 'CHANGED', { version: cur, byName: userName(rec.contentBy || rec.updatedBy), at: U.str(rec.contentAt || rec.updatedAt) });
    }
  }

  /** 確認の記録・変更履歴に入れる「だれが」（メールアドレスは確認の記録にだけ。画面には出さない） */
  function who(ctx) {
    return { role: ctx.role, roleLabel: ctx.roleLabel, title: ctx.title || '', name: ctx.name };
  }

  function forHistory(e) {
    var o = {};
    ['type', 'roleLabel', 'title', 'name', 'at', 'comment', 'step', 'edited', 'proxy', 'delegateOf', 'reason', 'mode', 'fromVersion'].forEach(function (k) {
      if (e[k] !== undefined && e[k] !== '' && e[k] !== false) o[k] = e[k];
    });
    return o;
  }

  /** 保存してあるファイルのURL → ID */
  function fileIdOf(url) {
    var m = /\/d\/([^/?#]+)|[?&]id=([^&#]+)/.exec(U.str(url));
    return m ? (m[1] || m[2]) : '';
  }

  /* ---------- 確かめること（AIからの確認） ---------- */

  /** 画面から届いた「確かめること」を足す（同じ文は足さない）→ 足したあとの一覧（足さなかったら null） */
  function mergeChecks(body, add, ctx) {
    var list = Approval.checksOf(body).slice();
    var added = 0;
    [].concat(add || []).forEach(function (x) {
      var obj = x && typeof x === 'object';
      var text = U.str(obj ? x.text : x).replace(/[（(【]\s*要確認[^）)】]*[）)】]\s*$/, '').trim();
      if (!text || list.length >= 40) return;
      if (list.some(function (c) { return U.str(c.text) === text; })) return;
      list.push({
        id: U.id('C'), text: U.truncate(text, 200), field: obj ? U.str(x.field) : '', source: obj && x.source === 'user' ? 'user' : 'ai',
        reason: '', at: U.now(), by: ctx.name, done: false
      });
      added++;
    });
    return added ? list : null;
  }

  /** 内容を変えずに「確かめること」だけ足す（mutate の中で） */
  function addChecks(rec, tx, ctx, add) {
    if (!add || rec.status === 'approved') return false;
    var list = mergeChecks(tx.body(), add, ctx);
    if (!list) return false;
    tx.saveBody({ checks: list });
    var c = Approval.counts(Approval.readiness(rec, tx.body(), tplOf(rec, ctx)));
    tx.saveRecord({ openChecks: c.openChecks, pendingCount: c.pendingCount });
    return true;
  }

  /** 画面に出す「確かめること」（確かめた人のメールアドレスは出さない） */
  function publicChecks(body) {
    return Approval.checksOf(body).map(function (c) {
      return {
        id: c.id, text: c.text, field: c.field || '', source: c.source || 'ai', reason: c.reason || '', at: c.at || '',
        done: !!c.done, doneName: c.doneName || '', doneAt: c.doneAt || '', pending: !!c.pending
      };
    });
  }

  /* ---------- 内容を書く（mutate の中で） ---------- */

  /**
   * 内容を書く。変更履歴 → 記録の内容（bodyVersion = 版+1・指紋）→ 記録（版+1）の順（spec 1.1-8）。
   * 確認済みは、呼ぶ前に REOPEN_REQUIRED にしておく。確認待ち・再確認待ちは状態のまま版だけ上がり、
   * 前の版への確認は数えなくなる。確かめ（要確認・必須）が通らなくなったら下書きに戻す。
   * o：{ action, before, after, changed, meta, content, tpl, editors, saveId, checks }
   * → { version, backToDraft, submitBlocked, staleApprovals }
   */
  function writeBody(rec, tx, ctx, o) {
    var cur = Number(rec.version) || 1, next = cur + 1, now = U.now();
    var body = tx.body();
    var editors = jsonList(body && body.cycleEditors);
    [ctx.email].concat(o.editors || []).forEach(function (e) { e = lower(e); if (e && editors.indexOf(e) < 0) editors.push(e); });
    var checks = o.checks || (body ? body.checks : null);
    var meta = o.meta || {};
    meta.version = next;
    meta.contentBy = ctx.email;
    meta.contentAt = now;
    meta.updatedBy = ctx.email;
    meta.updatedAt = now;
    var probe = Object.assign({}, rec, meta);
    var rd = Approval.readiness(probe, { content: o.content, checks: checks }, o.tpl);
    var counts = Approval.counts(rd);
    meta.openChecks = counts.openChecks;
    meta.pendingCount = counts.pendingCount;
    var out = { version: next, staleApprovals: Approval.current(rec).length };
    var waiting = STATUS_WAITING.indexOf(rec.status) >= 0;
    if (waiting && !rd.ok) {
      meta.status = 'draft';
      out.backToDraft = true;
      out.submitBlocked = rd.items;
    }
    History.add(ctx, 'records', rec.id, rec.facilityId, o.action, o.before, o.after, o.changed);
    if (out.backToDraft) History.addStatus(ctx, rec, '下書きに戻す（確かめが必要）', rec.status, 'draft', { version: next, cycle: Number(rec.cycle) || 0 });
    var bodyPatch = { content: o.content, bodyVersion: next, contentHash: hashOf(o.content), cycleEditors: editors };
    if (o.saveId) bodyPatch.bodySaveId = U.str(o.saveId);
    if (o.checks) bodyPatch.checks = o.checks;
    tx.saveBody(bodyPatch);
    tx.saveRecord(meta);
    return out;
  }

  /** 1件の記録を画面に出す形にする（RecordRead.get が、見られることを確かめてから呼ぶ） */
  function decorate(ctx, r, body) {
    var tpl = tplOf(r, ctx);
    var out = RecordRead.slim(r);
    out.content = body ? (body.content || {}) : {};
    out.template = tpl;
    var mine = lower(r.createdBy) === ctx.email;
    var locked = r.status === 'approved';
    var waiting = STATUS_WAITING.indexOf(r.status) >= 0;
    out.locked = locked;
    out.canEdit = Access.canEdit(ctx, r) && !r.deleted && !locked;
    var plan = Approval.progress(r, Approval.plan(r));
    var pick = waiting && !r.deleted && !mine && !ctx.shared ? Approval.pick(plan, ctx.email) : {};
    var strict = U.str(Settings.get('approverEdit')).trim() === 'strict';
    var edited = jsonList(body && body.cycleEditors).indexOf(ctx.email) >= 0;
    out.canApprove = !!pick.slot && !(strict && edited);
    out.approveBlock = !waiting || r.deleted || out.canApprove ? '' : ctx.shared ? 'shared' : mine ? 'own' : pick.already ? 'done' : pick.slot ? 'edited' : 'not-eligible';
    out.approveEdited = !!pick.slot && edited;
    var deleteRule = deleteRuleOf(ctx, r);
    out.canDelete = deleteRule.can && !r.deleted;
    out.deleteNeedsReason = deleteRule.reason;
    var rd = Approval.readiness(r, body, tpl);
    out.readiness = { ok: rd.ok, items: rd.items };
    out.pending = rd.pending;
    out.checks = publicChecks(body);
    out.missing = rd.items.filter(function (i) { return i.kind === 'required'; }).map(function (i) { return i.label; });
    out.route = { key: plan.route, label: Approval.ROUTE_LABELS[plan.route] || '', steps: Approval.steps(r, plan) };
    out.noApprover = plan.noApprover;
    out.candidates = Approval.candidates(r, plan);
    var modes = reopenModes(ctx, r);
    out.canReopen = modes.length > 0;
    out.reopenModes = modes;
    out.reopenBy = reopenByOf(r);
    out.stage = Approval.stageOf(r);
    out.cycle = Number(r.cycle) || 0;
    out.approvedVersion = Number(r.approvedVersion) || 0;
    out.approvedAt = U.str(r.approvedAt);
    out.approvedBy = U.str(r.approvedBy);
    out.reopenedAs = U.str(r.reopened);
    out.escalatedAt = U.str(r.escalatedAt);
    out.openChecks = Number(r.openChecks) || 0;
    out.pendingCount = Number(r.pendingCount) || 0;
    var lastReturn = (r.approvals || []).filter(function (a) { return a && a.type === 'return'; }).slice(-1)[0];
    out.lastReturn = lastReturn ? { name: lastReturn.name || '', roleLabel: lastReturn.roleLabel || '', title: lastReturn.title || '', at: lastReturn.at || '', comment: lastReturn.comment || '' } : null;
    out.stamps = Approval.stamps(r, body);
    // 確認する人が直して確認した：作った人が開いたら印を消す（書くのは印があるときだけ。更新中は書かない）
    if (mine && U.bool(r.editedUnseen)) {
      out.editedByApprover = true;
      if (!Setup.maintenance()) {
        try { mutate(r.id, ctx, function (cur, tx) { if (U.bool(cur.editedUnseen)) tx.saveRecord({ editedUnseen: false }); }); }
        catch (e) { console.error('直されたことの印を消せませんでした: ' + e); }
      }
    }
    return out;
  }

  /**
   * 保存する
   * baseVersion：画面で開いたときの「内容の版」。開いたあとにほかの人が内容を変えていたら、
   * 上書きせずに、同じ場所（園・クラス・書類の種類・日付）へ「別保存」として新しい記録を作る。
   * untouched：画面で何も変えていない（提出だけなど）。内容は書き込まない。
   * checksAdd：AIの下書きで出た「確かめること」（AIからの確認）。submit：保存のあとに提出（確かめが通らなければ submitBlocked）
   */
  function save(p, ctx) {
    if (!DOC_TYPES[p.docType]) throw new AppError('書類の種類が正しくありません。');
    p = Object.assign({}, p, { content: Approval.normalizeContent(p.content || {}) });
    var res;
    if (p.id) {
      RecordSave.warm();
      res = mutate(p.id, ctx, function (rec, tx) {
        var r = writeContent(p, ctx, rec, tx);
        if (!r.conflict) r.report = firstReportDue(rec, tx);
        return r;
      });
    } else {
      var id = RecordSave.insertNew(RecordSave.prepare(p, ctx, null), ctx);
      res = { id: id, created: true };
      var text = JSON.stringify(p.content || {});
      if ((p.checksAdd && [].concat(p.checksAdd).length) || p.docType === 'incident' || /要確認|確認中/.test(text)) {
        res.report = mutate(id, ctx, function (rec, tx) {
          if (!addChecks(rec, tx, ctx, p.checksAdd)) {
            var c = Approval.counts(Approval.readiness(rec, tx.body(), tplOf(rec, ctx)));
            if (c.openChecks || c.pendingCount) tx.saveRecord({ openChecks: c.openChecks, pendingCount: c.pendingCount });
          }
          return firstReportDue(rec, tx);
        });
      }
    }
    // ヒヤリハットの第一報（受診が必要なけが）：ロックを外してから、1回だけ
    var reportSent = res.report ? Notify.firstReport(res.report.rec, ctx, res.report.level, res.report.occurredAt) : null;
    var submitInfo = null, submitBlocked = res.submitBlocked || null;
    if (p.submit && !res.conflict) {
      try { submitInfo = submit({ id: res.id }, ctx); }
      catch (e) {
        if (e && e.code === 'NEEDS_CHECK') submitBlocked = (e.detail && e.detail.items) || [];
        else throw e;
      }
    }
    var out = RecordRead.get({ id: res.id }, ctx);
    out.reopened = !!res.backToDraft;
    if (res.conflict) out.conflict = res.conflict;
    if (submitBlocked) out.submitBlocked = submitBlocked;
    if (res.staleApprovals) out.staleApprovals = res.staleApprovals;
    if (submitInfo) {
      if (submitInfo.already) out.already = true;
      if (submitInfo.noApprover) out.noApprover = true;
    }
    if (reportSent !== null) out.firstReport = { sent: reportSent };
    return out;
  }

  /** ヒヤリハットで、けがの程度が「受診が必要なけが」の最初の保存なら、第一報の日時を書いて送る準備（mutate の中で） */
  function firstReportDue(rec, tx) {
    if (rec.docType !== 'incident' || rec.deleted || U.str(rec.escalatedAt)) return null;
    var c = tx.content();
    if (U.str(c.level) !== Approval.SERIOUS_LEVEL) return null;
    tx.saveRecord({ escalatedAt: U.now() });
    return { rec: clone(rec), level: U.str(c.level), occurredAt: U.str(c.occurredAt) };
  }

  /** 内容を書く（mutate の中で呼ぶ。tx がないときは mutate を通す） */
  function writeContent(p, ctx, existing, tx) {
    if (!tx) return mutate(p.id, ctx, function (rec, t) { return writeContent(p, ctx, rec, t); });
    Access.assertView(ctx, existing);
    Auth.assertFacility(ctx, existing.facilityId);
    Auth.assert(Access.canEdit(ctx, existing), 'この記録を書き換える権限がありません。');
    var id = existing.id;
    if (p.untouched) { if (!existing.deleted) addChecks(existing, tx, ctx, p.checksAdd); return { id: id, unchanged: true }; }
    var d = RecordSave.prepare(p, ctx, existing);
    if (existing.deleted) {
      // 開いているあいだに、ほかの人がこの記録を削除していた → 書いた内容はゴミ箱に入れず、同じ場所に新しい記録として残す
      var newId = RecordSave.insertNew(d, ctx);
      History.add(ctx, 'records', id, existing.facilityId, '別保存', {}, { conflictCopy: newId }, ['conflictCopy']);
      return {
        id: newId,
        conflict: {
          originalId: id, originalTitle: existing.title, copyId: newId, originalDeleted: true,
          savedBy: userName(existing.updatedBy), savedAt: existing.updatedAt, savedByMe: existing.updatedBy === ctx.email, canEditOriginal: false
        }
      };
    }
    var oldContent = tx.content();
    var before = RecordSave.flatten(existing, oldContent);
    var after = RecordSave.flatten(d.meta, d.content);
    var changed = History.diff(before, after);
    if (!changed.length) { addChecks(existing, tx, ctx, p.checksAdd); return { id: id, unchanged: true }; }
    // 確認済みの内容は直さない（理由を書いて「直す」で開き直してから）
    if (existing.status === 'approved') throw reopenRequired(existing);
    var cur = Number(existing.version) || 1;
    var base = p.baseVersion;
    if (base !== undefined && base !== null && base !== '' && Number(base) !== cur) {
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
    var w = writeBody(existing, tx, ctx, {
      action: '更新', before: before, after: after, changed: changed, meta: d.meta, content: d.content, tpl: d.tpl,
      saveId: p.saveId, checks: mergeChecks(tx.body(), p.checksAdd, ctx)
    });
    Logs.op(ctx, '記録を更新', id, d.meta.title + '（' + changed.length + '項目）', existing.facilityId);
    return { id: id, version: w.version, backToDraft: !!w.backToDraft, submitBlocked: w.submitBlocked || null, staleApprovals: w.staleApprovals };
  }

  /**
   * 「別保存」の内容を元の記録に反映する（はっきり選んだときだけの上書き。変更の記録に残る）
   * p.id：別保存の記録 p.originalVersion：見くらべたときの元の記録の版
   * 確認済みの元の記録には反映しない（REOPEN_REQUIRED）。別保存を作った人も「今回直した人」に入れる
   */
  function applyCopy(p, ctx) {
    RecordSave.warm();
    var origId = mutate(p.id, ctx, function (copy, txc) {
      if (copy.deleted || !copy.conflictOf) throw new AppError('別保存の記録が見つかりません。', 'NOT_FOUND');
      Access.assertView(ctx, copy);
      var content = clone(txc.content());
      var oid = copy.conflictOf;
      mutate(oid, ctx, function (orig, tx) {
        if (orig.deleted) throw new AppError('元の記録が見つかりません（削除されたかもしれません）。', 'NOT_FOUND');
        Auth.assert(Access.canEdit(ctx, orig), '元の記録を書き換える権限がありません。');
        if (orig.status === 'approved') throw reopenRequired(orig);
        var cur = Number(orig.version) || 1;
        if (p.originalVersion !== undefined && p.originalVersion !== '' && p.originalVersion !== null && Number(p.originalVersion) !== cur) {
          throw new AppError('見くらべているあいだに、元の記録がまた保存されました。もう一度「見くらべる」を開いてください。', 'CONFLICT');
        }
        var tpl = Templates.resolve(orig.docType, orig.facilityId, copy.templateId || orig.templateId, ctx);
        var meta = {
          templateId: copy.templateId, classId: copy.classId, date: RecordSave.dateOf(orig.docType, content, orig.date),
          summary: RecordSave.summaryOf(tpl.fields, content), facets: RecordSave.facetsOf(tpl.fields, content)
        };
        var before = RecordSave.flatten(orig, tx.content());
        var after = RecordSave.flatten(Object.assign({}, orig, meta), content);
        var changed = History.diff(before, after);
        writeBody(orig, tx, ctx, {
          action: '別保存から反映', before: before, after: after, changed: changed, meta: meta, content: content, tpl: tpl,
          editors: [copy.createdBy, copy.contentBy]
        });
        Logs.op(ctx, '別保存の内容を元の記録に反映', orig.id, orig.title + '（' + changed.length + '項目・別保存 ' + copy.id + '）', orig.facilityId);
      });
      // 反映した別保存は「削除したもの」へ（あとから戻せる）
      if (lower(copy.createdBy) === ctx.email || ctx.can.editOthers) {
        History.add(ctx, 'records', copy.id, copy.facilityId, '削除（反映済み）', { deleted: false }, { deleted: true }, ['deleted']);
        txc.saveRecord({ deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
      }
      return oid;
    });
    return RecordRead.get({ id: origId }, ctx);
  }

  /* ---------- 状態を変える（records.status） ---------- */

  function setStatus(p, ctx) {
    var fns = { submit: submit, withdraw: withdraw, approve: approve, 'return': giveBack };
    var fn = fns[p.action];
    if (!fn) throw new AppError('操作が正しくありません。');
    var info = fn(p, ctx) || {};
    var out = RecordRead.get({ id: p.id }, ctx);
    ['already', 'noApprover', 'autoPdf'].forEach(function (k) { if (info[k] !== undefined) out[k] = info[k]; });
    return out;
  }

  /** 提出：下書き・差し戻しから。確かめ（要確認・AIからの確認・必須）が通らなければ NEEDS_CHECK。別保存は COPY */
  function submit(p, ctx) {
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      Auth.assert(Access.canEdit(ctx, rec), 'この記録を提出する権限がありません。');
      if (STATUS_WAITING.indexOf(rec.status) >= 0) {
        // 同じ人が送り直した（通信のやり直しなど）
        if (lower(rec.createdBy) === ctx.email || lower(rec.updatedBy) === ctx.email) return { already: true };
        throw invalid(rec);
      }
      if (rec.status === 'approved') throw invalid(rec);
      if (rec.conflictOf) {
        var orig = Db.get('records', rec.conflictOf);
        if (orig && !orig.deleted) throw new AppError(ERROR_TEXT.COPY, 'COPY', { originalId: rec.conflictOf });
      }
      var body = tx.body();
      var rd = Approval.readiness(rec, body, tplOf(rec, ctx));
      if (!rd.ok) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.items });
      var status = Number(rec.approvedVersion) > 0 ? 'recheck' : 'submitted';
      var cycle = (Number(rec.cycle) || 0) + 1;
      var now = U.now();
      History.addStatus(ctx, rec, status === 'recheck' ? '提出（再確認待ち）' : '提出', rec.status, status, { version: Number(rec.version) || 1, cycle: cycle });
      tx.saveBody({ cycleEditors: [] });
      var c = Approval.counts(rd);
      tx.saveRecord({ status: status, cycle: cycle, submittedAt: now, updatedAt: now, updatedBy: ctx.email, openChecks: c.openChecks, pendingCount: c.pendingCount });
      Logs.op(ctx, '記録の提出', rec.id, rec.title, rec.facilityId);
      var plan = Approval.progress(rec, Approval.plan(rec));
      return { rec: clone(rec), plan: plan };
    });
    if (res.already) return { already: true };
    if (res.plan.noApprover) {
      Logs.op(ctx, '確認する人がいない書類の提出', res.rec.id, (DOC_TYPES[res.rec.docType] || {}).label + '（' + res.rec.facilityId + '）', res.rec.facilityId);
      Notify.noApprover(res.rec, ctx);
      return { noApprover: true };
    }
    Notify.submitted(res.rec, ctx, res.plan);
    return {};
  }

  /** 提出の取り消し：確認待ち・再確認待ちから下書きへ。作った人か、この書類を確認しない編集者 */
  function withdraw(p, ctx) {
    mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (STATUS_WAITING.indexOf(rec.status) < 0) throw invalid(rec);
      var mine = lower(rec.createdBy) === ctx.email;
      Auth.assert(mine || (Access.canEdit(ctx, rec) && !Approval.inPlan(Approval.plan(rec), ctx.email)), APPROVAL_TEXT.WITHDRAW);
      var now = U.now();
      History.addStatus(ctx, rec, '提出の取り消し', rec.status, 'draft', { version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0 });
      tx.saveRecord({ status: 'draft', updatedAt: now, updatedBy: ctx.email });
      Logs.op(ctx, '記録の提出の取り消し', rec.id, rec.title, rec.facilityId);
    });
    return {};
  }

  /**
   * 確認：開いた版（p.version）にだけ。自分の書類・共有アカウントは確認できない。
   * 確かめ（要確認など）をもう一度通し、確認中の項目があれば ackPending（確かめました）が要る
   */
  function approve(p, ctx) {
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      var mine = function (a) { return lower(a.email) === ctx.email; };
      if (STATUS_WAITING.indexOf(rec.status) < 0) {
        // 同じ人が同じ版をもう一度確認した（通信のやり直しなど）。確認済みの段は下げない
        if (rec.status === 'approved' && Number(p.version) === (Number(rec.version) || 1) && Approval.current(rec).some(mine)) return { already: true };
        throw invalid(rec);
      }
      // だれが：自分の書類・共有アカウント・確認の段の候補でない人は、版より先に断る
      if (lower(rec.createdBy) === ctx.email) throw new AppError(ERROR_TEXT.SELF_APPROVE, 'SELF_APPROVE', { candidates: Approval.candidates(rec) });
      if (ctx.shared) throw new AppError(APPROVAL_TEXT.SHARED, 'FORBIDDEN');
      var plan = Approval.progress(rec, Approval.plan(rec));
      if (!Approval.inPlan(plan, ctx.email)) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec, plan).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      // どの版を：開いた版だけ
      checkVersion(p, rec);
      var pick = Approval.pick(plan, ctx.email);
      if (pick.already) return { already: true };
      if (!pick.slot) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec, plan).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      var body = tx.body();
      var edited = jsonList(body && body.cycleEditors).indexOf(ctx.email) >= 0;
      if (edited && U.str(Settings.get('approverEdit')).trim() === 'strict') throw new AppError(ERROR_TEXT.EDITED_BY_APPROVER, 'EDITED_BY_APPROVER');
      var rd = Approval.readiness(rec, body, tplOf(rec, ctx));
      if (!rd.ok) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.items });
      if (rd.pending.length && !p.ackPending) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.pending });
      var now = U.now();
      var person = pick.person;
      var entry = Object.assign({ type: 'approve' }, who(ctx), {
        email: ctx.email, at: now, comment: U.str(p.comment), version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0,
        stage: Approval.stageOf(rec), step: Approval.stepOf(pick.slot, person), proxy: person.proxy || '',
        delegateOf: person.delegateOf || '', delegateRole: person.delegateRole || '', edited: edited,
        pendingAtApproval: rd.pending.map(function (x) { return x.label; })
      });
      var approvals = (rec.approvals || []).concat([entry]);
      var probe = Object.assign({}, rec, { approvals: approvals });
      var done = Approval.progress(probe, Approval.plan(probe));
      var patch = { approvals: approvals, updatedAt: now, updatedBy: ctx.email };
      if (done.complete) {
        patch.status = 'approved';
        patch.approvedVersion = entry.version;
        patch.approvedAt = now;
        patch.approvedBy = done.entries.map(Approval.stampLabel).join('・');
        patch.reopened = '';
      }
      // 確認する人が直して確認した → 作った人が次に開いたときに知らせる
      if (edited) patch.editedUnseen = true;
      History.addStatus(ctx, rec, done.complete ? '確認（完了）' : '確認', rec.status, patch.status || rec.status,
        { version: entry.version, cycle: entry.cycle, approval: forHistory(entry) });
      tx.saveRecord(patch);
      Logs.op(ctx, '記録の確認', rec.id, rec.title + (p.comment ? '／' + p.comment : ''), rec.facilityId);
      return { rec: clone(rec), complete: done.complete, plan: done, edited: edited };
    });
    if (res.already) return { already: true };
    var out = {};
    if (res.edited) Notify.edited(res.rec, ctx);
    if (!res.complete) Notify.stepDone(res.rec, ctx, res.plan);
    // 確認済みになったら PDF で保管（設定）。うまくいかなくても確認は止めず、結果を画面と管理者に知らせる
    if (res.complete && Settings.bool('autoPdf')) out.autoPdf = Exporter.autoArchive(res.rec.id, ctx);
    return out;
  }

  /** 差し戻し：開いた版にだけ。理由が要る。この書類の確認の段の候補だけ */
  function giveBack(p, ctx) {
    var comment = U.str(p.comment).trim();
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (STATUS_WAITING.indexOf(rec.status) < 0) {
        var last = (rec.approvals || []).slice(-1)[0];
        if (rec.status === 'returned' && last && last.type === 'return' && lower(last.email) === ctx.email && (Number(last.cycle) || 0) === (Number(rec.cycle) || 0)) return { already: true };
        throw invalid(rec);
      }
      if (lower(rec.createdBy) === ctx.email) throw new AppError(ERROR_TEXT.SELF_APPROVE, 'SELF_APPROVE', { candidates: Approval.candidates(rec) });
      if (ctx.shared) throw new AppError(APPROVAL_TEXT.SHARED, 'FORBIDDEN');
      var plan = Approval.plan(rec);
      if (!Approval.inPlan(plan, ctx.email)) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      checkVersion(p, rec);
      if (!comment) throw new AppError(APPROVAL_TEXT.RETURN_REASON, 'REASON_REQUIRED');
      var now = U.now();
      var entry = Object.assign({ type: 'return' }, who(ctx), {
        email: ctx.email, at: now, comment: comment, version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0, stage: Approval.stageOf(rec), step: ''
      });
      History.addStatus(ctx, rec, '差し戻し', rec.status, 'returned', { version: entry.version, cycle: entry.cycle, approval: forHistory(entry) });
      tx.saveRecord({ status: 'returned', approvals: (rec.approvals || []).concat([entry]), updatedAt: now, updatedBy: ctx.email });
      Logs.op(ctx, '記録の差し戻し', rec.id, rec.title + '／' + comment, rec.facilityId);
      return { rec: clone(rec) };
    });
    if (res.already) return { already: true };
    Notify.returned(res.rec, ctx, comment);
    return {};
  }

  /* ---------- 確認済みを直す（records.reopen） ---------- */

  /**
   * この人が確認済みの書類を開き直せるか → 選べる直し方 ['creator'] / ['self', 'return'] / []
   *  creator：作った人・クラスの先生が直す（下書きに戻る）。reopenBy=creator のとき（approver でも、作った人が園長・本部・管理者なら）
   *  self：確認する人が自分で直す（再確認待ち）。return：作った人に直してもらう（差し戻し）
   */
  function reopenModes(ctx, rec) {
    if (!rec || rec.deleted || rec.status !== 'approved' || !Access.canView(ctx, rec)) return [];
    var mine = lower(rec.createdBy) === ctx.email;
    var approverLike = !ctx.shared && !mine && (Approval.inPlan(Approval.plan(rec), ctx.email) ||
      (ctx.role === 'director' && ctx.facilityId === rec.facilityId) || ctx.role === 'hq' || ctx.role === 'admin');
    if (approverLike) return ['self', 'return'];
    if (reopenByOf(rec) === 'creator' && Access.canEdit(ctx, rec)) return ['creator'];
    if (mine && ['director', 'hq', 'admin'].indexOf(ctx.role) >= 0) return ['creator'];
    return [];
  }

  /**
   * 確認済みの書類を、理由（4文字以上）を書いて開き直す。確認した版（approvedVersion）は残す。
   * 保管していたPDF・ドキュメントは「前に保管したファイル」（記録の内容の files）へ移す
   */
  function reopen(p, ctx) {
    var reason = U.str(p.reason).trim();
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (rec.status !== 'approved') throw invalid(rec);
      var modes = reopenModes(ctx, rec);
      if (!modes.length) throw new AppError(reopenByOf(rec) === 'approver' ? APPROVAL_TEXT.REOPEN_BY_APPROVER : 'この書類を直す権限がありません。', 'FORBIDDEN');
      var mode = U.str(p.mode).trim() || modes[0];
      if (modes.indexOf(mode) < 0) throw new AppError(APPROVAL_TEXT.REOPEN_MODE, 'FORBIDDEN', { modes: modes });
      if (reason.length < 4) throw new AppError(ERROR_TEXT.REASON_REQUIRED, 'REASON_REQUIRED');
      var now = U.now();
      var to = mode === 'self' ? 'recheck' : mode === 'return' ? 'returned' : 'draft';
      var fromVersion = Number(rec.version) || 1;
      var cycle = Number(rec.cycle) || 0;
      var base = Object.assign({}, who(ctx), { email: ctx.email, at: now, version: fromVersion, cycle: cycle, stage: Approval.stageOf(rec) });
      var entry = Object.assign({ type: 'reopen' }, base, { reason: reason, mode: mode, fromVersion: fromVersion });
      var approvals = (rec.approvals || []).concat([entry]);
      if (mode === 'return') approvals.push(Object.assign({ type: 'return' }, base, { comment: reason, step: '' }));
      var patch = { status: to, approvals: approvals, reopened: to, updatedAt: now, updatedBy: ctx.email };
      // 自分で直す：再確認待ち（新しい提出の回として、確認をやり直す）
      if (mode === 'self') { patch.cycle = cycle + 1; patch.submittedAt = now; }
      var body = tx.body();
      var files = jsonList(body && body.files);
      var moved = false;
      [['pdf', rec.pdfUrl], ['doc', rec.docUrl]].forEach(function (x) {
        if (!x[1]) return;
        files.push({ kind: x[0], fileId: fileIdOf(x[1]), url: x[1], version: Number(rec.approvedVersion) || fromVersion, final: x[0] === 'pdf', at: now, by: ctx.name });
        patch[x[0] === 'pdf' ? 'pdfUrl' : 'docUrl'] = '';
        moved = true;
      });
      History.addStatus(ctx, rec, '確認済みを開き直す', 'approved', to, { version: fromVersion, cycle: patch.cycle || cycle, approval: forHistory(entry) });
      var bodyPatch = {};
      if (moved) bodyPatch.files = files;
      if (mode === 'self') bodyPatch.cycleEditors = [];
      if (Object.keys(bodyPatch).length) tx.saveBody(bodyPatch);
      tx.saveRecord(patch);
      Logs.op(ctx, '確認済みの書類を開き直す', rec.id, rec.title + '（' + { creator: '作った人が直す', self: '自分で直す', 'return': '差し戻す' }[mode] + '：' + reason + '）', rec.facilityId);
      return { rec: clone(rec), mode: mode };
    });
    if (res.mode === 'return') Notify.returned(res.rec, ctx, reason);
    return { record: RecordRead.get({ id: p.id }, ctx) };
  }

  /* ---------- 削除・元に戻す ---------- */

  /**
   * 削除の決まり → { can, reason（理由が要るか） }
   *  確認済み（一度でも確認された）：園長・本部・管理者だけ、理由が要る
   *  確認待ち・再確認待ち：作った人は先に「提出を取り消す」。主任・園長（本部・管理者）は理由を書いて片づけられる
   *  下書き・差し戻し：作った人か、主任・園長など（別保存を作った人でない人が消すときは理由が要る）
   */
  function deleteRuleOf(ctx, r) {
    var mine = lower(r.createdBy) === ctx.email;
    if (r.status === 'approved' || Number(r.approvedVersion) > 0) return { can: ['director', 'hq', 'admin'].indexOf(ctx.role) >= 0, reason: true, kind: 'approved' };
    if (STATUS_WAITING.indexOf(r.status) >= 0) return { can: !mine && ['leader', 'director', 'hq', 'admin'].indexOf(ctx.role) >= 0, reason: true, kind: mine ? 'own-waiting' : 'waiting' };
    return { can: mine || !!ctx.can.editOthers, reason: !mine && !!r.conflictOf, kind: 'draft' };
  }

  function remove(p, ctx) {
    var reason = U.str(p.reason).trim();
    mutate(p.id, ctx, function (r, tx) {
      live(ctx, r);
      var rule = deleteRuleOf(ctx, r);
      if (rule.kind === 'own-waiting') throw new AppError(APPROVAL_TEXT.DELETE_SUBMITTED, 'INVALID_STATE', { status: r.status });
      Auth.assert(rule.can, rule.kind === 'approved' ? APPROVAL_TEXT.DELETE_APPROVED : rule.kind === 'waiting' ? APPROVAL_TEXT.DELETE_WAITING : '削除できるのは作成した人か、主任・園長です。');
      if (rule.reason && reason.length < 4) throw new AppError(ERROR_TEXT.REASON_REQUIRED, 'REASON_REQUIRED');
      var now = U.now();
      History.add(ctx, 'records', r.id, r.facilityId, '削除', { deleted: false }, { deleted: true, deleteReason: reason }, reason ? ['deleted', 'deleteReason'] : ['deleted']);
      tx.saveRecord({ deleted: true, deleteReason: reason, updatedAt: now, updatedBy: ctx.email });
      Logs.op(ctx, '記録を削除', r.id, r.title + (reason ? '（理由：' + reason + '）' : ''), r.facilityId);
    });
    return true;
  }

  /** 削除した記録を戻す（状態と版はそのまま。確認済みなら確認済みのまま） */
  function undelete(p, ctx) {
    mutate(p.id, ctx, function (r, tx) {
      Access.assertView(ctx, r);
      Auth.assert(lower(r.createdBy) === ctx.email || ctx.can.editOthers);
      if (!r.deleted) return;
      History.add(ctx, 'records', r.id, r.facilityId, '復元', { deleted: true }, { deleted: false }, ['deleted']);
      tx.saveRecord({ deleted: false, updatedAt: U.now(), updatedBy: ctx.email });
      Logs.op(ctx, '削除した記録を復元', r.id, r.title, r.facilityId);
    });
    return RecordRead.get({ id: p.id }, ctx);
  }

  /** 選んだ項目だけ元に戻す（確認済みは REOPEN_REQUIRED。確認待ちは状態のまま版が上がる） */
  function restoreFields(entry, keys, ctx) {
    RecordSave.warm();
    mutate(entry.entityId, ctx, function (r, tx) {
      Access.assertView(ctx, r);
      Auth.assert(Access.canEdit(ctx, r), 'この記録を元に戻す権限がありません。');
      if (r.status === 'approved') throw reopenRequired(r);
      var oldContent = tx.content();
      var content = clone(oldContent);
      var before = RecordSave.flatten(r, oldContent);
      var patch = {};
      keys.forEach(function (k) {
        if (!(k in (entry.before || {})) && !(k in (entry.after || {}))) return;
        var v = (entry.before || {})[k];
        if (v === undefined) v = '';
        if (k.indexOf('c.') === 0) {
          var parsed = U.str(v);
          if (/^[\[{]/.test(parsed)) parsed = U.parseJson(parsed, parsed);
          content[k.slice(2)] = parsed;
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
      var tpl = tplOf(r, ctx);
      patch.summary = RecordSave.summaryOf(tpl.fields, content);
      patch.facets = RecordSave.facetsOf(tpl.fields, content);
      var after = RecordSave.flatten(Object.assign({}, r, patch), content);
      var changed = History.diff(before, after);
      if (!changed.length) return;
      writeBody(r, tx, ctx, { action: '復元', before: before, after: after, changed: changed, meta: patch, content: content, tpl: tpl });
      Logs.op(ctx, '記録の項目を元に戻す', r.id, r.title + '：' + changed.map(function (k) { return RecordSave.labelOf(k, tpl); }).join('、'), r.facilityId);
    });
    return RecordRead.get({ id: entry.entityId }, ctx);
  }

  /* ---------- 確認待ちの一覧・件数 ---------- */

  /** 「受診が必要なけが」のヒヤリハット（確認待ちの一覧のいちばん上に） */
  function serious(r) {
    return r.docType === 'incident' && U.str((r.facets || {}).level) === Approval.SERIOUS_LEVEL;
  }

  function daysSince(at) {
    var a = U.dateUtc(U.str(at).slice(0, 10)), b = U.dateUtc(U.today());
    return a && b ? Math.max(0, Math.round((b - a) / 86400000)) : 0;
  }

  /**
   * 確認待ち（records.review）：自分がいま確認できる、確認待ち・再確認待ちの書類（自分の書類は出ない）。
   * 並び：受診が必要なけが → 再確認待ち → 提出の古い順。記録の内容は読まない（一覧の行の値だけ）
   */
  function review(p, ctx) {
    var rows = Approval.reviewable(ctx, Access.filter(ctx, Db.all('records')));
    rows.sort(function (a, b) {
      var s = (serious(a) ? 0 : 1) - (serious(b) ? 0 : 1);
      if (s) return s;
      var rc = (a.status === 'recheck' ? 0 : 1) - (b.status === 'recheck' ? 0 : 1);
      if (rc) return rc;
      var ta = U.str(a.submittedAt || a.updatedAt), tb = U.str(b.submittedAt || b.updatedAt);
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    return {
      items: rows.map(function (r) {
        var o = RecordRead.slim(r);
        o.recheck = r.status === 'recheck';
        o.serious = serious(r);
        o.waitDays = daysSince(r.submittedAt || r.updatedAt);
        o.stepLabel = Approval.stepLabel(r);
        o.preview = U.truncate(U.str(r.summary), 90);
        o.openChecks = Number(r.openChecks) || 0;
        o.pendingCount = Number(r.pendingCount) || 0;
        return o;
      })
    };
  }

  /** ホームの件数のうち、確認のもの（確認待ちの数は一覧と同じ決まり・直された自分の書類の数） */
  function countsApproval(ctx, rows) {
    var res = { review: Approval.reviewable(ctx, rows).length, edited: 0 };
    rows.forEach(function (r) {
      if (!r.deleted && U.bool(r.editedUnseen) && lower(r.createdBy) === ctx.email) res.edited++;
    });
    return res;
  }

  /* ---------- 確かめること・第一報 ---------- */

  /**
   * 確かめること（records.check）：版は上げない
   *  action 'done'：AIからの確認を「確かめた」（確かめた人の名前と時刻を残す）
   *  action 'pending'：「いまは分からない」。要確認の印（checkId 'm:…'）を「（確認中：理由）」に書きかえる
   */
  function check(p, ctx) {
    var action = p.action === 'pending' ? 'pending' : p.action === 'done' ? 'done' : '';
    if (!action) throw new AppError('操作が正しくありません。');
    var reason = U.str(p.reason).trim().replace(/[（）()【】]/g, '');
    var checkId = U.str(p.checkId);
    mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      Auth.assert(Access.canEdit(ctx, rec), 'この記録を書き換える権限がありません。');
      if (rec.status === 'approved') throw reopenRequired(rec);
      if (action === 'pending' && !reason) throw new AppError(APPROVAL_TEXT.PENDING_REASON, 'REASON_REQUIRED');
      var tpl = tplOf(rec, ctx);
      var body = tx.body();
      var checks = Approval.checksOf(body).map(function (c) { return Object.assign({}, c); });
      var now = U.now();
      if (checkId.indexOf('m:') === 0) {
        if (action !== 'pending') throw new AppError(APPROVAL_TEXT.MARKER_FIX, 'INVALID_STATE');
        // m:<項目のキー>:<その文の何番目の印か>（表のマスは 項目.行.列）
        var rest = checkId.slice(2);
        var cut = rest.lastIndexOf(':');
        var key = rest.slice(0, cut), n = Number(rest.slice(cut + 1));
        var content = clone(tx.content());
        var t = Approval.textsOf(rec, content, tpl).filter(function (x) { return x.key === key; })[0];
        var marks = t ? Approval.scanMarkers(t.text).filter(function (m) { return m.kind === 'marker'; }) : [];
        var m = marks[n];
        if (!m || (p.text && U.str(p.text) !== m.text)) throw new AppError(APPROVAL_TEXT.CHECK_GONE, 'INVALID_STATE');
        var text = t.text.slice(0, m.start) + '（確認中：' + reason + '）' + t.text.slice(m.end);
        if (t.col) content[t.field][t.row][t.col] = text; else content[t.field] = text;
        var flatKey = 'c.' + t.field;
        var b0 = RecordSave.flatten(rec, tx.content()), a0 = RecordSave.flatten(rec, content);
        History.add(ctx, 'records', rec.id, rec.facilityId, '確認中として残す', b0, a0, [flatKey]);
        checks.push({ id: U.id('C'), text: m.note || t.label, field: t.key, label: t.label, source: 'pending', reason: reason, at: now, by: ctx.name, done: false });
        tx.saveBody({ content: content, contentHash: hashOf(content), checks: checks });
      } else {
        var c = checks.filter(function (x) { return x.id === checkId; })[0];
        if (!c || c.source === 'pending') throw new AppError(APPROVAL_TEXT.CHECK_GONE, 'NOT_FOUND');
        if (action === 'done') {
          c.done = true; c.pending = false; c.doneBy = ctx.email; c.doneName = ctx.name; c.doneAt = now;
          History.add(ctx, 'records', rec.id, rec.facilityId, '確かめた', {}, { '確かめたこと': c.text }, ['確かめたこと']);
        } else {
          c.pending = true; c.reason = reason;
          History.add(ctx, 'records', rec.id, rec.facilityId, '確認中として残す', {}, { '確かめたこと': c.text + '（確認中：' + reason + '）' }, ['確かめたこと']);
        }
        tx.saveBody({ checks: checks });
      }
      var cnt = Approval.counts(Approval.readiness(rec, tx.body(), tpl));
      tx.saveRecord({ openChecks: cnt.openChecks, pendingCount: cnt.pendingCount });
      Logs.op(ctx, action === 'done' ? '確かめた' : '確認中として残す', rec.id, rec.title, rec.facilityId);
    });
    var out = RecordRead.get({ id: p.id }, ctx);
    return { checks: out.checks, readiness: out.readiness, pending: out.pending, record: out };
  }

  /**
   * ヒヤリハットの第一報を園長・主任に知らせる（records.alert）。作った人か、直せる人。
   * 同じけがの程度の第一報は1回だけ（程度が変わったら、また送れる）→ { sent }
   */
  function alert(p, ctx) {
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (rec.docType !== 'incident') throw new AppError(APPROVAL_TEXT.ALERT_TYPE, 'INVALID_STATE');
      Auth.assert(lower(rec.createdBy) === ctx.email || Access.canEdit(ctx, rec), 'この記録の第一報を送る権限がありません。');
      var c = tx.content();
      if (!U.str(rec.escalatedAt)) tx.saveRecord({ escalatedAt: U.now() });
      Logs.op(ctx, 'ヒヤリハットの第一報', rec.id, rec.title + '（' + U.str(c.level) + '）', rec.facilityId);
      return { rec: clone(rec), level: U.str(c.level), occurredAt: U.str(c.occurredAt) };
    });
    var sent = Notify.firstReport(res.rec, ctx, res.level, res.occurredAt);
    return { sent: sent, already: sent === 0 };
  }

  /** 確認した版（その版の内容と確認印）を開く（records.version） */
  function version(p, ctx) {
    // WS-A（次の段）で入れる（確認した版のシート）
    return U.notReady();
  }

  /** 必須なのに空の項目のラベル（今までの形） */
  function missingRequired(fields, content) {
    return Approval.missingRequired({}, content || {}, { fields: fields || [] }).map(function (f) { return f.label; });
  }

  return {
    mutate: mutate, inMutate: inMutate, save: save, writeContent: writeContent, setStatus: setStatus, reopen: reopen,
    remove: remove, undelete: undelete, restoreFields: restoreFields, applyCopy: applyCopy, review: review,
    decorate: decorate, countsApproval: countsApproval, check: check, alert: alert, version: version,
    missingRequired: missingRequired, reopenModes: reopenModes, contentStamp: contentStamp, hashOf: hashOf
  };
})();

var GS_V_RecordLife = '6.0.0';
