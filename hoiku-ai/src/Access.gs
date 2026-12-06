/**
 * ほいくAI — だれがどの記録を見られるか・直せるか・作れるか（決まりはこのファイルに1つだけ。spec 1.2）
 *
 * 記録を読むところは、すべて Access.canView / assertView / filter を通します（dev/tools/static-checks.js が確かめます）。
 * 見られない記録は「ない」のと同じに扱い、IDを指定されても NOT_FOUND を返します（あるかどうかを探られないように）。
 * 役割での断り（保育者が設定を開く・担当していない園など）は、今までどおり FORBIDDEN です。
 *
 * 記録が見られるのは、記録の園が ctx.readFacilities に入っていて、次のどれかのとき：
 *  1. 主任・園長（自分の園）                 2. 本部・管理者で、記録を扱う範囲の園
 *  3. 設定 staffView が facility             4. 書類の種類が「園全体の書類」（view: facility）
 *  5. 自分で作った記録                       6. 担当クラス（* はすべてのクラス）の記録
 *  7. 前に担当したクラス（pastClasses）の、担当していた期間（from〜until。from のない前からの分は until まで）の記録
 *  8. 進級：記録のクラスの進級先に自分のクラスがあり、記録の日付が前の年度
 *  9. 別保存で、元の記録が見られるもの
 * 本部の書類（facilityId: ALL）は、本部を範囲に持つ本部・管理者、どの園の主任・園長、保育者はお知らせ（notice）だけ。
 * ほかのファイルの関数は、呼ばれたときに参照します。
 */
