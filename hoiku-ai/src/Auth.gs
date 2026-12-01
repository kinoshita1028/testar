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

  function build(u) {
    var role = roleKey(u.role);
    var allIds = activeFacilityIds();
    var facilities;
    if (role === 'admin') facilities = allIds.slice();
    else if (role === 'hq') {
      // 担当範囲が空欄のときは、すべての園ではなく「なし」（所属する園があればその園だけ）
      facilities = parseScope(u.scope, allIds);
      if (u.facilityId && facilities.indexOf(u.facilityId) < 0 && allIds.indexOf(u.facilityId) >= 0) facilities.unshift(u.facilityId);
    } else facilities = u.facilityId && allIds.indexOf(u.facilityId) >= 0 ? [u.facilityId] : [];
    var auditor = role === 'admin' ? true : !!u.auditor;
    var auditFacilities = role === 'admin' ? allIds.slice() : (auditor ? parseScope(u.auditScope, allIds) : []);
    var auditAll = role === 'admin' || U.str(u.auditScope).trim() === '*';
    var is = function (list) { return list.indexOf(role) >= 0; };
    var shared = U.bool(u.shared);
    // 確認できる園：主任・園長は所属する園。本部・管理者は approveScope で指名された園だけ（v6：管理者でも一律には確認しない）。
    // 共有アカウント（クラスのiPadなど）は確認しない
    var approveFacilities = [];
    if (shared) approveFacilities = [];
    else if (role === 'leader' || role === 'director') approveFacilities = facilities.slice(0, 1);
    else if (role === 'hq' || role === 'admin') approveFacilities = parseApproveScope(u.approveScope, allIds);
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
      // v6（spec 3.5）。F0 では、見られる園・記録を扱う範囲は今までと同じ（facilities）。B が細かくする
      approveFacilities: approveFacilities,
      title: U.str(u.title).trim(),
      shared: shared,
      pastClasses: jsonList(u.pastClasses),
      away: jsonList(u.away),
      readFacilities: facilities.slice(),
      recordScope: facilities.slice(),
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
        editOthers: is(['leader', 'director', 'hq', 'admin'])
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
    memo = build(u);
    return memo;
  }

  function assertFacility(ctx, facilityId) {
    if (!facilityId || ctx.facilities.indexOf(facilityId) < 0) {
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
    email: email, context: context, build: build, roleKey: roleKey, statusKey: statusKey,
    assertFacility: assertFacility, assert: assert, canView: canView, canEdit: canEdit, canApprove: canApprove,
    activeFacilityIds: activeFacilityIds, reset: function () { memo = null; }
  };
})();

var GS_V_Auth = '6.0.0';
