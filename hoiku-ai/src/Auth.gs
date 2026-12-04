/**
 * ほいくAI — 利用者と権限
 *
 * Webアプリは「法人の管理アカウント」として動き、開いた人のメールアドレスで
 * 「職員」シートを引いて役割と担当範囲を決めます。データのスプレッドシートは
 * 職員に直接は共有しないため、閲覧範囲はこのファイルの判定で守られます。
 */
var Auth = (function () {
  var memo = null;

  function email() {
    var e = '';
    try { e = Session.getActiveUser().getEmail(); } catch (x) { e = ''; }
    return String(e || '').trim().toLowerCase();
  }

  function roleKey(v) {
    v = U.str(v).trim();
    if (ROLE_DEFS[v]) return v;
    for (var k in ROLE_DEFS) if (ROLE_DEFS[k].label === v) return k;
    if (v === '先生' || v === '保育士') return 'staff';
    if (v === '本部' || v === '経営') return 'hq';
    return 'staff';
  }

  function statusKey(v) {
    v = U.str(v).trim();
    for (var k in USER_STATUS) if (USER_STATUS[k] === v || k === v) return k;
    return v ? 'stopped' : 'active';
  }

  function activeFacilityIds() {
    return Db.all('facilities').filter(function (f) { return f.active !== false && !f.deleted; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); })
      .map(function (f) { return f.id; });
  }

  function isAllScope(v) {
    var s = U.str(v).trim();
    return s === '*' || s === 'ALL' || s === 'すべて';
  }

  /** 担当範囲（園IDのカンマ区切り / * はすべて）。空欄は「担当する園なし」 */
  function parseScope(v, allIds) {
    var s = U.str(v).trim();
    if (isAllScope(s)) return allIds.slice();
    return U.list(s).filter(function (id) { return allIds.indexOf(id) >= 0; });
  }

  /**
   * 記録を扱う範囲（本部・管理者の users.scope。spec 1.2）。
   *  * ＝すべての園と本部の書類（ALL）／園IDのカンマ区切り（「本部」か ALL を入れると本部の書類も）／空欄・「なし」＝記録を扱わない（IT担当の管理者など）
   *  前の版との互換：ALL だけを書いた値は * と同じ
   */
  function parseRecordScope(v, allIds) {
    var s = U.str(v).trim();
    if (isAllScope(s)) return allIds.concat(['ALL']);
    var out = [];
    U.list(s).forEach(function (t) {
      var id = t === 'ALL' || t === '本部' ? 'ALL' : t;
      if ((id === 'ALL' || allIds.indexOf(id) >= 0) && out.indexOf(id) < 0) out.push(id);
    });
    return out;
  }

  /**
   * 代理で確認できる園（本部・管理者の approveScope）。* はすべての園と本部（ALL）、ALL は本部の書類だけ、ほかは園IDのカンマ区切り。
   * 空欄は「なし」（管理者でも、指名されていなければ確認しない）
   */
  function parseApproveScope(v, allIds) {
    var out = [];
    U.list(U.str(v).trim()).forEach(function (t) {
      var ids = t === '*' || t === 'すべて' ? allIds.concat(['ALL']) : (t === 'ALL' ? ['ALL'] : (allIds.indexOf(t) >= 0 ? [t] : []));
      ids.forEach(function (id) { if (out.indexOf(id) < 0) out.push(id); });
    });
    return out;
  }

  function jsonList(v) {
    var x = U.parseJson(v, []);
    return Array.isArray(x) ? x : [];
  }

  /** 利用記録を確認できる役割（spec 1.2：園長は自分の園だけ・本部・管理者。主任・保育者には任せない） */
  var AUDIT_ROLES = ['director', 'hq', 'admin'];

  function build(u) {
    var role = roleKey(u.role);
    var shared = U.bool(u.shared);
    // 共有アカウント（クラスのiPadなど）は保育者として扱う（シートを直接書きかえても、確認や管理の権限は付かない）
    if (shared) role = 'staff';
    var allIds = activeFacilityIds();
    var facilities;
    if (role === 'admin') facilities = allIds.slice();
    else if (role === 'hq') {
      // 担当範囲（scope）の園だけ。空欄は「なし」。本部の「所属する園」は、担当する園（職員・クラス・園児の名簿の管理、職員の手続き）にも
      // 入れない：記録を扱う範囲と同じにする（「担当する園が決まっていません」と出ている本部が、所属する園の園児の名簿を読んだり、
      // 職員を止めたり異動させたりしないように。spec 1.2「管理の権限が法人全体なのは管理者だけ」。統合のときの決め）
      facilities = parseScope(u.scope, allIds);
    } else facilities = u.facilityId && allIds.indexOf(u.facilityId) >= 0 ? [u.facilityId] : [];
    // 記録を扱う範囲（spec 1.2）。本部・管理者は users.scope（管理者でも空欄は「なし」）。園の職員は所属する園
    var recordScope;
    // 前の版（v5）の管理者は、担当範囲が空欄でもすべての園を見ていた。v6 への更新（Access.migrate が * にする）が終わるまでは今までどおり。
    // v6 の画面で「担当する園なし」にした管理者は「なし」と書くので、ここには当たらない（Master.saveUser）
    var legacyAll = role === 'admin' && !U.str(u.scope).trim() && !Setup.migrated();
    if (legacyAll) recordScope = allIds.concat(['ALL']);
    // 本部の「所属する園」は、記録を扱う範囲には入れない（「担当する園なし」の本部は、所属する園があっても記録を扱わない。spec 1.2）。
    // 所属する園は、職員・クラスの管理（facilities）と、ホームの園の初めの選びのため
    else if (role === 'admin' || role === 'hq') recordScope = parseRecordScope(u.scope, allIds);
    else recordScope = facilities.slice();
    // 読める園：記録を扱う範囲＋本部の書類（園の職員は本部の書類も読める。保育者はお知らせだけ。Access.canView）
    var readFacilities = recordScope.slice();
    if (role !== 'admin' && role !== 'hq' && recordScope.length) readFacilities.push('ALL');
    // 利用記録の確認（spec 1.2）：園長（自分の園）・本部・管理者だけ。管理者の範囲は auditScope、なければ記録を扱う範囲
    var auditor = role === 'admin' || (U.bool(u.auditor) && AUDIT_ROLES.indexOf(role) >= 0);
    var auditScope = U.str(u.auditScope).trim();
    var auditFacilities = [], auditAll = false;
    if (auditor) {
      if (role === 'director') auditFacilities = facilities.slice(0, 1);
      else if (role === 'admin' && !auditScope) {
        auditFacilities = recordScope.filter(function (id) { return id !== 'ALL'; });
        auditAll = legacyAll || isAllScope(u.scope);
      } else {
        auditFacilities = parseScope(auditScope, allIds);
        auditAll = auditScope === '*';
      }
    }
    var is = function (list) { return list.indexOf(role) >= 0; };
    // 本部・経営の人が園の記録を直せるか（設定 hqEdit。spec 1.2）。直せないときは、ほかの人の記録の削除・復元もしない
    // 設定はここで読んでおく（見られる範囲の判定 staffView を、保存のロックの中で読まないように）
    var hqEdit = Settings.bool('hqEdit') && role === 'hq';
    // 確認できる園：主任・園長は所属する園。本部・管理者は approveScope で指名された園だけ（v6：管理者でも一律には確認しない）。
    // 共有アカウント（クラスのiPadなど）は確認しない
    var approveFacilities = [];
    if (shared) approveFacilities = [];
    else if (role === 'leader' || role === 'director') approveFacilities = facilities.slice(0, 1);
    // 本部・管理者は、確認できる園（approveScope）のうち、記録を見られる園（記録を扱う範囲）だけ。見られない園を確認できる人に
    // 数えると、確認の段の候補・確認する人の点検（Approval.coverage）に入るのに、開けずに確認できないため（統合のときの見直し）
    else if (role === 'hq' || role === 'admin') approveFacilities = parseApproveScope(u.approveScope, allIds).filter(function (id) { return readFacilities.indexOf(id) >= 0; });
    return {
      email: U.str(u.email).toLowerCase(),
      name: u.name || u.email,
      role: role,
      roleLabel: ROLE_DEFS[role].label,
      facilityId: u.facilityId && facilities.indexOf(u.facilityId) >= 0 ? u.facilityId : (facilities[0] || ''),
      classIds: U.list(u.classIds),
      facilities: facilities,
      auditor: auditor,
      auditFacilities: auditFacilities,
      auditAll: auditAll,
      scopeAll: role === 'admin' || (role === 'hq' && isAllScope(u.scope)),
      prefs: u.prefs || {},
      // v6（spec 3.5）
      approveFacilities: approveFacilities,
      title: U.str(u.title).trim(),
      shared: shared,
      pastClasses: jsonList(u.pastClasses),
      away: jsonList(u.away),
      readFacilities: readFacilities,
      recordScope: recordScope,
      hqReadOnly: role === 'hq' && !hqEdit,
      can: {
        approve: approveFacilities.length > 0,
        manageClasses: is(['leader', 'director', 'hq', 'admin']),
        manageChildren: is(['leader', 'director', 'admin']),
        manageUsers: is(['director', 'hq', 'admin']),
        manageFacilities: is(['hq', 'admin']),
        manageTemplates: is(['leader', 'director', 'hq', 'admin']),
        manageCorp: is(['hq', 'admin']),
        dashboard: is(['director', 'hq', 'admin']),
        settings: role === 'admin',
        editOthers: is(['leader', 'director', 'admin']) || hqEdit
      }
    };
  }

  function context() {
    if (memo) return memo;
    var em = email();
    if (!em) throw new AppError('ログインしているアカウントを確認できませんでした。法人のGoogleアカウントで開き直してください。', 'NO_LOGIN');
    var u = Db.get('users', em);
    if (!u || u.deleted) throw new AppError('このアカウントはまだ利用登録されていません。', 'NOT_REGISTERED');
    var st = statusKey(u.status);
    if (st === 'pending') throw new AppError('利用の申請を受け付けています。園長または管理者の承認をお待ちください。', 'PENDING');
    if (st !== 'active') throw new AppError('このアカウントは現在利用が止められています。管理者にお問い合わせください。', 'STOPPED');
    // 契約の終わりの日を過ぎた人は、毎晩の自動処理が止める前でも使えない（自動処理が動いていないときのため）
    if (leftOver(u)) throw new AppError('契約の終わりの日を過ぎたため、このアカウントは使えません。管理者にお問い合わせください。', 'STOPPED');
    memo = build(u);
    return memo;
  }

  /**
   * 契約の終わりの日（users.leftAt）を過ぎたか。契約の終わりの日は「その日まで使える」日（その日をふくむ）で、
   * 次の日から使えない（毎晩の自動処理は、次の日の 2時10分ごろに利用を止めて共有を外す）。today を省くと今日
   */
  function leftOver(u, today) {
    var la = U.str(u && u.leftAt).trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(la) && la < (today || U.today());
  }

  /** その園の情報を扱えるか。本部の書類の場所（ALL）は、記録を扱う範囲に本部が入っている本部・管理者だけ */
  function assertFacility(ctx, facilityId) {
    if (facilityId === 'ALL' && (ctx.recordScope || []).indexOf('ALL') >= 0) return;
    if (!facilityId || facilityId === 'ALL' || ctx.facilities.indexOf(facilityId) < 0) {
      throw new AppError('この園の情報を扱う権限がありません。', 'FORBIDDEN');
    }
  }

  function assert(cond, msg) {
    if (!cond) throw new AppError(msg || 'この操作を行う権限がありません。', 'FORBIDDEN');
  }

  /** 記録を見られるか（決まりは Access.gs に1つだけ） */
  function canView(ctx, rec) {
    return Access.canView(ctx, rec);
  }

  /** 記録を書き換えられるか（Access.gs） */
  function canEdit(ctx, rec) {
    return Access.canEdit(ctx, rec);
  }

  /** 記録を確認（承認）できるか（Approval.gs） */
  function canApprove(ctx, rec) {
    return Approval.canApprove(ctx, rec);
  }

  return {
    email: email, context: context, build: build, roleKey: roleKey, statusKey: statusKey, leftOver: leftOver,
    assertFacility: assertFacility, assert: assert, canView: canView, canEdit: canEdit, canApprove: canApprove,
    activeFacilityIds: activeFacilityIds, parseRecordScope: parseRecordScope, AUDIT_ROLES: AUDIT_ROLES,
    reset: function () { memo = null; }
  };
})();

var GS_V_Auth = '6.0.0';
