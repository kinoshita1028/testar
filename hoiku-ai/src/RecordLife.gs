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
      // 記録の内容の「今回直した人」（cycleEditors）を書いたら、記録の行の facets.ed（短い指紋）も次の saveRecord で合わせる
      // （approverEdit=strict の確認待ちの一覧・件数は記録の内容を読まないため。Approval.editedByMe）
      var edNext = null;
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
          if (edNext || patch.facets) {
            var ed = edNext || ((rec.facets && rec.facets.ed) || []);
            var f = Object.assign({}, patch.facets || rec.facets || {});
            if (ed.length) f.ed = ed; else delete f.ed;
            // 共有の端末で書いた記録を直した人の名前（fx。印刷の「記入：山田 花子・直し：主任 美香」）は、集計用の値を作り直しても残す
            if (f.fx === undefined && rec.facets && Array.isArray(rec.facets.fx) && rec.facets.fx.length) f.fx = rec.facets.fx;
            // 前の保存の記入者の名前（wr。その人は確認できない：Approval.writersOf）も、集計用の値を作り直しても残す
            if (f.wr === undefined && rec.facets && Array.isArray(rec.facets.wr) && rec.facets.wr.length) f.wr = rec.facets.wr;
            patch = Object.assign({}, patch, { facets: f });
            edNext = null;
          }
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
          if (patch.cycleEditors !== undefined) {
            var creator = lower(rec.createdBy);
            edNext = Approval.edOf(jsonList(patch.cycleEditors).map(lower).filter(function (e) { return e && e !== creator; }));
          }
          return b;
        }
      };
      var sealed0 = U.str(rec.sealState) === 'changed' && !rec.deleted;
      mutating++;
      try {
        var out = fn(rec, tx);
        // 「今回直した人」を書いたのに、記録の行を書かなかった：facets.ed だけ合わせる
        if (edNext) {
          var cur = (rec.facets && rec.facets.ed) || [];
          if (cur.join() !== edNext.join()) tx.saveRecord({});
          edNext = null;
        }
        // 「アプリの外で内容が変わった」書類の数が変わった：管理者のお知らせの印（Setup.banner('integrity')）も合わせる
        if (sealed0 !== (U.str(rec.sealState) === 'changed' && !rec.deleted)) integrityBanner();
        return out;
      } finally {
        mutating--;
      }
    }, ['records', 'bodies']);
  }

  /**
   * 管理者のお知らせの印 integrity：{ at, count }（count は今の数。0 になったら消す）。
   * ホームのお知らせ（home.counts の integrity）と同じ数え方。WS-B の設定のお知らせ（Code.gs integrityFlag）はこの印を読む
   */
  function integrityBanner() {
    try {
      var n = Db.all('records').filter(function (r) { return !r.deleted && U.str(r.sealState) === 'changed'; }).length;
      Setup.banner('integrity', n ? { at: U.now(), count: n } : null);
    } catch (e) { console.error('お知らせの印を書けませんでした: ' + e); }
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

  /**
   * 集計用の値（facets）に、確認待ちの一覧の2行（pv：その書類の中心の項目。Approval.previewOf）を足したもの。
   * 確認待ちの一覧は記録の内容を読まない（spec 1.6）ので、内容を書くとき・提出のときに記録の行に持つ
   */
  function withPreview(facets, rec, tpl, content) {
    var f = Object.assign({}, facets && typeof facets === 'object' ? facets : {});
    var pv = Approval.previewOf(rec, tpl, content);
    if (pv) f.pv = pv; else delete f.pv;
    return f;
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

  function reopenRequired(rec, plan) {
    return new AppError(plan ? APPROVAL_TEXT.PLAN_LOCKED : ERROR_TEXT.REOPEN_REQUIRED, 'REOPEN_REQUIRED', {
      approvedByName: Approval.namesOf(rec) || U.str(rec.approvedBy), approvedAt: U.str(rec.approvedAt), reopenBy: reopenByOf(rec), stage: plan ? 'plan' : Approval.stageOf(rec)
    });
  }

  function twoStage(rec) { return !!(DOC_TYPES[rec.docType] || {}).stages; }

  /** 計画の確認が生きているか（計画が確認済み、または振り返りの段階で計画の封印がある） */
  function planLive(rec, body) {
    if (!twoStage(rec)) return false;
    var stage = Approval.stageOf(rec);
    if (rec.status === 'approved' && stage === 'plan') return true;
    return stage === 'review' && !!Approval.planSealOf(body);
  }

  /**
   * 内容を書いてよいか（spec 1.1 の表・1.1-11）→ 書いたあとの記録の patch（段階・状態。なければ {}）。だめなら REOPEN_REQUIRED
   *  確認済み：直せない（計画と振り返りの書類の「計画が確認済み」だけは、振り返りの項目・列を書ける → 振り返りの段階の下書きへ）
   *  計画の確認が生きているあいだ：ねらい・内容など計画の部分を変えるには「計画を直す」（開き直し）
   */
  function contentGate(rec, body, before, after, meta, tpl) {
    var two = twoStage(rec);
    var stage = Approval.stageOf(rec);
    if (rec.status === 'approved' && !(two && stage === 'plan')) throw reopenRequired(rec);
    var keep = {};
    if (planLive(rec, body)) {
      var moved = meta && meta.classId !== undefined && U.str(meta.classId) !== U.str(rec.classId);
      var parts = (Approval.planSealOf(body) || {}).parts;
      if (moved || Approval.planChanged(before, after, tpl, parts)) throw reopenRequired(rec, true);
      // 計画の部分は計画を確認したときの形のまま（書式の行・列が変わっても、計画の封印が合ったまま。見直し1）。
      // after をここで書きかえる（呼ぶ側は、このあとの after を書く）
      var missing = [];
      if (!Approval.keepPlan(before, after, parts && parts.fields ? parts : Approval.reviewParts(tpl), missing)) {
        // 計画になかった行（計画を確認したあとに書式に足した「土」など）に振り返りを書いた：その行のこととして言う
        // （「振り返りはそのまま書けます」の PLAN_LOCKED では、書いたのに断られた理由が分からない。見直し2・G1）
        if (missing.length) throw new AppError(APPROVAL_TEXT.PLAN_ROW.replace('{rows}', missing.join('」「')), 'PLAN_ROW', { rows: missing, stage: 'plan' });
        throw reopenRequired(rec, true);
      }
      // 計画の封印には書式のIDが入るので、計画の確認が生きているあいだは変えない（書式が消された・変わったときも）
      keep.templateId = U.str(rec.templateId);
    }
    if (two && rec.status === 'approved' && stage === 'plan') return Object.assign(keep, { status: 'draft', stage: 'review' });
    return keep;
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
   * → { version, backToDraft, submitBlocked, staleApprovals, waitAfter }
   *  waitAfter：確認待ちのまま書いた（書く前の段の候補と、書いたあとの記録）。ロックを外してから tellWaiting に渡す
   */
  function writeBody(rec, tx, ctx, o) {
    var cur = Number(rec.version) || 1, next = cur + 1, now = U.now();
    // 確認待ちの記録：書く前の段の候補（直した人は確認できない設定で、直した人が段から外れたら、だれに知らせるかを決める。見直し2・G1）
    var wait0 = STATUS_WAITING.indexOf(rec.status) >= 0 ? Approval.waitPools(rec) : null;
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
    meta.facets = withPreview(meta.facets !== undefined ? meta.facets : rec.facets, probe, o.tpl, o.content);
    var fixers = fixersAfter(rec, meta, ctx, o.changed);
    if (fixers) meta.facets.fx = fixers;
    var writers = writersAfter(rec, meta, o.writers);
    if (writers) meta.facets.wr = writers;
    var out = { version: next, staleApprovals: Approval.current(rec).length };
    var waiting = STATUS_WAITING.indexOf(rec.status) >= 0;
    if (waiting && !rd.ok) {
      meta.status = 'draft';
      out.backToDraft = true;
      out.submitBlocked = rd.items;
    }
    // 共有の端末（クラスのiPad）で書いたときは、変更の記録の名前に記入者も入れる（「うさぎ組 iPad（山田 花子）」。だれが直したかを園長が見られるように）
    History.add(RecordSave.historyCtx(ctx, meta.writerName), 'records', rec.id, rec.facilityId, o.action, o.before, o.after, o.changed);
    if (out.backToDraft) History.addStatus(ctx, rec, '下書きに戻す（確かめが必要）', rec.status, 'draft', { version: next, cycle: Number(rec.cycle) || 0 });
    if (meta.stage === 'review' && Approval.stageOf(rec) !== 'review') {
      // 計画が確認済みの週案などに、振り返り（評価・反省、実際・変更）を書きはじめた：計画の確認印はそのまま
      History.addStatus(ctx, rec, '振り返りを書きはじめる', rec.status, meta.status || rec.status, { version: next, cycle: Number(rec.cycle) || 0, stage: 'review' });
      out.stageMoved = true;
    }
    var bodyPatch = { content: o.content, bodyVersion: next, contentHash: hashOf(o.content), cycleEditors: editors, pendingMeta: pendingOf(meta, next) };
    if (o.saveId) bodyPatch.bodySaveId = U.str(o.saveId);
    if (o.checks) bodyPatch.checks = o.checks;
    tx.saveBody(bodyPatch);
    tx.saveRecord(meta);
    if (wait0 && STATUS_WAITING.indexOf(rec.status) >= 0) out.waitAfter = { rec: clone(rec), before: { noApprover: wait0.noApprover, all: wait0.all } };
    return out;
  }

  /**
   * 確認待ちの記録の内容を書いたあと（ロックを外してから。writeBody の waitAfter）：
   *  確認できる人がいなくなった（直した人は確認できない設定で、ただ1人の確認する人が直した など）→ 管理者に（Notify.noApprover）
   *  段の候補に新しく入った人がいる（直した人・記入者が段から外れ、段がほかの人に回った）→ その人に（Notify.reassigned）
   * 前は提出のときだけ知らせていたので、提出のあとに直すと、だれにも知らされないまま確認待ちで止まった（見直し2・G1）。
   * → { noApprover, told（管理者にメールで知らせた・もう知らせてあった。分からないときは null） } / null（確認待ちでない）
   */
  function tellWaiting(w, ctx) {
    if (!w || !w.rec) return null;
    try {
      var rec = w.rec;
      var now = Approval.waitPools(rec);
      if (now.noApprover) {
        // 書く前から確認できる人がいなかった：提出のときに知らせてある（同じことを何度も送らない）
        if (w.before.noApprover) return { noApprover: true, told: null };
        var why = Approval.noApproverWhy(rec);
        Logs.op(ctx, '確認する人がいなくなった書類', rec.id, (DOC_TYPES[rec.docType] || {}).label + '（' + rec.facilityId + (why === 'edited' ? '・確認する人が直したため' : '') + '）', rec.facilityId);
        var d = Notify.noApprover(rec, ctx, why);
        return { noApprover: true, told: (d.sent + d.deduped) > 0 };
      }
      var fresh = now.open.filter(function (e) { return e !== ctx.email && w.before.all.indexOf(e) < 0; });
      if (fresh.length) Notify.reassigned(rec, ctx, fresh);
      return { noApprover: false, told: false };
    } catch (e) {
      console.error('確認待ちの書類のお知らせ: ' + (e && e.stack || e));
      return null;
    }
  }

  /** tellWaiting の結果を画面に渡す返事に入れる（noApproverTold：管理者に知らせたか。分からないときは入れない） */
  function waitOut(out, t) {
    if (!t || !t.noApprover) return out;
    out.noApprover = true;
    if (t.told !== null && t.told !== undefined) out.noApproverTold = !!t.told;
    return out;
  }

  /**
   * 記録の内容と一緒に書いておく、この保存の記録の行の値（件名・クラス・書類の枠・保存した人・記入者など）。
   * 記録の内容だけ書けて、記録の行が書けずに止まったとき、repairTorn がこれで記録の行を前に進める
   * （前は日付だけ進めて、件名・書類の枠・保存した人が前のままだった。同じ保存をもう一度送ると、自分の保存の別保存になっていた。見直し1・G4）
   */
  var PENDING_KEYS = ['title', 'classId', 'templateId', 'slotKey', 'lastSaveBy', 'contentBy', 'updatedBy', 'writerName', 'stage'];
  function pendingOf(meta, v) {
    var out = { v: v };
    PENDING_KEYS.forEach(function (k) { if (meta[k] !== undefined) out[k] = meta[k]; });
    if (meta.facets && meta.facets.fx) out.fx = meta.facets.fx;
    if (meta.facets && meta.facets.wr) out.wr = meta.facets.wr;
    return out;
  }

  /**
   * 共有の端末（クラスのiPad）で書いた記録（記入者 writerName あり）の内容を、共有でないアカウント（主任・担任など）が直した：
   * その人の名前を「直し」に足す（記録の行の facets.fx。名前だけ・新しい3人まで）。記入者はそのまま残すので、印刷・書き出しは
   * 「記入：山田 花子・直し：主任 美香」になる（主任が書いた文を、記入者が書いたように見せない）。だれがどこを直したかは変更の記録
   * → 新しい一覧 / null（変えない）
   */
  /**
   * 共有の端末で、前の保存とちがう記入者を選んで保存した：前の記入者の名前も、記録の行の facets.wr に残す（くらべる形・新しい12人まで）。
   * 記入者は保存ごとに上書きされるので、前に書いた人（例：主任）が、あとで別の人を記入者にして直された記録を確認しないように（見直し1）。
   * extra：別保存を反映するときの、別保存の記入者 → 新しい一覧 / null（変えない）
   */
  function writersAfter(rec, meta, extra) {
    var list = Approval.writersOf(rec);
    var before = list.join('|');
    [meta.writerName].concat(extra || []).forEach(function (n) { n = Approval.squash_(n); if (n && list.indexOf(n) < 0) list.push(n); });
    var cur = Approval.squash_(meta.writerName !== undefined ? meta.writerName : rec.writerName);
    var keep = list.filter(function (n) { return n !== cur; }).slice(-12);
    var had = (rec.facets && Array.isArray(rec.facets.wr)) ? rec.facets.wr.join('|') : '';
    if (list.join('|') === before && keep.join('|') === had) return null;
    return keep;
  }

  function fixersAfter(rec, meta, ctx, changed) {
    var writer = U.str(meta.writerName !== undefined ? meta.writerName : rec.writerName).trim();
    if (!writer || !ctx || ctx.shared || !ctx.name) return null;
    if (!(changed || []).some(function (k) { return /^c\./.test(k); })) return null;
    var list = ((rec.facets && Array.isArray(rec.facets.fx)) ? rec.facets.fx : []).filter(function (n) { return n && n !== ctx.name; });
    return list.concat([U.str(ctx.name)]).slice(-3);
  }

  /* ---------- 封印を確かめる・保存の途中で止まった記録を直す（spec 1.1-8） ---------- */

  /** 自動で直したときの「だれが」（変更の記録に出る名前） */
  function systemCtx(ctx) {
    return { email: '', name: 'アプリ（自動で直しました）', role: 'admin', roleLabel: '', title: '', facilityId: ctx ? ctx.facilityId : '', facilities: [], classIds: [], can: {} };
  }

  /**
   * 保存の途中で止まった記録（記録の内容だけ新しい版）を、ロックの中で前に進める。
   *  下書き：版と内容の更新日時を内容に合わせる
   *  確認待ち・再確認待ち：内容を直したときと同じ（状態のまま。確かめが通らなければ下書き）
   *  確認済み：再確認待ち（新しい提出の回）。変更の記録の理由は「保存の途中で止まったため」
   * → { rec, body }（直したあと）/ null（ほかの人がもう直していた）
   */
  function repairTorn(ctx, id) {
    return mutate(id, ctx, function (rec, tx) {
      var body = tx.body();
      var v = Number(rec.version) || 1, bv = Number(body && body.bodyVersion) || 0;
      if (bv !== v + 1) return { rec: clone(rec), body: clone(body) };
      var sys = systemCtx(ctx);
      var now = U.now();
      var tpl = tplOf(rec, ctx);
      var content = (body && body.content) || {};
      var patch = { version: bv, contentAt: now, updatedAt: now, date: RecordSave.dateOf(rec.docType, content, rec.date),
        summary: RecordSave.summaryOf(tpl.fields, content), facets: withPreview(RecordSave.facetsOf(tpl.fields, content), rec, tpl, content) };
      if (body.bodySaveId) patch.lastSaveId = U.str(body.bodySaveId);
      // 止まった保存の記録の行の値（件名・クラス・書類の枠・保存した人など。pendingOf）で前に進める（見直し1・G4）
      var pend = body.pendingMeta && typeof body.pendingMeta === 'object' && Number(body.pendingMeta.v) === bv ? body.pendingMeta : null;
      if (pend) {
        PENDING_KEYS.forEach(function (k) { if (pend[k] !== undefined) patch[k] = pend[k]; });
        if (pend.fx) patch.facets.fx = pend.fx;
        if (pend.wr) patch.facets.wr = pend.wr;
      }
      var why = '保存の途中で止まったため';
      var probe = Object.assign({}, rec, patch);
      var rd = Approval.readiness(probe, body, tpl);
      if (rec.status === 'approved') {
        patch.status = 'recheck';
        patch.cycle = (Number(rec.cycle) || 0) + 1;
        patch.submittedAt = now;
        patch.reopened = 'recheck';
        History.addStatus(sys, rec, '再確認待ちにする（' + why + '）', 'approved', 'recheck', { version: bv, cycle: patch.cycle, reason: why });
        tx.saveBody({ cycleEditors: [] });
      } else if (STATUS_WAITING.indexOf(rec.status) >= 0 && !rd.ok) {
        patch.status = 'draft';
        History.addStatus(sys, rec, '下書きに戻す（' + why + '）', rec.status, 'draft', { version: bv, cycle: Number(rec.cycle) || 0, reason: why });
      }
      var c = Approval.counts(rd);
      patch.openChecks = c.openChecks;
      patch.pendingCount = c.pendingCount;
      tx.saveRecord(patch);
      Logs.op(ctx, '保存の途中で止まった記録を直した', rec.id, U.str(rec.title) + '（版' + v + ' → 版' + bv + '）', rec.facilityId);
      return { rec: clone(rec), body: clone(tx.body()), recheck: patch.status === 'recheck' };
    });
  }

  /** 封印が合わない（アプリの外で変わった）：sealState を changed に（1回だけ書く）。操作記録は1日1回（CacheService） */
  function markChanged(ctx, id, why) {
    return mutate(id, ctx, function (rec, tx) {
      var res = Approval.verify(rec, tx.body());
      if (res.state !== 'changed') return false;
      if (U.str(rec.sealState) !== 'changed') tx.saveRecord({ sealState: 'changed' });
      var key = 'hoiku-seal:' + rec.id + ':' + U.today();
      var cache = null;
      try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
      var seen = false;
      try { seen = !!(cache && cache.get(key)); } catch (e2) { seen = false; }
      if (!seen) {
        Logs.op(ctx, '確認後にアプリの外で内容が変わっていた', rec.id, U.str(rec.title) + '（' + ({ content: '内容', seal: '封印・確認した人', approvedVersion: '確認した版', version: '内容の版', planSeal: '計画の確認', schemaV: 'データの版' }[res.why] || res.why) + '）', rec.facilityId);
        try { if (cache) cache.put(key, '1', 21600); } catch (e3) { /* 重なってもよい */ }
      }
      return true;
    });
  }

  /** 前は合わなかった封印が、また合うようになった（シートを元に戻した）：sealState を ok に */
  function markRestored(ctx, id) {
    return mutate(id, ctx, function (rec, tx) {
      if (U.str(rec.sealState) !== 'changed' || Approval.verify(rec, tx.body()).state !== 'ok') return false;
      tx.saveRecord({ sealState: 'ok' });
      Logs.op(ctx, '確認後に変わっていた内容が、もとに戻っていた', rec.id, U.str(rec.title), rec.facilityId);
      return true;
    });
  }

  /**
   * 開く・印刷・書き出しのたびに、封印と内容の版を確かめる → { state: 'ok' | 'changed-outside' | 'repaired', rec, body }
   * 書くのは、直すとき・印を変えるときだけ（更新中は書かない）
   */
  function integrity(ctx, r, body) {
    var res = Approval.verify(r, body);
    var quiet = Approval.quiet_();
    if (res.state === 'torn') {
      if (quiet) return { state: 'ok', rec: r, body: body };
      var fixed = repairTorn(ctx, r.id);
      // 確認済みが再確認待ちになった：確認の段の候補へ「再確認をお願いします」（ロックの外で。だれの操作でもないのでアプリの名前で）
      if (fixed.recheck) Notify.submitted(fixed.rec, systemCtx(ctx), null, '保存の途中で止まったため');
      return { state: 'repaired', rec: Object.assign(r, fixed.rec), body: fixed.body };
    }
    if (res.state === 'changed') {
      if (!quiet && U.str(r.sealState) !== 'changed') {
        try { markChanged(ctx, r.id, res.why); } catch (e) { console.error('封印の印を書けませんでした: ' + e); }
      }
      r.sealState = 'changed';
      return { state: 'changed-outside', rec: r, body: body };
    }
    if (res.state === 'ok' && U.str(r.sealState) === 'changed' && !quiet) {
      try { if (markRestored(ctx, r.id)) r.sealState = 'ok'; } catch (e2) { console.error('封印の印を書けませんでした: ' + e2); }
    }
    return { state: 'ok', rec: r, body: body };
  }

  /** 前に確認した版から変わった項目 → [{ key, label, before, after }]（再確認待ち・開き直したあと） */
  function sinceApproved(r, content, tpl, row) {
    if (!row || !row.content) return [];
    var old = row.content || {}, out = [];
    // 計画の確認した版には計画の部分しか入っていない：くらべるのも計画の部分だけ（振り返りは、まだ確認していない）
    if (U.str(row.stage) === 'plan') content = Approval.planContent(content, Approval.reviewParts(row.template && row.template.fields ? row.template : tpl));
    var labelOf = function (k) {
      var f = (tpl.fields || []).filter(function (x) { return x.key === k; })[0] ||
        ((row.template && row.template.fields) || []).filter(function (x) { return x.key === k; })[0];
      return f ? f.label : k;
    };
    var keys = {};
    Object.keys(old).concat(Object.keys(content || {})).forEach(function (k) { keys[k] = true; });
    Object.keys(keys).forEach(function (k) {
      var a = U.norm(old[k]), b = U.norm((content || {})[k]);
      if (a === b) return;
      out.push({ key: k, label: labelOf(k), before: U.truncate(a, 300), after: U.truncate(b, 300) });
    });
    return out;
  }

  /**
   * 確認した計画にある表の行の見出し → { 表のキー: [見出し] }（振り返りの列のある、どの行にも見出しのある表だけ）。
   * 計画の部分は計画を確認したときの形のまま残るので（Approval.keepPlan）、記録の内容の行がそのまま計画の行
   */
  function planRowsOf(body, reviewParts) {
    var ps = Approval.planSealOf(body);
    var parts = ps && ps.parts && ps.parts.fields ? ps.parts : (reviewParts || { fields: [], cols: {} });
    var content = (body && body.content) || {};
    var out = {};
    Object.keys(parts.cols || {}).forEach(function (k) {
      var v = content[k];
      if (!Array.isArray(v) || !v.length || !(parts.cols[k] || []).length) return;
      if (!v.every(function (r) { return r && typeof r === 'object' && U.str(r.row).trim() !== ''; })) return;
      out[k] = v.map(function (r) { return U.str(r.row); });
    });
    return out;
  }

  /** 1件の記録を画面に出す形にする（RecordRead.get が、見られることを確かめてから呼ぶ）。メールアドレスは入れない */
  function decorate(ctx, r, body) {
    var ig = integrity(ctx, r, body);
    r = ig.rec; body = ig.body;
    var tpl = tplOf(r, ctx);
    var out = RecordRead.slim(r);
    out.content = body ? (body.content || {}) : {};
    out.integrity = ig.state;
    // 今の内容を書いた保存の ID（画面が、返事の来なかった保存が入ったかを読み直して確かめる。WS-D の SavePath.reread）。
    // 同じ保存を2回書かない決まり（RecordSave.repeated：記録の行の lastSaveId）と同じものを返す。
    // だれが保存したか（lastSaveBy・メールアドレス）は返さない
    out.lastSaveId = U.str(r.lastSaveId);
    var mine = lower(r.createdBy) === ctx.email;
    var two = twoStage(r);
    var stage = Approval.stageOf(r);
    // 確認済みは内容を固定（計画と振り返りの書類の「計画が確認済み」は、振り返りの項目・列だけ書ける）
    var locked = r.status === 'approved' && !(two && stage === 'plan');
    var waiting = STATUS_WAITING.indexOf(r.status) >= 0;
    out.locked = locked;
    out.planLocked = !locked && planLive(r, body);
    out.reviewParts = two ? Approval.reviewParts(tpl) : null;
    // 計画の確認が生きている：確認した計画にある表の行の見出し（表ごと）。画面は、計画になかった行（計画を確認したあとに書式に足した
    // 「土」など）の振り返りの欄を書けないようにする（書いても保存で PLAN_ROW になるため。見直し2・G1）
    out.planRows = out.planLocked ? planRowsOf(body, out.reviewParts) : null;
    out.canEdit = Access.canEdit(ctx, r) && !r.deleted && !locked;
    // 計画が確認済みで、振り返りも書いてある：そのまま「振り返りを提出」できる（submit が振り返りの段階にする）
    out.canSubmitReview = two && r.status === 'approved' && stage === 'plan' && out.canEdit && !!Approval.planSealOf(body);
    var plan = Approval.progress(r, Approval.plan(r));
    // 共有アカウントで書いた書類の記入者（名前）も「自分の書類」（Approval.writtenBy）
    var own = mine || Approval.writtenBy(r, ctx);
    var pick = waiting && !r.deleted && !own && !ctx.shared ? Approval.pick(plan, ctx.email) : {};
    var strict = U.str(Settings.get('approverEdit')).trim() === 'strict';
    var edited = jsonList(body && body.cycleEditors).indexOf(ctx.email) >= 0;
    out.canApprove = !!pick.slot && !(strict && edited);
    // 直した人（strict）は、段の候補から外れる（Approval.plan）。その人には「直したため」と出す（見直し1）
    out.approveBlock = !waiting || r.deleted || out.canApprove ? '' : ctx.shared ? 'shared' : own ? 'own' : pick.already ? 'done' : (pick.slot || (strict && edited)) ? 'edited' : 'not-eligible';
    out.approveEdited = !!pick.slot && edited && pick.add !== false;
    // 確認の段はそろっているのに確認待ち（流れが途中で変わった）：この人は確認を足さずに「確認済みにする」
    out.approveFinish = !!(out.canApprove && pick.finish && !pick.add);
    // 直した人は確認できない設定（approverEdit=strict）か。確認する人の画面で「保存して確認」の前に知らせる
    out.editStrict = strict;
    var deleteRule = deleteRuleOf(ctx, r);
    out.canDelete = deleteRule.can && !r.deleted;
    out.deleteNeedsReason = deleteRule.reason;
    var rd = Approval.readiness(r, body, tpl);
    out.readiness = { ok: rd.ok, items: rd.items };
    out.pending = rd.pending;
    out.checks = publicChecks(body);
    out.missing = rd.items.filter(function (i) { return i.kind === 'required'; }).map(function (i) { return i.label; });
    // stale：確認の流れが変わり、今の段に合わないため数えない確認（名前だけ）。ready：今の流れの段はそろっているのに確認待ち
    // mineStale：数えない確認の中に、開いた人の確認がある（「もう一度確認してください」と出す）
    out.route = { key: plan.route, label: Approval.ROUTE_LABELS[plan.route] || '', steps: Approval.steps(r, plan),
      stale: waiting ? Approval.staleOf(plan) : [], ready: !!(plan.complete && waiting),
      mineStale: waiting && plan.stale.some(function (a) { return lower(a.email) === ctx.email; }) };
    out.noApprover = plan.noApprover;
    // 確認できる人がいないわけ（'edited'：確認する人が直したため。'none'：登録が足りない）。画面の文を分ける（見直し2・G1）
    out.noApproverWhy = waiting && plan.noApprover && !r.deleted ? Approval.noApproverWhy(r) : '';
    out.candidates = Approval.candidates(r, plan);
    var modes = reopenModes(ctx, r, body);
    // 直した人は確認できない設定で、いま確認できる人：直して保存したら、だれが確認するか（「保存して確認する」「保存して差し戻す」の前に知らせる）。
    // 確認済みの書類（確認済みの計画も）は、「自分で直す（再確認待ちにする）」で開き直して直したら、だれが確認するか（開き直しの画面で知らせる。見直し3・G1）
    out.afterEdit = waiting && strict && out.canApprove && !edited ? Approval.afterEdit(r, ctx.email)
      : strict && !waiting && !r.deleted && modes.indexOf('self') >= 0 ? Approval.afterEdit(r, ctx.email, { reopen: true }) : null;
    out.canReopen = modes.length > 0;
    out.reopenModes = modes;
    out.reopenKind = reopenable(r, body);
    out.reopenBy = reopenByOf(r);
    out.stage = stage;
    out.cycle = Number(r.cycle) || 0;
    out.approvedVersion = Number(r.approvedVersion) || 0;
    out.approvedAt = U.str(r.approvedAt);
    // 確認した人は、封印で確かめた確認印から（「確認した人」の列は封印に入らない。アプリの外で書きかえられても出さない）
    out.approvedBy = '';
    out.reopenedAs = U.str(r.reopened);
    out.escalatedAt = U.str(r.escalatedAt);
    out.openChecks = Number(r.openChecks) || 0;
    out.pendingCount = Number(r.pendingCount) || 0;
    var lastReturn = (r.approvals || []).filter(function (a) { return a && a.type === 'return'; }).slice(-1)[0];
    out.lastReturn = lastReturn ? { name: lastReturn.name || '', roleLabel: lastReturn.roleLabel || '', title: lastReturn.title || '', at: lastReturn.at || '', comment: lastReturn.comment || '' } : null;
    // 確認・差し戻し・開き直しの流れ（名前だけ）
    out.timeline = (r.approvals || []).filter(Boolean).map(function (a) {
      return { type: a.type, label: Approval.stampLabel(a), name: U.str(a.name), at: U.str(a.at), comment: U.str(a.comment), reason: U.str(a.reason),
        version: a.version === undefined ? null : Number(a.version), stage: U.str(a.stage), step: U.str(a.step), edited: !!a.edited, stale: !!a.stale };
    });
    // 確認した版の行（確認したときの書式・タイトル・日付）。行の封印（rowSeal）が合わなければ使わない。
    // 今の版がその確認した版なら、アプリの外で変わった書類として出す（records.version と同じ。確認印は出さない）
    var av = Number(r.approvedVersion) || 0;
    var row = null, rowBad = false;
    if (av && Number(r.schemaV) >= 6 && ig.state !== 'changed-outside') {
      try { row = Approval.snapshotFor(r.id, av); } catch (e) { row = null; }
      if (row && Approval.verifyRow(row) !== 'ok') {
        rowBad = true;
        snapChanged(ctx, r, av, row);
        if (r.status === 'approved' && av === (Number(r.version) || 1)) { ig.state = 'changed-outside'; out.integrity = ig.state; }
      }
    }
    out.stamps = Approval.stamps(r, body, { integrity: ig.state === 'changed-outside' ? 'changed' : '', creatorRole: plan.creatorRole });
    if (r.status === 'approved' && (out.stamps.final || out.stamps.legacy)) out.approvedBy = (out.stamps.items || []).map(function (a) { return a.label || a.name; }).join('・');
    if (two) {
      var rows = out.stamps.rows || [];
      out.stageStatus = {
        plan: rows[0] && rows[0].done ? 'approved' : stage === 'plan' ? r.status : 'approved',
        review: stage !== 'review' ? 'notyet' : out.stamps.final ? 'approved' : r.status
      };
    }
    // 確認した版（確認したときの書式・内容）：final の書類は確認したときの書式で出す。前に確認した版からの変わったところ
    out.template = tpl;
    out.templatePinned = false;
    if (row && rowBad && av !== (Number(r.version) || 1)) {
      // 前に確認した版の行が書きかえられていた：版の数だけ出す（「確認した版を印刷」は records.version が確認印なしで出す）
      out.previous = { version: av, at: '', by: '', stage: U.str(row.stage), changedOutside: true };
      out.sinceApproved = [];
      out.reopenReason = (Approval.reopenOf(r, Number(r.version) || 1) || {}).reason || '';
    }
    if (row && !rowBad && ig.state !== 'changed-outside') {
      if (out.stamps.final && av === (Number(r.version) || 1)) {
        if (row.template && row.template.fields) {
          out.template = Object.assign({}, tpl, { fields: row.template.fields });
          out.templatePinned = true;
        }
        // 一覧のタイトル・日付はあとから変わることがある（クラスの名前・自動のタイトル）。確認した書類は確認したときのものを出す
        if (row.meta && row.meta.title) out.title = row.meta.title;
        if (row.meta && row.meta.date) out.date = row.meta.date;
      }
      if (row && av !== (Number(r.version) || 1)) {
        out.previous = { version: av, at: U.str(row.at), by: (row.approvers || []).map(function (a) { return a.label || a.name; }).join('・'), stage: U.str(row.stage) };
        out.sinceApproved = sinceApproved(r, out.content, tpl, row);
        out.reopenReason = (Approval.reopenOf(r, Number(r.version) || 1) || {}).reason || '';
      }
    }
    // 見出しの決まった表（週案の曜日など）は、書式の行の順に見出しで合わせて渡す（書式を変えても、ちがう行に出さない。見直し1）
    out.content = RecordSave.alignContent(out.template, out.content);
    out.orphans = Approval.orphanFields(out.template, out.content, r.docType);
    // 確認する人が直して確認した：作った人が開いたら印を消す（書くのは印があるときだけ。更新中は書かない）
    if (mine && U.bool(r.editedUnseen)) {
      out.editedByApprover = true;
      if (!Approval.quiet_()) {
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
      // 職員も読んでおく（確認待ちの記録を書くとき、ロックの中で段の候補を見るため：writeBody）
      warm();
      res = saveExisting(p, ctx);
    } else {
      // WS-E：作り直し（clientKey。そのときは saveExisting を通る＝retried）・同じ日の書類（sameDay の別保存）・大きさの確かめ。spec 5.6
      res = RecordSave.create(p, ctx);
      var id = res.id;
      var text = JSON.stringify(p.content || {});
      // 新しく作った記録（同じ日の書類の別保存も）：確かめること・要確認の数・第一報。作り直し（retried）は saveExisting で済んでいる
      if (!res.retried && ((p.checksAdd && [].concat(p.checksAdd).length) || p.docType === 'incident' || /要確認|確認中/.test(text))) {
        res.report = mutate(id, ctx, function (rec, tx) {
          if (!addChecks(rec, tx, ctx, p.checksAdd)) {
            var c = Approval.counts(Approval.readiness(rec, tx.body(), tplOf(rec, ctx)));
            if (c.openChecks || c.pendingCount) tx.saveRecord({ openChecks: c.openChecks, pendingCount: c.pendingCount });
          }
          return firstReportDue(rec, tx, '');
        });
      }
    }
    // ヒヤリハットの第一報（受診が必要なけが）：ロックを外してから、1回だけ
    var reportSent = res.report ? Notify.firstReport(res.report.rec, ctx, res.report.level, res.report.occurredAt) : null;
    // 確認待ちのまま内容を書いた：確認できる人がいなくなった・候補が変わったことを知らせる（見直し2・G1）
    var waitTold = res.waitAfter ? tellWaiting(res.waitAfter, ctx) : null;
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
    if (res.stageMoved) out.stageMoved = true;
    waitOut(out, waitTold);
    if (submitInfo) {
      if (submitInfo.already) out.already = true;
      if (submitInfo.noApprover) { out.noApprover = true; out.noApproverTold = !!submitInfo.noApproverTold; }
    }
    if (reportSent !== null) out.firstReport = reportOut(reportSent);
    RecordSave.annotate(out, p, res);   // WS-E：adjusted（週のはじめ）・retried・duplicateOf・slotMoved・dateWarning
    return out;
  }

  /**
   * 今ある記録への保存（records.save の id があるとき・RecordSave.create の作り直し（clientKey）から）。
   * ロックの中で内容を書き、ヒヤリハットなら第一報の準備（res.report）もする。→ writeContent の返り値
   */
  function saveExisting(p, ctx) {
    return mutate(p.id, ctx, function (rec, tx) {
      // ヒヤリハット：保存の前のけがの程度（「受診が必要なけが」に変わったときに第一報を送るため）
      var inc = rec.docType === 'incident';
      var prev = inc ? { level: U.str(tx.content().level), escalatedAt: U.str(rec.escalatedAt) } : null;
      var r = writeContent(p, ctx, rec, tx);
      if (!inc) return r;
      // 内容を受けとった記録で第一報を決める：ふつうは元の記録。別保存（開いたあとにほかの人が保存・削除していた）なら別保存の記録
      if (!r.conflict) r.report = firstReportDue(rec, tx, prev.level);
      else r.report = mutate(r.id, ctx, function (copy, txc) { return firstReportDue(copy, txc, '', prev); });
      return r;
    });
  }

  /**
   * 第一報を送った結果（画面に渡す形）→ { sent, recipients, already（もう送ってあったので送らなかった）, failed（送れなかった・宛先がいない） }
   * 画面は failed のとき「メールを送れませんでした。すぐに口頭で園長・主任に伝えてください」と出す
   */
  function reportOut(d) {
    d = d || {};
    var sent = Number(d.sent) || 0, recipients = Number(d.recipients) || 0, deduped = Number(d.deduped) || 0;
    var already = !sent && recipients > 0 && deduped === recipients;
    return { sent: sent, recipients: recipients, already: already, failed: !sent && !already };
  }

  /**
   * ヒヤリハットで、けがの程度が「受診が必要なけが」になった保存なら、第一報を送る準備（mutate の中で）。
   *  はじめての第一報なら第一報の日時（escalatedAt）を書く。
   *  先に軽い程度で「園長・主任に知らせる（第一報）」を送っていても、あとで「受診が必要なけが」に変えたら【至急】を送る
   *  （escalatedAt だけで決めない。同じ程度の第一報は、通知のシートの重なり防止のキーで1回だけ）。
   *  oldLevel：保存の前のけがの程度（新しい記録は ''）。前から「受診が必要なけが」だったときは送らない（もう送った）
   *  from：この内容が来た（または分かれた）もう1つの記録の { level, escalatedAt }（別保存とその元の記録）。
   *        そちらが「受診が必要なけが」で第一報を送ってあれば、同じけがの【至急】は2回送らず、第一報の日時だけ引きつぐ
   *  内容を書くところ（保存・別保存・別保存の反映・変更の記録から戻す）は、内容を受けとった記録でこれを呼ぶ
   */
  function firstReportDue(rec, tx, oldLevel, from) {
    if (rec.docType !== 'incident' || rec.deleted) return null;
    var c = tx.content();
    if (U.str(c.level) !== Approval.SERIOUS_LEVEL) return null;
    if (from && U.str(from.level) === Approval.SERIOUS_LEVEL && U.str(from.escalatedAt)) {
      if (!U.str(rec.escalatedAt)) tx.saveRecord({ escalatedAt: U.str(from.escalatedAt) });
      return null;
    }
    var first = !U.str(rec.escalatedAt);
    if (!first && U.str(oldLevel) === Approval.SERIOUS_LEVEL) return null;
    if (first) tx.saveRecord({ escalatedAt: U.now() });
    return { rec: clone(rec), level: U.str(c.level), occurredAt: U.str(c.occurredAt) };
  }

  /** 内容を書く（mutate の中で呼ぶ。tx がないときは mutate を通す） */
  function writeContent(p, ctx, existing, tx) {
    if (!tx) return mutate(p.id, ctx, function (rec, t) { return writeContent(p, ctx, rec, t); });
    Access.assertView(ctx, existing);
    Auth.assertFacility(ctx, existing.facilityId);
    Access.assertEdit(ctx, existing);
    var id = existing.id;
    if (p.untouched) { if (!existing.deleted) addChecks(existing, tx, ctx, p.checksAdd); return { id: id, unchanged: true }; }
    // 同じ保存（saveId）のくり返し（通信のやり直し・保存の途中で止まって直したあと）→ 今の記録（1回目に作った別保存）を返す。
    // 決まりは WS-E の RecordSave.repeated だけ（記録の行の lastSaveId・lastSaveBy。保存の途中で止まった記録は repairTorn が
    // 記録の内容の bodySaveId から lastSaveId を戻す）。spec 5.6
    var again = RecordSave.repeated(existing, p, ctx);
    if (again) return again;
    var body0 = existing.deleted ? null : tx.body();
    var d = RecordSave.prepare(p, ctx, existing, tx.content());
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
    var oldContent = tx.content();
    if (planLive(existing, body0)) d.meta.templateId = U.str(existing.templateId);   // 計画の封印の書式（contentGate と同じ）
    var cur = Number(existing.version) || 1;
    var base = p.baseVersion;
    // 開いた版が古くても、間の版がこの人の前の保存（prevSaveId）だけなら別保存にしない（WS-E。spec 5.6）
    var stale = base !== undefined && base !== null && base !== '' && Number(base) !== cur && !RecordSave.sameSaver(existing, p, ctx);
    // 「いまは分からない」で（確認中：…）に書きかえた項目（版は上がらない）を、書きかえを見ていない画面から保存した：
    // その項目を直していなければ書きかえを残し、直していれば別保存にする（書きかえも、書いた文も、なくさない）
    var fix = stale ? '' : keepMarkerFixes(body0, oldContent, d.content, cur, p.pendSeen);
    if (fix === 'conflict') stale = true;
    else if (fix === 'kept') d.meta.summary = RecordSave.summaryOf(d.tpl.fields, d.content);   // 残した書きかえに合わせる
    var before = RecordSave.flatten(existing, oldContent);
    var after = RecordSave.flatten(d.meta, d.content);
    var changed = History.diff(before, after);
    if (!changed.length) { addChecks(existing, tx, ctx, p.checksAdd); return { id: id, unchanged: true }; }
    // 確認済みの内容は直さない（理由を書いて「直す」で開き直してから）。計画が確認済みなら、振り返りの部分だけ書ける
    var gate;
    try { gate = contentGate(existing, body0, oldContent, d.content, d.meta, d.tpl); }
    catch (ge) {
      // 開いたあとに、確認した人が内容も直していた（修正して確認）：画面で「内容も直しています」と伝える。
      // 画面は、開き直したあとも開いた版（baseVersion）で送り直すので、その保存は別保存になる（確認した人の直しを上書きしない。見直し1・G4）
      if (stale && ge && ge.code === 'REOPEN_REQUIRED' && ge.detail) {
        ge.detail.contentChanged = true;
        ge.detail.contentByName = userName(existing.contentBy || existing.updatedBy);
      }
      throw ge;
    }
    if (planLive(existing, body0)) {
      // 計画の部分を確認したときの形に戻した（contentGate の keepPlan）：変わったところを数え直す（形のちがいだけなら保存しない）
      d.meta.summary = RecordSave.summaryOf(d.tpl.fields, d.content);
      after = RecordSave.flatten(d.meta, d.content);
      changed = History.diff(before, after);
      if (!changed.length) { addChecks(existing, tx, ctx, p.checksAdd); return { id: id, unchanged: true }; }
    }
    if (stale) {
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
    // WS-E：日付・クラスを変えて、ほかの元の記録がある枠に移る → その別保存（開いていた記録はそのまま）。
    // 同じ日の書類の別保存を移したときは、d.meta を元の記録・ほかの元の記録の別保存に書きかえる（spec 5.6）
    var moved = RecordSave.moveCheck(existing, d, ctx, p);
    if (moved) return moved;
    var w = writeBody(existing, tx, ctx, {
      action: '更新', before: before, after: after, changed: changed, meta: Object.assign(d.meta, gate), content: d.content, tpl: d.tpl,
      saveId: p.saveId, checks: mergeChecks(tx.body(), p.checksAdd, ctx)
    });
    Logs.op(ctx, '記録を更新', id, d.meta.title + '（' + changed.length + '項目）', existing.facilityId);
    return { id: id, version: w.version, backToDraft: !!w.backToDraft, submitBlocked: w.submitBlocked || null, staleApprovals: w.staleApprovals, stageMoved: !!w.stageMoved, waitAfter: w.waitAfter || null };
  }

  /** 内容の中の文（'項目' か '表.行.列'） */
  function textAt(content, path) {
    var k = U.str(path).split('.');
    if (k.length === 3) {
      var row = (Array.isArray(content[k[0]]) ? content[k[0]] : [])[Number(k[1])];
      return row && typeof row === 'object' ? U.str(row[k[2]]) : '';
    }
    return U.str(content[k[0]]);
  }
  function setTextAt(content, path, v) {
    var k = U.str(path).split('.');
    if (k.length !== 3) { content[k[0]] = v; return; }
    var rows = content[k[0]];
    var row = Array.isArray(rows) ? rows[Number(k[1])] : null;
    if (row && typeof row === 'object') row[k[2]] = v;
  }

  /**
   * 「確認中」への書きかえ（records.check pending。版は上がらない）を、保存で消さない（mutate の中で）。
   * この版で書きかえた項目ごとに：保存する文が今の文と同じ → そのまま／画面が書きかえを見ていた（pendSeen）→ 画面の文
   * ／書きかえる前の文のまま（その項目は直していない）→ 今の文（書きかえ）を残す → 'kept'
   * ／それ以外（書きかえを見ずに、その項目を直した）→ 'conflict'（別保存にする）
   */
  function keepMarkerFixes(body, oldContent, content, cur, pendSeen) {
    var seen = Array.isArray(pendSeen) ? pendSeen.map(String) : null;
    var res = '';
    Approval.checksOf(body).forEach(function (c) {
      if (res === 'conflict' || !c || c.source !== 'pending' || Number(c.version) !== cur || c.before === undefined || !c.path) return;
      if (seen && seen.indexOf(String(c.id)) >= 0) return;
      var inc = textAt(content, c.path), now = textAt(oldContent, c.path);
      if (inc === now) return;
      if (inc === U.str(c.before)) { setTextAt(content, c.path, now); res = 'kept'; return; }
      res = 'conflict';
    });
    return res;
  }

  /**
   * 「別保存」の内容を元の記録に反映する（はっきり選んだときだけの上書き。変更の記録に残る）
   * p.id：別保存の記録 p.originalVersion：見くらべたときの元の記録の版
   * 確認済みの元の記録には反映しない（REOPEN_REQUIRED）。別保存を作った人も「今回直した人」に入れる
   */
  function applyCopy(p, ctx) {
    warm();
    var waitAfter = null;
    var res = mutate(p.id, ctx, function (copy, txc) {
      // 見られない記録は、ないときと同じ答え方にする（WS-B）。見られるときだけ「別保存ではない」と答える
      Access.assertView(ctx, copy);
      if (copy.deleted || !copy.conflictOf) throw new AppError('別保存の記録が見つかりません。', 'NOT_FOUND');
      var content = clone(txc.content());
      var oid = copy.conflictOf;
      var report = mutate(oid, ctx, function (orig, tx) {
        if (orig.deleted) throw new AppError('元の記録が見つかりません（削除されたかもしれません）。', 'NOT_FOUND');
        Auth.assert(Access.canEdit(ctx, orig), '元の記録を書き換える権限がありません。');
        var cur = Number(orig.version) || 1;
        if (p.originalVersion !== undefined && p.originalVersion !== '' && p.originalVersion !== null && Number(p.originalVersion) !== cur) {
          throw new AppError('見くらべているあいだに、元の記録がまた保存されました。もう一度「見くらべる」を開いてください。', 'CONFLICT');
        }
        var tpl = Templates.resolve(orig.docType, orig.facilityId, copy.templateId || orig.templateId, ctx);
        var meta = {
          templateId: copy.templateId, classId: copy.classId, date: RecordSave.dateOf(orig.docType, content, orig.date),
          summary: RecordSave.summaryOf(tpl.fields, content), facets: RecordSave.facetsOf(tpl.fields, content)
        };
        // 確認済みは反映しない。計画の確認が生きていれば、振り返りの部分だけ（書式は計画を確認したときのまま）
        Object.assign(meta, contentGate(orig, tx.body(), tx.content(), content, meta, tpl));
        // WS-E：大きさの上限（約4万5千字）を、保存・変更の記録から戻すときと同じく、書く前に確かめる（どの項目かを言う。
        // 別保存の書式が元の記録とちがうとき・前の版で作った大きな別保存も。統合のときの見直し）
        RecordSave.sizeCheck(content, tpl, Object.assign({}, orig, meta));
        // WS-E：書類の枠を決め直す（ほかの元の記録がある枠なら SLOT_TAKEN、元の記録とちがう日の同じ日の書類の別保存は
        // COPY_MOVED で、何も書かない。spec 5.6）
        meta.slotKey = RecordSave.applySlot(copy, orig, Object.assign({}, orig, meta), content, ctx);
        var before = RecordSave.flatten(orig, tx.content());
        var after = RecordSave.flatten(Object.assign({}, orig, meta), content);
        var changed = History.diff(before, after);
        var oldLevel = U.str(tx.content().level);
        waitAfter = writeBody(orig, tx, ctx, {
          action: '別保存から反映', before: before, after: after, changed: changed, meta: meta, content: content, tpl: tpl,
          editors: [copy.createdBy, copy.contentBy],
          // 別保存を共有の端末で書いた記入者も、元の記録の記入者として残す（その人は確認できない。見直し1）
          writers: Approval.writersOf(copy)
        }).waitAfter || null;
        Logs.op(ctx, '別保存の内容を元の記録に反映', orig.id, orig.title + '（' + changed.length + '項目・別保存 ' + copy.id + '）', orig.facilityId);
        // ヒヤリハット：反映で「受診が必要なけが」になった（別保存で第一報を送ってあれば、日時だけ引きつぐ）
        return firstReportDue(orig, tx, oldLevel, { level: U.str(content.level), escalatedAt: U.str(copy.escalatedAt) });
      });
      // 反映した別保存は「削除したもの」へ（あとから戻せる）
      if (lower(copy.createdBy) === ctx.email || ctx.can.editOthers) {
        History.add(ctx, 'records', copy.id, copy.facilityId, '削除（反映済み）', { deleted: false }, { deleted: true }, ['deleted']);
        txc.saveRecord({ deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
      }
      return { id: oid, report: report };
    });
    // 第一報・確認待ちの書類のお知らせはロックを外してから
    var sent = res.report ? Notify.firstReport(res.report.rec, ctx, res.report.level, res.report.occurredAt) : null;
    var waitTold = tellWaiting(waitAfter, ctx);
    var out = RecordRead.get({ id: res.id }, ctx);
    if (sent !== null) out.firstReport = reportOut(sent);
    return waitOut(out, waitTold);
  }

  /* ---------- 状態を変える（records.status） ---------- */

  /**
   * ロックの前に読んでおく表（書式・クラス・職員）。確認の流れ・役割・クラスの名前をロックの中で読まないように
   * （spec 1.6：ロックの中でシートをまるごと読まない）
   */
  function warm() {
    RecordSave.warm();
    Db.all('users');
  }

  function setStatus(p, ctx) {
    warm();
    var fns = { submit: submit, withdraw: withdraw, approve: approve, 'return': giveBack };
    var fn = fns[p.action];
    if (!fn) throw new AppError('操作が正しくありません。');
    var info = fn(p, ctx) || {};
    var out = RecordRead.get({ id: p.id }, ctx);
    ['already', 'noApprover', 'noApproverTold', 'autoPdf'].forEach(function (k) { if (info[k] !== undefined) out[k] = info[k]; });
    return out;
  }

  /** 提出：下書き・差し戻しから。確かめ（要確認・AIからの確認・必須）が通らなければ NEEDS_CHECK。別保存は COPY */
  function submit(p, ctx) {
    warm();
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      Auth.assert(Access.canEdit(ctx, rec), 'この記録を提出する権限がありません。');
      if (STATUS_WAITING.indexOf(rec.status) >= 0) {
        // 同じ人が送り直した（通信のやり直しなど）
        if (lower(rec.createdBy) === ctx.email || lower(rec.updatedBy) === ctx.email) return { already: true };
        throw invalid(rec);
      }
      // 計画が確認済みの週案など（振り返りを計画と一緒に書いてあった）：振り返りの段階として出せる。
      // （振り返りの部分を直さなくても出せるように。それ以外の確認済みは INVALID_STATE）
      var planDone = twoStage(rec) && rec.status === 'approved' && Approval.stageOf(rec) === 'plan';
      if (rec.status === 'approved' && !planDone) throw invalid(rec);
      // 別保存は提出できない（COPY）。決まりは WS-E の RecordSave.assertNotCopy だけ：元の記録が削除された別保存・
      // 元の記録とちがう日に移した同じ日の書類の別保存は、その日が空いていれば元の記録になって提出でき（tx で書く）、
      // ほかの元の記録があればその別保存になって COPY（spec 5.6）
      RecordSave.assertNotCopy(rec, tx, ctx);
      var body = tx.body();
      if (planDone) {
        if (!Approval.planSealOf(body)) throw invalid(rec);
        rec.stage = 'review';
      }
      var rd = Approval.readiness(rec, body, tplOf(rec, ctx));
      if (!rd.ok) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.items });
      // 前に確認された内容を直した（開き直し・v6 への更新）→ 再確認待ち。計画と振り返りの書類は、同じ段階を前に確認したときだけ
      // （計画の確認のあと、はじめて振り返りを出すのは、ふつうの「確認待ち」）
      var again = U.str(rec.reopened) !== '' || (!twoStage(rec) && Number(rec.approvedVersion) > 0);
      var status = again ? 'recheck' : 'submitted';
      var cycle = (Number(rec.cycle) || 0) + 1;
      var now = U.now();
      var stage = Approval.stageOf(rec);
      History.addStatus(ctx, rec, (status === 'recheck' ? '提出（再確認待ち）' : '提出') + (stage === 'review' ? '（振り返り）' : ''), rec.status, status, { version: Number(rec.version) || 1, cycle: cycle, stage: stage || undefined });
      // 今回直した人：作った人のほかに内容を書いた人は、提出しても残す（主任が書いて代わりに提出し、自分で確認するのを
      // 「修正して確認」なしで通さないため。spec の「提出で cycleEditors=[]」から変えた。消すのは、段の確認が終わったときと差し戻しのとき）。
      // 作った人でない人が提出したら、その人も入れる
      tx.saveBody({ cycleEditors: editorsAtSubmit(rec, body, ctx) });
      var c = Approval.counts(rd);
      var sp = { status: status, cycle: cycle, submittedAt: now, updatedAt: now, updatedBy: ctx.email, openChecks: c.openChecks, pendingCount: c.pendingCount,
        facets: withPreview(rec.facets, rec, tplOf(rec, ctx), (body && body.content) || {}) };
      if (twoStage(rec) && (planDone || U.str(rec.stage) !== stage)) sp.stage = stage;
      tx.saveRecord(sp);
      Logs.op(ctx, '記録の提出', rec.id, rec.title, rec.facilityId);
      var plan = Approval.progress(rec, Approval.plan(rec));
      return { rec: clone(rec), plan: plan };
    });
    if (res.already) return { already: true };
    if (res.plan.noApprover) {
      Logs.op(ctx, '確認する人がいない書類の提出', res.rec.id, (DOC_TYPES[res.rec.docType] || {}).label + '（' + res.rec.facilityId + '）', res.rec.facilityId);
      // 確認する人はいるが、今回直したため（直した人は確認できない設定）：その書類のこととして知らせる（見直し2・G1）
      var d = Notify.noApprover(res.rec, ctx, Approval.noApproverWhy(res.rec));
      return { noApprover: true, noApproverTold: (d.sent + d.deduped) > 0 };
    }
    Notify.submitted(res.rec, ctx, res.plan);
    return {};
  }

  /** 提出のときの「今回直した人」：作った人を除き、作った人でない提出した人を足す */
  function editorsAtSubmit(rec, body, ctx) {
    var creator = lower(rec.createdBy);
    var out = [];
    jsonList(body && body.cycleEditors).map(lower).concat(ctx.email !== creator ? [ctx.email] : []).forEach(function (e) {
      if (e && e !== creator && out.indexOf(e) < 0) out.push(e);
    });
    return out;
  }

  /**
   * 確認が終わったときに作った人へ「直された」と知らせる人：今回直した人のうち、作った人でない主任・園長・本部・管理者
   * （同じクラスの保育者が書き足したのは、知らせない）
   */
  function editorsToTell(rec, editors) {
    var creator = lower(rec.createdBy);
    return editors.filter(function (e) { return e && e !== creator && Approval.roleOf(e) !== 'staff'; });
  }

  /** 提出の取り消し：確認待ち・再確認待ちから下書きへ。作った人か、この書類を確認しない編集者 */
  function withdraw(p, ctx) {
    mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (STATUS_WAITING.indexOf(rec.status) < 0) throw invalid(rec);
      var mine = lower(rec.createdBy) === ctx.email;
      Auth.assert(mine || (Access.canEdit(ctx, rec) && !Approval.inPlan(Approval.plan(rec, { keepEditors: true }), ctx.email)), APPROVAL_TEXT.WITHDRAW);
      var now = U.now();
      History.addStatus(ctx, rec, '提出の取り消し', rec.status, 'draft', { version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0 });
      tx.saveRecord({ status: 'draft', updatedAt: now, updatedBy: ctx.email });
      Logs.op(ctx, '記録の提出の取り消し', rec.id, rec.title, rec.facilityId);
    });
    return {};
  }

  /**
   * 段階の確認が終わったときの封印と確認した版（approve の mutate の中で）→ 封印
   *  計画の段階：計画の部分だけの封印を「計画の確認」（planSeal）にも残す（振り返りの封印につなぐ）
   *  振り返りの段階：計画の封印を入れた封印。ほかの書類は、内容すべての封印
   */
  function sealStage(probe, tx, ctx, entry, creatorRole, now, extraBody) {
    var body = tx.body();
    var content = (body && body.content) || {};
    var tpl = tplOf(probe, ctx);
    var stage = U.str(entry.stage);
    var ps = stage === 'review' ? Approval.planSealOf(body) : null;
    var parts = stage === 'plan' ? Approval.reviewParts(tpl) : null;
    var o = { stage: stage, version: entry.version, cycle: entry.cycle, content: content, parts: parts, planSeal: ps ? ps.seal : '' };
    var seal = Approval.seal(probe, o);
    var bodyPatch = Object.assign({ approvedSeal: seal }, extraBody || {});
    if (stage === 'plan') {
      bodyPatch.planSeal = { version: entry.version, cycle: entry.cycle, seal: seal, at: now, parts: parts,
        byNames: Approval.stageEntries(probe, 'plan', entry.version, entry.cycle).map(Approval.stampLabel).join('・') };
    }
    tx.saveBody(bodyPatch);
    Approval.snapshot(probe, { stage: stage, version: entry.version, cycle: entry.cycle, seal: seal, content: content, tpl: tpl, at: now, creatorRole: creatorRole, parts: parts });
    return seal;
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
      // だれが：自分の書類・共有アカウント・記入者・確認の段の候補でない人は、版より先に断る
      if (lower(rec.createdBy) === ctx.email) throw new AppError(ERROR_TEXT.SELF_APPROVE, 'SELF_APPROVE', { candidates: Approval.candidates(rec) });
      if (ctx.shared) throw new AppError(APPROVAL_TEXT.SHARED, 'FORBIDDEN');
      if (Approval.writtenBy(rec, ctx)) throw new AppError(APPROVAL_TEXT.SELF_WRITER, 'SELF_APPROVE', { candidates: Approval.candidates(rec), writer: true });
      // 直した人は確認できない設定（strict）：段の候補から外れているので、ほかの確認する人を添えて先に断る（見直し1）
      if (U.str(Settings.get('approverEdit')).trim() === 'strict' && jsonList(tx.body() && tx.body().cycleEditors).map(lower).indexOf(ctx.email) >= 0) {
        throw new AppError(ERROR_TEXT.EDITED_BY_APPROVER, 'EDITED_BY_APPROVER', { candidates: Approval.candidates(rec) });
      }
      var plan = Approval.progress(rec, Approval.plan(rec));
      if (!Approval.inPlan(plan, ctx.email)) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec, plan).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      // どの版を：開いた版だけ
      checkVersion(p, rec);
      var pick = Approval.pick(plan, ctx.email);
      if (pick.already) return { already: true };
      if (!pick.slot) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec, plan).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      // 必ず要る段は今の流れの確認でそろっているのに確認待ちのまま（確認の流れを途中で変えた）：この人が確認済みに仕上げる。
      // 確認を足すのは、まだ埋まっていない段（なくてもよい段）をこの人が埋めるときだけ（pick.add）
      var addEntry = pick.add !== false;
      var body = tx.body();
      // 開いたあとに内容だけ書かれていた（保存の途中で止まった）：確認する人が見た内容とちがうので確認しない
      if (body && Number(body.bodyVersion) && Number(body.bodyVersion) !== (Number(rec.version) || 1)) {
        throw new AppError(ERROR_TEXT.CHANGED, 'CHANGED', { version: Number(body.bodyVersion), byName: userName(rec.contentBy || rec.updatedBy), at: U.str(rec.contentAt || rec.updatedAt) });
      }
      var editors = jsonList(body && body.cycleEditors).map(lower);
      var edited = editors.indexOf(ctx.email) >= 0;
      if (edited && U.str(Settings.get('approverEdit')).trim() === 'strict') throw new AppError(ERROR_TEXT.EDITED_BY_APPROVER, 'EDITED_BY_APPROVER');
      var rd = Approval.readiness(rec, body, tplOf(rec, ctx));
      if (!rd.ok) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.items });
      if (rd.pending.length && !p.ackPending) throw new AppError(ERROR_TEXT.NEEDS_CHECK, 'NEEDS_CHECK', { items: rd.pending });
      var now = U.now();
      var person = pick.person;
      // 確認の記録。slot：この確認で埋めた段の id（流れがあとで変わったら、同じ id の段にだけ数える：Approval.progress）
      var entry = addEntry ? Object.assign({ type: 'approve' }, who(ctx), {
        email: ctx.email, at: now, comment: U.str(p.comment), version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0,
        stage: Approval.stageOf(rec), step: Approval.stepOf(pick.slot, person), slot: pick.slot.id, proxy: person.proxy || '',
        delegateOf: person.delegateOf || '', delegateRole: person.delegateRole || '', edited: edited,
        pendingAtApproval: rd.pending.map(function (x) { return x.label; })
      }) : null;
      if (!entry) edited = false;
      var approvals = (rec.approvals || []).concat(entry ? [entry] : []);
      var probe = Object.assign({}, rec, { approvals: approvals });
      var done = Approval.progress(probe, Approval.plan(probe));
      if (done.complete && done.stale.length) {
        // 確認済みにする：今の段に合わなかった確認（流れが変わる前の段の確認）に「数えない」印をつける。
        // 封印・確認印・確認した版に入るのは、今の流れの段を埋めた確認だけ（あとで流れが変わっても、封印の中身は変わらない）
        approvals = approvals.map(function (a) { return done.stale.indexOf(a) >= 0 ? Object.assign({}, a, { stale: true }) : a; });
        probe.approvals = approvals;
        Logs.op(ctx, '確認の流れが変わったため、前の段の確認を数えずに確認済みにした', rec.id, U.str(rec.title) + '／' + done.stale.map(Approval.stampLabel).join('・'), rec.facilityId);
      }
      if (pick.finish) Logs.op(ctx, '確認の流れが変わって止まっていた書類を確認済みにした', rec.id, U.str(rec.title), rec.facilityId);
      // 封印・履歴に使う「今の段階・版・回」（確認を足さずに仕上げるときも同じ）
      var at = entry || { stage: Approval.stageOf(rec), version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0 };
      var patch = { approvals: approvals, updatedAt: now, updatedBy: ctx.email };
      if (done.complete) {
        patch.status = 'approved';
        patch.approvedVersion = at.version;
        patch.approvedAt = now;
        patch.approvedBy = done.entries.map(Approval.stampLabel).join('・');
        patch.reopened = '';
      }
      // 確認する人が直して確認した、または、ほかの人（主任・園長など）が直した版の確認が終わった（「自分で直す」で開き直して直し、
      // ほかの確認者が確認したときも）→ 作った人が次に開いたときに知らせる
      var tell = done.complete ? editorsToTell(rec, editors) : [];
      if (edited || tell.length) patch.editedUnseen = true;
      var hist = { version: at.version, cycle: at.cycle };
      if (entry) hist.approval = forHistory(entry);
      History.addStatus(ctx, rec, (entry ? (done.complete ? '確認（完了）' : '確認') : '確認済みにした（確認の段はそろっていたため）') + (at.stage === 'plan' ? '（計画）' : at.stage === 'review' ? '（振り返り）' : ''), rec.status, patch.status || rec.status, hist);
      if (done.complete) {
        // 段階の確認が終わった：封印（spec 1.1-6）を記録の内容に、確認した版（1.1-7）を同じロックの中で残す
        // 「今回直した人」は段の確認が終わったら空に（次に直す・提出するときから数え直す）
        var sealed = sealStage(probe, tx, ctx, at, done.creatorRole, now, { cycleEditors: [] });
        patch.approvedCode = Approval.codeOf(sealed);
        patch.sealState = 'ok';
      }
      tx.saveRecord(patch);
      Logs.op(ctx, '記録の確認', rec.id, rec.title + (p.comment ? '／' + p.comment : ''), rec.facilityId);
      var P = Approval.people_();
      // 直した人の名前（確認した人が自分で直したときは「確認する人が直して確認しました」の文にするので、名前には入れない）
      var names = tell.filter(function (e) { return !(edited && e === ctx.email); }).map(function (e) { return (P.byEmail[e] || {}).name || e; });
      return { rec: clone(rec), complete: done.complete, plan: done, edited: edited, editorNames: names, tell: tell.length > 0 };
    });
    if (res.already) return { already: true };
    var out = {};
    if (res.edited || res.tell) Notify.edited(res.rec, ctx, res.edited ? [] : res.editorNames);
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
      // 直した人（strict）も差し戻せる（確認はできないが、この書類の確認の段の人のまま）
      var plan = Approval.plan(rec, { keepEditors: true });
      if (!Approval.inPlan(plan, ctx.email)) throw new AppError(APPROVAL_TEXT.NOT_APPROVER + (Approval.candidates(rec).join('・') || 'まだ登録されていません'), 'FORBIDDEN');
      checkVersion(p, rec);
      // 差し戻しの理由：記号やスペースだけ（「。。」など）は理由にならない
      if (!Approval.reasonLen(comment)) throw new AppError(APPROVAL_TEXT.RETURN_REASON, 'REASON_REQUIRED');
      var now = U.now();
      var entry = Object.assign({ type: 'return' }, who(ctx), {
        email: ctx.email, at: now, comment: comment, version: Number(rec.version) || 1, cycle: Number(rec.cycle) || 0, stage: Approval.stageOf(rec), step: ''
      });
      History.addStatus(ctx, rec, '差し戻し', rec.status, 'returned', { version: entry.version, cycle: entry.cycle, approval: forHistory(entry) });
      // 差し戻しでは「今回直した人」を消さない：確認する人が書きかえて差し戻し、作った人がそのまま出し直したときに、
      // 自分の書いた文を「修正して確認」なしで確認できてしまうため（直した人の印は、段の確認が終わったときに消す）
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
   * 開き直せる状態か：確認済み、または「計画が確認済み」の週案・月案・行事の振り返りの下書き・差し戻し（計画を直す）
   * body を省くと、確認した版（approvedVersion）があることで計画の確認を見る（一覧など、記録の内容を読まないところ）
   */
  function reopenable(rec, body) {
    if (!rec || rec.deleted) return '';
    if (rec.status === 'approved') return Approval.stageOf(rec) === 'plan' && twoStage(rec) ? 'plan' : 'approved';
    if (twoStage(rec) && Approval.stageOf(rec) === 'review' && (rec.status === 'draft' || rec.status === 'returned')) {
      var live = body === undefined ? Number(rec.approvedVersion) > 0 : !!Approval.planSealOf(body);
      if (live) return 'plan';
    }
    return '';
  }

  /**
   * この人が確認済みの書類を開き直せるか → 選べる直し方 ['creator'] / ['self', 'return'] / []
   *  creator：作った人・クラスの先生が直す（下書きに戻る）。reopenBy=creator のとき（approver でも、作った人が園長・本部・管理者なら）
   *  self：確認する人が自分で直す（再確認待ち）。return：作った人に直してもらう（差し戻し）
   */
  function reopenModes(ctx, rec, body) {
    if (!reopenable(rec, body) || !Access.canView(ctx, rec)) return [];
    var mine = lower(rec.createdBy) === ctx.email;
    // 確認する人として直せる：この書類の確認の段の候補（代理の本部も）・その園の園長。
    // 本部・管理者は、確認の段の候補でなければ「確認する人だけが直せる」書類（reopenBy=approver）で、その園の記録を直せる人だけ
    // （見るだけの本部は、確認済みの書類を開き直せない）
    var oversight = (ctx.role === 'hq' || ctx.role === 'admin') && reopenByOf(rec) === 'approver' && Access.canEdit(ctx, rec);
    var approverLike = !ctx.shared && !mine && (Approval.inPlan(Approval.plan(rec, { keepEditors: true }), ctx.email) ||
      (ctx.role === 'director' && ctx.facilityId === rec.facilityId) || oversight);
    if (approverLike) return ['self', 'return'];
    if (reopenByOf(rec) === 'creator' && Access.canEdit(ctx, rec)) return ['creator'];
    if (mine && ['director', 'hq', 'admin'].indexOf(ctx.role) >= 0) return ['creator'];
    return [];
  }

  /**
   * 確認済みの書類を、理由（4文字以上）を書いて開き直す。確認した版（approvedVersion）は残す。
   * 保管していたPDF・ドキュメントは「前に保管したファイル」（記録の内容の files）へ移す。
   * 計画と振り返りの書類で、計画を直すとき（計画が確認済み・振り返りの下書き）は、計画の段階に戻り、計画の確認（planSeal）を外す
   * （前の計画の確認は「確認した版」に残っている）
   */
  function reopen(p, ctx) {
    var reason = U.str(p.reason).trim();
    warm();
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      var body = tx.body();
      var kind = reopenable(rec, body);
      if (!kind) throw invalid(rec);
      var modes = reopenModes(ctx, rec, body);
      if (!modes.length) throw new AppError(reopenByOf(rec) === 'approver' ? APPROVAL_TEXT.REOPEN_BY_APPROVER : 'この書類を直す権限がありません。', 'FORBIDDEN');
      var mode = U.str(p.mode).trim() || modes[0];
      if (modes.indexOf(mode) < 0) throw new AppError(APPROVAL_TEXT.REOPEN_MODE, 'FORBIDDEN', { modes: modes });
      Approval.assertReason(reason);
      var now = U.now();
      var to = mode === 'self' ? 'recheck' : mode === 'return' ? 'returned' : 'draft';
      var fromVersion = Number(rec.version) || 1;
      var cycle = Number(rec.cycle) || 0;
      var stage = kind === 'plan' ? 'plan' : Approval.stageOf(rec);
      var base = Object.assign({}, who(ctx), { email: ctx.email, at: now, version: fromVersion, cycle: cycle, stage: stage });
      var entry = Object.assign({ type: 'reopen' }, base, { reason: reason, mode: mode, fromVersion: fromVersion });
      var approvals = (rec.approvals || []).concat([entry]);
      if (mode === 'return') approvals.push(Object.assign({ type: 'return' }, base, { comment: reason, step: '' }));
      var patch = { status: to, approvals: approvals, reopened: to, updatedAt: now, updatedBy: ctx.email, sealState: '' };
      if (kind === 'plan' && twoStage(rec)) patch.stage = 'plan';
      // 自分で直す：再確認待ち（新しい提出の回として、確認をやり直す）
      if (mode === 'self') { patch.cycle = cycle + 1; patch.submittedAt = now; }
      var files = jsonList(body && body.files);
      var moved = false;
      [['pdf', rec.pdfUrl], ['doc', rec.docUrl]].forEach(function (x) {
        if (!x[1]) return;
        files.push({ kind: x[0], fileId: fileIdOf(x[1]), url: x[1], version: Number(rec.approvedVersion) || fromVersion, final: x[0] === 'pdf' && rec.status === 'approved', at: now, by: ctx.name });
        patch[x[0] === 'pdf' ? 'pdfUrl' : 'docUrl'] = '';
        moved = true;
      });
      History.addStatus(ctx, rec, kind === 'plan' ? '計画を開き直す' : '確認済みを開き直す', rec.status, to, { version: fromVersion, cycle: patch.cycle || cycle, stage: stage || undefined, approval: forHistory(entry) });
      var bodyPatch = {};
      if (moved) bodyPatch.files = files;
      if (mode === 'self' || mode === 'return') bodyPatch.cycleEditors = [];
      if (kind === 'plan' && Approval.planSealOf(body)) bodyPatch.planSeal = '';
      if (Object.keys(bodyPatch).length) tx.saveBody(bodyPatch);
      tx.saveRecord(patch);
      Logs.op(ctx, kind === 'plan' ? '計画を開き直す' : '確認済みの書類を開き直す', rec.id, rec.title + '（' + { creator: '作った人が直す', self: '自分で直す', 'return': '差し戻す' }[mode] + '：' + reason + '）', rec.facilityId);
      return { rec: clone(rec), mode: mode };
    });
    if (res.mode === 'return') Notify.returned(res.rec, ctx, reason);
    // 自分で直す（再確認待ち）：提出と同じように、確認の段の候補（直した本人を除く）へ「再確認をお願いします」（spec 1.1）
    if (res.mode === 'self') Notify.submitted(res.rec, ctx, null);
    return { record: RecordRead.get({ id: p.id }, ctx) };
  }

  /* ---------- 削除・元に戻す ---------- */

  /**
   * 削除の決まり → { can, reason（理由が要るか） }
   *  確認済み（一度でも確認された）：園長・本部・管理者だけ、理由が要る
   *  確認待ち・再確認待ち：作った人は先に「提出を取り消す」。主任・園長（本部・管理者）は理由を書いて片づけられる
   *  下書き・差し戻し：作った人か、主任・園長など（別保存を作った人でない人が消すときは理由が要る）
   * どれも、この記録を消せる人だけ。消せる人（見られて、作った人か、直せる主任・園長・本部・管理者）は Access.canDelete だけで決める
   * （WS-B。見るだけの本部＝hqEdit なしは消せないし、戻せない）。ここでは、その上に状態ごとの決まりを重ねる。
   * edit（作った人か Access.canEdit）は、断るときの文を選ぶためだけに使う（「見るだけの設定です」か、状態の決まりか）
   */
  function deleteRuleOf(ctx, r) {
    var mine = lower(r.createdBy) === ctx.email;
    var edit = mine || Access.canEdit(ctx, r);
    var base = edit && Access.canDelete(ctx, r);
    if (r.status === 'approved' || Number(r.approvedVersion) > 0) return { can: base && ['director', 'hq', 'admin'].indexOf(ctx.role) >= 0, reason: true, kind: 'approved', edit: edit };
    // 提出中の重なりを片づけられるのは、その園の主任・園長だけ（spec 1.1 の表。本部・管理者・ほかの園の人は消せない）
    var facStaff = (ctx.role === 'leader' || ctx.role === 'director') && U.str(ctx.facilityId) === U.str(r.facilityId) && !ctx.shared;
    if (STATUS_WAITING.indexOf(r.status) >= 0) return { can: !mine && facStaff && base, reason: true, kind: mine ? 'own-waiting' : 'waiting', edit: edit };
    return { can: base, reason: !mine && !!r.conflictOf, kind: 'draft', edit: edit };
  }

  function remove(p, ctx) {
    var reason = U.str(p.reason).trim();
    mutate(p.id, ctx, function (r, tx) {
      live(ctx, r);
      var rule = deleteRuleOf(ctx, r);
      if (rule.kind === 'own-waiting') throw new AppError(APPROVAL_TEXT.DELETE_SUBMITTED, 'INVALID_STATE', { status: r.status });
      Auth.assert(rule.can, !rule.edit ? APPROVAL_TEXT.DELETE_NO_EDIT : rule.kind === 'approved' ? APPROVAL_TEXT.DELETE_APPROVED : rule.kind === 'waiting' ? APPROVAL_TEXT.DELETE_WAITING : '削除できるのは作成した人か、主任・園長です。');
      if (rule.reason) Approval.assertReason(reason);
      var now = U.now();
      History.add(ctx, 'records', r.id, r.facilityId, '削除', { deleted: false }, { deleted: true, deleteReason: reason }, reason ? ['deleted', 'deleteReason'] : ['deleted']);
      tx.saveRecord({ deleted: true, deleteReason: reason, updatedAt: now, updatedBy: ctx.email });
      Logs.op(ctx, '記録を削除', r.id, r.title + (reason ? '（理由：' + reason + '）' : ''), r.facilityId);
    });
    return true;
  }

  /**
   * 削除した記録を戻せるか：消すときと同じ決まり（deleteRuleOf）。
   *  確認済み（一度でも確認された）：園長・本部・管理者だけ（園長が監査の理由で消した重なりを、保育者・主任が戻さないように）
   *  確認待ち・再確認待ち：その園の主任・園長だけ（重なりの片づけを戻す）
   *  下書き・差し戻し：作った人か、主任・園長など
   */
  function restoreRuleOf(ctx, r) {
    var rule = deleteRuleOf(ctx, r);
    return { can: rule.can, kind: rule.kind, edit: rule.edit };
  }

  /** 削除した記録を戻す（状態と版はそのまま。確認済みなら確認済みのまま） */
  function undelete(p, ctx) {
    mutate(p.id, ctx, function (r, tx) {
      Access.assertView(ctx, r);
      var rule = restoreRuleOf(ctx, r);
      Auth.assert(rule.can, !rule.edit ? APPROVAL_TEXT.RESTORE_NO_EDIT : rule.kind === 'approved' ? APPROVAL_TEXT.RESTORE_APPROVED : rule.kind === 'draft' ? '元に戻せるのは作成した人か、主任・園長です。' : APPROVAL_TEXT.RESTORE_WAITING);
      if (!r.deleted) return;
      // WS-E：削除していたあいだに、同じクラス・日の書類がほかに作られていたら戻さない（SLOT_TAKEN で何も書かない。spec 5.6）
      var slot = RecordSave.slotFor(r, Object.assign({}, r, { deleted: false }), tx.content(), ctx, 'undelete');
      History.add(ctx, 'records', r.id, r.facilityId, '復元', { deleted: true }, { deleted: false }, ['deleted']);
      tx.saveRecord({ deleted: false, slotKey: slot, updatedAt: U.now(), updatedBy: ctx.email });
      Logs.op(ctx, '削除した記録を復元', r.id, r.title + (r.deleteReason ? '（削除の理由だったこと：' + U.str(r.deleteReason) + '）' : ''), r.facilityId);
    });
    return RecordRead.get({ id: p.id }, ctx);
  }

  /** 選んだ項目だけ元に戻す（確認済みは REOPEN_REQUIRED。確認待ちは状態のまま版が上がる） */
  function restoreFields(entry, keys, ctx) {
    warm();
    var waitAfter = null;
    var report = mutate(entry.entityId, ctx, function (r, tx) {
      Access.assertView(ctx, r);
      Auth.assert(Access.canEdit(ctx, r), 'この記録を元に戻す権限がありません。');
      if (r.status === 'approved' && !(twoStage(r) && Approval.stageOf(r) === 'plan')) throw reopenRequired(r);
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
      Object.assign(patch, contentGate(r, tx.body(), oldContent, content, patch, tpl));
      var after = RecordSave.flatten(Object.assign({}, r, patch), content);
      var changed = History.diff(before, after);
      if (!changed.length) return null;
      var oldLevel = U.str(oldContent.level);
      // WS-E：大きさの上限（約4万5千字）を、保存と同じく書く前に確かめる（長い項目を戻して上限をこえると、どの項目かを言う。統合のときの見直し）
      RecordSave.sizeCheck(content, tpl, Object.assign({}, r, patch));
      // WS-E：書類の枠を決め直す（ほかの元の記録がある枠なら SLOT_TAKEN で何も書かない。spec 5.6）
      patch.slotKey = RecordSave.slotFor(r, Object.assign({}, r, patch), content, ctx, 'restore');
      waitAfter = writeBody(r, tx, ctx, { action: '復元', before: before, after: after, changed: changed, meta: patch, content: content, tpl: tpl }).waitAfter || null;
      Logs.op(ctx, '記録の項目を元に戻す', r.id, r.title + '：' + changed.map(function (k) { return RecordSave.labelOf(k, tpl); }).join('、'), r.facilityId);
      // ヒヤリハット：けがの程度を「受診が必要なけが」に戻した
      return firstReportDue(r, tx, oldLevel);
    });
    var sent = report ? Notify.firstReport(report.rec, ctx, report.level, report.occurredAt) : null;
    var waitTold = tellWaiting(waitAfter, ctx);
    var out = RecordRead.get({ id: entry.entityId }, ctx);
    if (sent !== null) out.firstReport = reportOut(sent);
    return waitOut(out, waitTold);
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
    var kind = U.str(p && p.kind);
    if (kind === 'coverage') return { facilities: Approval.coverageFor(ctx) };
    var seen = Access.filter(ctx, Db.all('records'));
    if (kind === 'edited' || kind === 'integrity' || kind === 'noApprover') return marked(kind, ctx, seen);
    var rows = Approval.reviewable(ctx, seen);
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
        // 2行の下書き：その書類の中心の項目（日誌なら子どもの姿）。前の版の記録など pv がないときは概要
        o.preview = U.truncate(U.str((r.facets || {}).pv) || U.str(r.summary), 90);
        o.openChecks = Number(r.openChecks) || 0;
        o.pendingCount = Number(r.pendingCount) || 0;
        return o;
      })
    };
  }

  /**
   * ホームのお知らせから開く一覧（records.review { kind }）。記録の内容は読まない
   *  edited：確認する人が直して確認した自分の書類（まだ開いていないもの）
   *  integrity：確認したあとに、アプリの外で内容が変わった書類（管理者だけ）
   *  noApprover：確認待ちのまま、確認できる人がいない書類（管理者だけ。直した人は確認できない設定で、ただ1人の確認する人が直した など。
   *    noApproverWhy：'edited'（確認する人が直したため）/ 'none'。見直し2・G1）
   */
  function marked(kind, ctx, seen) {
    if ((kind === 'integrity' || kind === 'noApprover') && !(ctx.can && ctx.can.settings)) throw new AppError('この一覧を見るのは管理者です。', 'FORBIDDEN');
    var rows = seen.filter(function (r) {
      if (r.deleted) return false;
      if (kind === 'noApprover') return stuck(r);
      return kind === 'edited' ? U.bool(r.editedUnseen) && lower(r.createdBy) === ctx.email : U.str(r.sealState) === 'changed';
    });
    rows.sort(function (a, b) { var x = U.str(a.updatedAt), y = U.str(b.updatedAt); return x < y ? 1 : x > y ? -1 : 0; });
    return { kind: kind, items: rows.slice(0, 200).map(function (r) {
      var o = RecordRead.slim(r);
      if (kind === 'noApprover') o.noApproverWhy = Approval.noApproverWhy(r);
      return o;
    }) };
  }

  /** 確認待ちのまま、確認できる人がいない書類か（記録の行だけで決める。記録の内容は読まない） */
  function stuck(r) {
    return !r.deleted && STATUS_WAITING.indexOf(r.status) >= 0 && Approval.plan(r).noApprover;
  }

  /**
   * ホームの件数のうち、確認のもの（確認待ちの数は一覧と同じ決まり・直された自分の書類の数・管理者には封印の合わない書類の数）と、
   * 不在のあいだの代わりのお知らせ（delegations：「12/3〜12/5 は 主任 美香さんが園長の確認を代わりにします」）
   */
  function countsApproval(ctx, rows) {
    Approval.expireAwayDaily();
    var res = { review: Approval.reviewable(ctx, rows).length, edited: 0, delegations: Approval.delegations(ctx) };
    var admin = !!(ctx.can && ctx.can.settings);
    if (admin) { res.integrity = 0; res.noApprover = 0; }
    rows.forEach(function (r) {
      if (r.deleted) return;
      if (U.bool(r.editedUnseen) && lower(r.createdBy) === ctx.email) res.edited++;
      // 管理者のホームのお知らせ「確認したあとに、アプリの外で内容が変わった書類があります（n件）」
      if (admin && U.str(r.sealState) === 'changed') res.integrity++;
      // 管理者のホームのお知らせ「確認する人がいない確認待ちの書類があります（n件）」（見直し2・G1）
      if (admin && stuck(r)) res.noApprover++;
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
      var recPatch = {};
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
        // version・path・before・after：この版のまま古い画面から保存されたとき、書きかえた「確認中」を消さないため（writeContent の keepMarkerFixes）
        checks.push({ id: U.id('C'), text: m.note || t.label, field: t.key, label: t.label, source: 'pending', reason: reason, at: now, by: ctx.name, done: false,
          version: Number(rec.version) || 1, path: t.key, before: t.text, after: text });
        tx.saveBody({ content: content, contentHash: hashOf(content), checks: checks });
        // 一覧の短い説明・確認待ちの一覧の2行（facets.pv）も、書きかえた文に合わせる（下の件数と一緒に書く）
        recPatch.summary = RecordSave.summaryOf(tpl.fields, content);
        recPatch.facets = withPreview(rec.facets, rec, tpl, content);
        recPatch.contentBy = ctx.email;
        recPatch.contentAt = now;
        recPatch.updatedBy = ctx.email;
        recPatch.updatedAt = now;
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
      tx.saveRecord(Object.assign(recPatch, { openChecks: cnt.openChecks, pendingCount: cnt.pendingCount }));
      Logs.op(ctx, action === 'done' ? '確かめた' : '確認中として残す', rec.id, rec.title, rec.facilityId);
    });
    var out = RecordRead.get({ id: p.id }, ctx);
    return { checks: out.checks, readiness: out.readiness, pending: out.pending, record: out };
  }

  /**
   * ヒヤリハットの第一報を園長・主任に知らせる（records.alert）。作った人か、直せる人。下書き・差し戻しのときだけ
   * （提出したあとは、確認する人に提出のお知らせが届く。画面も下書き・差し戻しのときだけボタンを出す）。
   * 同じけがの程度の第一報は1回だけ（程度が変わったら、また送れる）→ { sent, recipients, already, failed }
   */
  function alert(p, ctx) {
    var res = mutate(p.id, ctx, function (rec, tx) {
      live(ctx, rec);
      if (rec.docType !== 'incident') throw new AppError(APPROVAL_TEXT.ALERT_TYPE, 'INVALID_STATE');
      if (rec.status !== 'draft' && rec.status !== 'returned') throw new AppError(APPROVAL_TEXT.ALERT_STATE, 'INVALID_STATE', { status: rec.status });
      Auth.assert(lower(rec.createdBy) === ctx.email || Access.canEdit(ctx, rec), 'この記録の第一報を送る権限がありません。');
      var c = tx.content();
      if (!U.str(rec.escalatedAt)) tx.saveRecord({ escalatedAt: U.now() });
      Logs.op(ctx, 'ヒヤリハットの第一報', rec.id, rec.title + '（' + U.str(c.level) + '）', rec.facilityId);
      return { rec: clone(rec), level: U.str(c.level), occurredAt: U.str(c.occurredAt) };
    });
    return reportOut(Notify.firstReport(res.rec, ctx, res.level, res.occurredAt));
  }

  /**
   * 確認した版（その版の内容と確認印）を開く（records.version）。「確認した版」の行の封印（rowSeal）を確かめる。
   * 版を省くと、最後に確認した版。→ { version, stage, at, code, integrity, content, template, approvers, meta, band, record（印刷・書き出しにそのまま渡せる形） }
   */
  function version(p, ctx) {
    var cur = RecordRead.get({ id: p.id }, ctx);
    if (cur.deleted) throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
    var v = Number(p.version) || Number(cur.approvedVersion) || 0;
    var row = v ? Approval.snapshotFor(cur.id, v) : null;
    if (!row) throw new AppError(APPROVAL_TEXT.NO_VERSION, 'NOT_FOUND');
    var integ = Approval.verifyRow(row);
    if (integ !== 'ok') snapChanged(ctx, cur, v, row);
    var ok = integ === 'ok';
    var meta = row.meta || {};
    var entries = ok ? (row.approvers || []) : [];
    var info = { creatorRole: meta.creatorRole, creatorName: U.str(meta.createdByName), writerName: U.str(meta.writerName), classId: meta.classId, sent: true, at: U.str(meta.submittedAt) };
    var code = ok ? Approval.codeOf(row.seal) : '';
    var nowFinal = cur.stamps && cur.stamps.final && Number(cur.version) === v;
    var band = nowFinal ? '' : '版' + v + '（確認済み）・いまの版は' + (cur.status === 'approved' ? '版' + cur.version : '訂正中');
    var fields = row.template && row.template.fields ? row.template.fields : cur.template.fields;
    var template = Object.assign({}, cur.template, { fields: fields });
    var reopenText = meta.reopenReason ? '（版' + meta.reopenFrom + 'を訂正：' + meta.reopenReason + '）' : '';
    var stamps = {
      final: ok, code: code, version: v, stage: U.str(row.stage), items: entries, cells: Approval.cellsOf(entries, info), rows: [],
      footer: ok ? '版' + v + reopenText + '・確認コード ' + code : '確認した版の行が書きかえられています（確認印は出していません）',
      watermark: ok ? '' : '確認前', band: band, parents: (DOC_TYPES[cur.docType] || {}).audience === 'parents', note: ''
    };
    if ((DOC_TYPES[cur.docType] || {}).stages) {
      stamps.rows = [{ stage: U.str(row.stage), label: row.stage === 'plan' ? '計画の確認' : '振り返りの確認', done: ok, cells: stamps.cells }];
    }
    var record = {
      id: cur.id, facilityId: cur.facilityId, classId: meta.classId || cur.classId, docType: cur.docType, templateId: cur.templateId,
      title: meta.title || cur.title, date: meta.date || cur.date, createdByName: meta.createdByName || cur.createdByName, writerName: meta.writerName || '',
      // 確認したときの「直し：」の名前（前の版で残した確認した版の行にはない → 空）
      writerFix: meta.writerName && Array.isArray(meta.writerFix) ? meta.writerFix.slice(0, 3) : [],
      status: 'approved', version: v, approvedVersion: v, stage: U.str(row.stage), content: RecordSave.alignContent(template, row.content || {}), template: template,
      orphans: Approval.orphanFields(template, row.content || {}, cur.docType), stamps: stamps, versionView: true, integrity: ok ? 'ok' : 'changed-outside',
      submittedAt: U.str(meta.submittedAt), currentVersion: Number(cur.version) || 1
    };
    Logs.op(ctx, '確認した版を開く', cur.id, U.str(cur.title) + '（版' + v + '）', cur.facilityId);
    return {
      id: cur.id, version: v, stage: U.str(row.stage), at: U.str(row.at), code: code, integrity: ok ? 'ok' : 'changed-outside',
      content: row.content || {}, template: template, approvers: entries, meta: meta, band: band, record: record
    };
  }

  /** 確認した版の行がアプリの外で書きかえられていた：操作記録に（1日1回） */
  function snapChanged(ctx, cur, v, row) {
    var key = 'hoiku-snap:' + row.id + ':' + U.today(), cache = null, seen = false;
    try { cache = CacheService.getScriptCache(); seen = !!cache.get(key); } catch (e) { seen = false; }
    if (seen) return;
    Logs.op(ctx, '確認した版の行がアプリの外で変わっていた', cur.id, U.str(cur.title) + '（版' + v + '）', cur.facilityId);
    try { if (cache) cache.put(key, '1', 21600); } catch (e2) { /* 重なってもよい */ }
  }

  /** 必須なのに空の項目のラベル（今までの形） */
  function missingRequired(fields, content) {
    return Approval.missingRequired({}, content || {}, { fields: fields || [] }).map(function (f) { return f.label; });
  }

  return {
    mutate: mutate, inMutate: inMutate, save: save, saveExisting: saveExisting, writeContent: writeContent, setStatus: setStatus, reopen: reopen,
    remove: remove, undelete: undelete, restoreFields: restoreFields, applyCopy: applyCopy, review: review,
    decorate: decorate, countsApproval: countsApproval, check: check, alert: alert, version: version,
    missingRequired: missingRequired, reopenModes: reopenModes, contentStamp: contentStamp, hashOf: hashOf, restoreRuleOf: restoreRuleOf
  };
})();

var GS_V_RecordLife = '6.0.0';