var Access = {

  /**
   * 自分で作った記録か（メールアドレスは大文字・小文字をくらべない。v5 の行には大文字のまじったアドレスがあるため。
   * RecordLife・Approval と同じくらべ方）
   */
  mine_: function (ctx, rec) {
    return !!ctx && !!rec && !!ctx.email && U.str(rec.createdBy).trim().toLowerCase() === U.str(ctx.email).trim().toLowerCase();
  },
  /** 本部の書類にできる種類（園長会・法人研修＝会議・研修の記録、法人全体のお知らせ、その他の書類） */
  CORP_TYPES: ['minutes', 'notice', 'custom'],

  /** 本部の方が園の記録を直せないときの文（spec 1.2） */
  HQ_READONLY: '本部の方は、園の記録は見ることだけできます（設定で変えられます）',

  /** 保育者が見られる記録の範囲（設定 staffView）：class（担当クラスの書類と園全体の書類）/ facility（園のすべての記録） */
  staffView: function () {
    return U.str(Settings.get('staffView')).trim() === 'facility' ? 'facility' : 'class';
  },

  /** 本部・経営の人が園の記録を直せるか（設定 hqEdit） */
  hqEdit: function () {
    return Settings.bool('hqEdit');
  },

  /** 記録を読める園（本部の書類の場所 ALL を含むことがある） */
  readFacilities: function (ctx) {
    return (ctx && (ctx.readFacilities || ctx.facilities)) || [];
  },

  /** 記録を扱う範囲（作る・直す園。本部の書類を扱える人は ALL を含む） */
  recordScope: function (ctx) {
    return (ctx && (ctx.recordScope || ctx.facilities)) || [];
  },

  /** 書類の見られる範囲（class＝担当クラスの書類 / facility＝園全体の書類）。独自の書式（custom）だけ、書式の view で変えられる */
  typeView: function (docType, template) {
    if (docType === 'custom' && template && (template.view === 'class' || template.view === 'facility')) return template.view;
    return (DOC_TYPES[docType] || {}).view || 'facility';
  },

  /**
   * 見られるかを判定する道具。一覧では1回だけ作り、クラス・書式・設定を何度も読まないようにする。
   * rows：一覧のすべての記録（別保存の元を探すのに使う。なくてもよい）
   */
  viewer: function (ctx, rows) {
    ctx = ctx || {};
    var read = Access.readFacilities(ctx);
    var role = ctx.role;
    var scope = Access.recordScope(ctx);
    var classIds = ctx.classIds || [];
    var anyClass = classIds.indexOf('*') >= 0;
    var past = (ctx.pastClasses || []).filter(function (pc) { return pc && pc.classId && pc.until; });
    var staffAll = null, promo = null, tpls = null, fy = null, byId = null;

    function staffSeesAll() {
      if (staffAll === null) staffAll = Access.staffView() === 'facility';
      return staffAll;
    }
    /** 記録のクラスの進級先に、自分のクラスがあるか */
    function promotes(classId) {
      if (!promo) {
        promo = {};
        if (classIds.length) {
          Db.all('classes').forEach(function (c) {
            if (U.list(c.promotesTo).some(function (t) { return classIds.indexOf(t) >= 0; })) promo[c.id] = true;
          });
        }
      }
      return !!promo[classId];
    }
    function viewOf(rec) {
      if (rec.docType !== 'custom' || !rec.templateId) return Access.typeView(rec.docType, null);
      if (!tpls) { tpls = {}; Db.all('templates').forEach(function (t) { tpls[t.id] = t; }); }
      return Access.typeView(rec.docType, tpls[rec.templateId] || null);
    }
    /** 前の年度（4月はじまり。今日から見て）か */
    function lastFiscalYear(date) {
      if (!fy) {
        var y = U.fiscalYear(U.today()) - 1;
        fy = { from: y + '-04-01', to: (y + 1) + '-03-31' };
      }
      return date >= fy.from && date <= fy.to;
    }
    function original(rec) {
      if (byId === null) {
        byId = {};
        (rows || []).forEach(function (r) { if (r && r.id) byId[r.id] = r; });
      }
      if (byId[rec.conflictOf] === undefined) byId[rec.conflictOf] = Db.get('records', rec.conflictOf) || null;
      return byId[rec.conflictOf];
    }
    /**
     * 見られる理由（見られなければ ''）。上の 1〜9 の決まりを、この順に確かめる。
     * 理由の名前は「この人に見える範囲」（preview）の札にそのまま出す
     */
    function why(rec, depth) {
      if (!rec || !rec.facilityId || read.indexOf(rec.facilityId) < 0) return '';
      if (rec.facilityId === 'ALL') {
        // 本部の書類：本部を範囲に持つ本部・管理者（read に ALL がある）、園の主任・園長。保育者はお知らせだけ
        if (role === 'hq' || role === 'admin') return scope.indexOf('ALL') >= 0 ? '本部の書類' : '';
        if (role === 'leader' || role === 'director') return '本部の書類';
        if (rec.docType === 'notice') return '本部のお知らせ';
        return Access.mine_(ctx, rec) ? '自分で作った' : '';
      }
      if (role === 'leader' || role === 'director') return '自分の園';   // 1
      if (role !== 'staff') return '担当する園';                         // 2：本部・管理者は範囲の園（read＝範囲）
      if (staffSeesAll()) return '園のすべての記録（設定）';            // 3
      if (viewOf(rec) === 'facility') return '園全体の書類';            // 4
      // 札は、自分で作った（5）より、クラスの決まり（6〜8）を先に出す（担当クラスの記録を「自分で作った」と出さないように。見られるかは同じ）
      var cid = U.str(rec.classId);
      var date = U.str(rec.date);
      if (cid) {
        if (anyClass) return 'すべてのクラス';                          // 6
        if (classIds.indexOf(cid) >= 0) return '担当クラス';
        var pc = date ? past.filter(function (x) {                       // 7
          if (date > U.str(x.until) || (x.from && date < U.str(x.from))) return false;
          if (x.classId === '*') return !x.facilityId || x.facilityId === rec.facilityId;
          return x.classId === cid;
        })[0] : null;
        if (pc) return '前のクラス（' + U.md(pc.until) + 'まで）';
        if (date && lastFiscalYear(date) && promotes(cid)) return '進級（前の年度）';  // 8
      }
      if (Access.mine_(ctx, rec)) return '自分で作った';           // 5
      if (rec.conflictOf && !depth) {                // 9
        var o = original(rec);
        return !!o && o.facilityId === rec.facilityId && why(o, 1) ? '別保存（元の記録が見られる）' : '';
      }
      return '';
    }
    return { can: function (rec) { return !!why(rec, 0); }, why: function (rec) { return why(rec, 0); } };
  },

  /** 記録を見られるか */
  canView: function (ctx, rec) {
    return !!rec && Access.viewer(ctx).can(rec);
  },

  /** 見られなければ「見つからない」と同じエラーにする（ないときも同じ答え。あるのに見られないときだけ、操作記録に残す） */
  assertView: function (ctx, rec) {
    if (!rec || !Access.canView(ctx, rec)) {
      if (rec) Access.noteHidden(ctx, rec);
      throw new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND');
    }
    return rec;
  },

  /**
   * 見られない記録をIDで開こうとしたことを、操作記録に残す（spec 6.4.6）。同じ人は10分に1回だけ
   * （たくさん試されても記録があふれないように）。答えは「ない」ときと同じなので、画面には何も変わらない
   */
  noteHidden: function (ctx, rec) {
    try {
      var cache = CacheService.getScriptCache();
      var key = 'hidden-open:' + U.str(ctx && ctx.email);
      if (cache.get(key)) return;
      cache.put(key, '1', 600);
      Logs.op(ctx, '見られない記録を開こうとした', rec.id, '見つからないと答えました（同じ人は10分に1回だけ記録）', ctx && ctx.facilityId);
    } catch (e) { /* 記録できなくても答えは同じ */ }
  },

  /** 一覧から、見られる記録だけを残す（クラス・書式・設定は1回だけ読む） */
  filter: function (ctx, rows) {
    var v = Access.viewer(ctx, rows);
    return (rows || []).filter(function (r) { return v.can(r); });
  },

  /** 見られる記録を直せないときの理由（直せるなら null） */
  editRefusal: function (ctx, rec) {
    var role = ctx.role;
    if (rec.facilityId === 'ALL') {
      if ((role === 'hq' || role === 'admin') && Access.recordScope(ctx).indexOf('ALL') >= 0) return null;
      return new AppError('本部の書類を直せるのは、本部・管理者です。', 'FORBIDDEN');
    }
    if (role === 'hq' && !Access.hqEdit()) return new AppError(Access.HQ_READONLY, 'FORBIDDEN');
    if (Access.mine_(ctx, rec)) return null;
    if (role !== 'staff') return null;   // 主任・園長・本部（hqEdit）・管理者は、範囲の記録を直せる
    var cid = U.str(rec.classId);
    var ids = ctx.classIds || [];
    if (cid && (ids.indexOf('*') >= 0 || ids.indexOf(cid) >= 0)) return null;
    return new AppError('この記録を書き換える権限がありません。', 'FORBIDDEN');
  },

  /** 記録を書き換えられるか */
  canEdit: function (ctx, rec) {
    if (!rec || !Access.canView(ctx, rec)) return false;
    return !Access.editRefusal(ctx, rec);
  },

  /** 書き換えられなければ断る（見られなければ NOT_FOUND、見られて直せなければ FORBIDDEN と理由） */
  assertEdit: function (ctx, rec) {
    Access.assertView(ctx, rec);
    var err = Access.editRefusal(ctx, rec);
    if (err) throw err;
    return rec;
  },

  /** 削除・削除したものの復元ができるか（作った人、または直せる主任・園長・本部・管理者） */
  canDelete: function (ctx, rec) {
    if (!rec || !Access.canView(ctx, rec)) return false;
    if (Access.mine_(ctx, rec)) return true;
    return !!(ctx.can && ctx.can.editOthers) && !Access.editRefusal(ctx, rec);
  },

  /** 担当クラスの決まり（保育者が「担当クラスの書類」を作る・クラスを変えるとき） */
  classRefusal: function (ctx, docType, classId, template) {
    if (ctx.role !== 'staff' || Access.typeView(docType, template) !== 'class') return null;
    var ids = ctx.classIds || [];
    if (classId && (ids.indexOf('*') >= 0 || ids.indexOf(classId) >= 0)) return null;
    // 担当クラスのない保育者（看護師・栄養士・事務）は、園全体の書類だけ作れる
    return new AppError(ERROR_TEXT.CLASS_NOT_MINE, 'CLASS_NOT_MINE');
  },

  /** 新しく作れないときの理由（作れるなら null）。template は使う書式（独自の書式の view を見る） */
  createRefusal: function (ctx, facilityId, docType, classId, template) {
    var role = ctx.role;
    var scope = Access.recordScope(ctx);
    if (facilityId === 'ALL') {
      if (!((role === 'hq' || role === 'admin') && scope.indexOf('ALL') >= 0)) return new AppError('本部の書類を作れるのは、本部・管理者です。', 'FORBIDDEN');
      if (Access.CORP_TYPES.indexOf(docType) < 0) return new AppError('本部の書類にできるのは、会議・研修の記録、お知らせ、その他の書類です。', 'FORBIDDEN');
      return null;   // 本部の書類は hqEdit に関係なく作れる
    }
    if (!facilityId || scope.indexOf(facilityId) < 0) return new AppError('この園の情報を扱う権限がありません。', 'FORBIDDEN');
    if (role === 'hq' && !Access.hqEdit()) return new AppError(Access.HQ_READONLY, 'FORBIDDEN');
    return Access.classRefusal(ctx, docType, classId, template);
  },

  /** 新しく作れるか（園・書類の種類・クラス） */
  canCreate: function (ctx, facilityId, docType, classId, template) {
    return !Access.createRefusal(ctx, facilityId, docType, classId, template);
  },

  /**
   * 保存の決まり（RecordSave.prepare が呼ぶ）。existing がなければ新しく作るときの決まり（createRefusal）。
   * existing があるとき（直す・別保存）は、保育者がクラスを変えるとき・書類の種類や書式が変わって「担当クラスの書類」になるときに、
   * 担当クラスの決まりを見る（園全体の書類としてほかのクラスで作り、あとで日誌に変える抜け道をふさぐ）。直せるかは呼ぶ側が canEdit で確かめる
   */
  assertSave: function (ctx, existing, facilityId, docType, classId, template) {
    var err = null;
    if (!existing) err = Access.createRefusal(ctx, facilityId, docType, classId, template);
    else if (U.str(classId) !== U.str(existing.classId) || docType !== existing.docType ||
      (Access.typeView(docType, template) === 'class' && Access.recordView(existing) !== 'class')) {
      err = Access.classRefusal(ctx, docType, classId, template);
    }
    if (err) throw err;
  },

  /** 記録の見られる範囲（class / facility）。独自の書式は、その書式の view */
  recordView: function (rec) {
    if (!rec) return 'facility';
    if (rec.docType !== 'custom' || !rec.templateId) return Access.typeView(rec.docType, null);
    var t = Db.all('templates').filter(function (x) { return x.id === rec.templateId; })[0] || null;
    return Access.typeView(rec.docType, t);
  },

  /**
   * 同じ日の書類がもうあったとき（sameDay の別保存。WS-E が呼ぶ）に画面へ返す情報。
   * 元の記録が見られなければ、タイトルや作った人は出さず { reason } だけにする（spec 1.2）
   */
  trimConflict: function (ctx, original, payload) {
    if (original && Access.canView(ctx, original)) return payload;
    return { reason: (payload && payload.reason) || 'sameDay' };
  },

  /**
   * 画面に渡す「扱える範囲」（boot.user.access）。書類をつくる入口（WS-D）がカードを灰色にするのに使う。
   *  writeFacilities：園の書類を作れる園 / corpTypes：本部の書類にできる種類（作れないときは []）/ hqReadOnly：本部で、園の記録は見るだけ
   *  classIds：担当クラス（保育者だけ。* はすべて）/ noClass：担当クラスのない保育者 / noScope：記録を扱う範囲がない（IT担当の管理者など）
   */
  summary: function (ctx) {
    var scope = Access.recordScope(ctx);
    var facs = scope.filter(function (id) { return id !== 'ALL'; });
    var hqRO = ctx.role === 'hq' && !Access.hqEdit();
    return {
      recordScope: scope.slice(),
      readFacilities: Access.readFacilities(ctx).slice(),
      writeFacilities: hqRO ? [] : facs,
      corpTypes: (ctx.role === 'hq' || ctx.role === 'admin') && scope.indexOf('ALL') >= 0 ? Access.CORP_TYPES.slice() : [],
      hqReadOnly: hqRO,
      classIds: ctx.role === 'staff' ? (ctx.classIds || []).slice() : ['*'],
      noClass: ctx.role === 'staff' && !(ctx.classIds || []).length,
      noScope: !scope.length,
      staffView: Access.staffView()
    };
  },

  /**
   * v6 への更新：職員1人分（spec 2.7-3）。Setup.migrateV6 がロックの中で1行ずつ呼ぶ（Setup.rowStep の説明を見てください）。
   *  - 担当範囲が空欄の管理者 → *（前の版では、管理者はすべての園の記録を見られたため。v6 では空欄は「なし」）
   *    v6 の画面で「担当する園なし」にした管理者は「なし」と書くので、もう一度更新しても広がらない（Master.saveUser）
   *  - 主任・保育者の「利用記録を確認できる」を外す（操作記録と、管理者へのお知らせ auditorCleared）
   *  - 本部の人で、所属する園が担当する園に入っていない人：担当する園は変えない（v6 の決め：本部は担当する園だけ）が、
   *    前の版では所属する園も見られたので、操作記録と管理者へのお知らせ（hqScope）で知らせる（見直し1・G2）
   * → 職員の行に書く patch か null。何回動かしても同じ結果
   */
  migrate: function (user, tx) {
    var role = Auth.roleKey(user.role);
    var patch = {};
    if (role === 'admin' && !U.str(user.scope).trim()) patch.scope = '*';
    var aud = U.bool(user.auditor);
    if ((role === 'leader' || role === 'staff') && (aud || U.str(user.auditScope).trim())) {
      patch.auditor = false;
      patch.auditScope = '';
      if (aud) {
        var label = U.str(user.name || user.email) + '（' + ROLE_DEFS[role].label + '）';
        try { Logs.op(tx && tx.ctx, '利用記録の確認を外す（v6への更新：主任・保育者には任せない）', user.email, label); } catch (e) { /* 記録できなくても続ける */ }
        var b = Setup.banners().auditorCleared || {};
        var names = Array.isArray(b.names) ? b.names.slice() : [];
        if (names.indexOf(label) < 0) {
          names.push(label);
          var put = { at: U.now(), names: names };
          if (tx && tx.banner) tx.banner('auditorCleared', put); else Setup.banner('auditorCleared', put);
        }
      }
    }
    if (role === 'hq' && Access.hqOwnOutside(user)) {
      var hl = U.str(user.name || user.email);
      var hb = Setup.banners().hqScope || {};
      var emails = Array.isArray(hb.emails) ? hb.emails.slice() : [];
      var em = U.str(user.email).trim().toLowerCase();
      if (emails.indexOf(em) < 0) {
        try { Logs.op(tx && tx.ctx, '本部の人の担当する園を確かめる（v6への更新：所属する園だけでは見られなくなる）', user.email, hl + '：所属する園 ' + user.facilityId + '・担当する園 ' + (U.str(user.scope).trim() || 'なし')); } catch (e2) { /* 記録できなくても続ける */ }
        emails.push(em);
        var hput = { at: U.now(), emails: emails };
        if (tx && tx.banner) tx.banner('hqScope', hput); else Setup.banner('hqScope', hput);
      }
    }
    return Object.keys(patch).length ? patch : null;
  },

  /**
   * 本部の人で、所属する園（利用中の園）が担当する園（記録を扱う範囲）に入っていないか。前の版（v5）では所属する園も見て管理できたが、
   * v6 は担当する園だけ（統合のときの決め）。止めた人・削除した人はのぞく
   */
  hqOwnOutside: function (u) {
    if (!u || U.bool(u.deleted) || Auth.roleKey(u.role) !== 'hq' || Auth.statusKey(u.status) !== 'active') return false;
    var fid = U.str(u.facilityId).trim();
    var all = Auth.activeFacilityIds();
    if (!fid || all.indexOf(fid) < 0) return false;
    return Auth.parseRecordScope(u.scope, all).indexOf(fid) < 0;
  },

  /**
   * 「この人に見える範囲」（access.preview。spec 1.2・V7）。管理者はだれでも、園長は自分の園の保育者・主任だけ。確かめたことは操作記録に残す。
   * ログインしたときと同じ Auth.build と、同じ Access の関数で数える（records.list と同じ数になる）。
   * → { user, rows: [{ facilityId, facilityName, docType, docLabel, classId, className, view, edit, approve, reasons: [見られる理由] }], total, hidden: [最大3件] }
   *   hidden は、確かめている人（自分）に見えて、その人には見えない記録の例（自分の範囲の園の中から）
   */
  preview: function (p, ctx) {
    var email = U.str(p.email).trim().toLowerCase();
    var isAdmin = ctx.role === 'admin';
    Auth.assert(isAdmin || ctx.role === 'director', '見える範囲を確かめられるのは、管理者と園長（自分の園の職員）です。');
    var u = email ? Db.get('users', email) : null;
    if (!isAdmin) {
      // 園長：自分の園の保育者・主任だけ（ほかの園の人・いない人は同じ断り方にする）
      var ok = !!u && !u.deleted && u.facilityId === ctx.facilityId && ['staff', 'leader'].indexOf(Auth.roleKey(u.role)) >= 0 && email !== ctx.email;
      if (!ok) throw new AppError('園長が確かめられるのは、自分の園の保育者・主任です。', 'FORBIDDEN');
    } else if (!u || u.deleted) {
      throw new AppError('職員が見つかりません。', 'NOT_FOUND');
    }
    var t = Auth.build(u);
    var all = Db.all('records').filter(function (r) { return !r.deleted; });
    var mine = Access.filter(t, all);
    var tv = Access.viewer(t, all);
    var facName = {}, clsName = {};
    Db.all('facilities').forEach(function (f) { facName[f.id] = f.name; });
    facName.ALL = '本部';
    Db.all('classes').forEach(function (c) { clsName[c.id] = c.name; });
    var groups = {}, order = [];
    var total = { view: 0, edit: 0, approve: 0 };
    mine.forEach(function (r) {
      var k = r.facilityId + '|' + r.docType + '|' + U.str(r.classId);
      var g = groups[k];
      if (!g) {
        g = groups[k] = {
          facilityId: r.facilityId, facilityName: facName[r.facilityId] || r.facilityId, docType: r.docType,
          docLabel: (DOC_TYPES[r.docType] || {}).label || r.docType, classId: U.str(r.classId), className: clsName[r.classId] || '',
          view: 0, edit: 0, approve: 0, reasons: []
        };
        order.push(k);
      }
      g.view++; total.view++;
      // 見られる理由（担当クラス・園全体の書類・自分で作った・前のクラス・進級 など。records.list と同じ決まり）
      var rs = tv.why(r);
      if (rs && g.reasons.indexOf(rs) < 0) g.reasons.push(rs);
      if (!Access.editRefusal(t, r)) { g.edit++; total.edit++; }
      if (Approval.canApprove(t, r)) { g.approve++; total.approve++; }
    });
    var docOrder = Object.keys(DOC_TYPES);
    var rows = order.map(function (k) { return groups[k]; }).sort(function (a, b) {
      if (a.facilityId !== b.facilityId) return a.facilityName < b.facilityName ? -1 : 1;
      if (a.docType !== b.docType) return docOrder.indexOf(a.docType) - docOrder.indexOf(b.docType);
      return a.className < b.className ? -1 : (a.className > b.className ? 1 : 0);
    });
    // 見られない記録の例：自分に見えて、その人には見えないもの（新しい順に3件まで）
    var hidden = Access.filter(ctx, all).filter(function (r) { return !tv.can(r); })
      .sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); })
      .slice(0, 3).map(function (r) {
        return { title: r.title, date: r.date, docLabel: (DOC_TYPES[r.docType] || {}).label || r.docType, facilityName: facName[r.facilityId] || r.facilityId, className: clsName[r.classId] || '' };
      });
    var st = Auth.statusKey(u.status);
    Logs.op(ctx, '見える範囲を確かめる', email, (u.name || email) + '：見られる ' + total.view + '件・直せる ' + total.edit + '件・確認できる ' + total.approve + '件', u.facilityId || '');
    return {
      user: {
        email: email, name: u.name || email, role: t.role, roleLabel: t.roleLabel, title: t.title, shared: t.shared, status: st,
        facilityName: facName[u.facilityId] || '',
        classNames: t.classIds.indexOf('*') >= 0 ? ['すべてのクラス'] : t.classIds.map(function (id) { return clsName[id] || id; }),
        pastClasses: t.pastClasses.filter(function (pc) { return pc && pc.classId && pc.until; }).map(function (pc) {
          return { className: pc.classId === '*' ? 'すべてのクラス' : (clsName[pc.classId] || pc.classId), from: U.str(pc.from), until: pc.until };
        }),
        recordScope: t.recordScope.map(function (id) { return facName[id] || id; }),
        hqReadOnly: !!t.hqReadOnly
      },
      staffView: Access.staffView(),
      rows: rows,
      total: total,
      hidden: hidden,
      stoppedNote: st === 'active' ? '' : 'いまは利用が止められています（ログインできません）。下は、利用中だったときに見られる範囲です。'
    };
  }
};

var GS_V_Access = '6.0.0';
