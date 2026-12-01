/**
 * ほいくAI — 園・クラス・職員・園児の登録（園の資料は Materials.gs）
 *
 * 導入後は、園長・主任がアプリの画面から登録・更新できます。
 * 名簿や一覧表は、文章の貼り付け・CSV・写真から「AIでまとめて登録」できます。
 */
var Master = (function () {

  var KIND_DEFS = {
    facilities: { label: '園', fields: [['name', '園名'], ['kind', '種別（保育園／認定こども園／小規模保育など）'], ['address', '住所'], ['tel', '電話番号'], ['director', '園長名'], ['policy', '保育方針・大切にしていること']] },
    classes: { label: 'クラス', fields: [['name', 'クラス名'], ['age', '年齢（例：2歳児）'], ['teachers', '担任の名前'], ['count', '人数（数字）']] },
    users: { label: '職員', fields: [['name', '氏名'], ['email', 'メールアドレス'], ['role', '役割（保育者／主任／園長／本部・経営／管理者）'], ['className', '担当クラス名']] },
    children: { label: '園児', fields: [['name', '氏名（姓と名の間に空白）'], ['kana', 'ふりがな'], ['nickname', '呼び名'], ['className', 'クラス名']] }
  };

  function now() { return U.now(); }

  function scopedFacilities(ctx) {
    return Db.all('facilities').filter(function (f) { return !f.deleted && (ctx.role === 'admin' || ctx.facilities.indexOf(f.id) >= 0); })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
  }

  function load(p, ctx) {
    var facs = scopedFacilities(ctx);
    var fids = facs.map(function (f) { return f.id; });
    var res = {
      facilities: facs.map(clean),
      classes: Db.all('classes').filter(function (c) { return !c.deleted && fids.indexOf(c.facilityId) >= 0; })
        .sort(function (a, b) { return (a.order || 999) - (b.order || 999); }).map(clean),
      users: [], children: []
    };
    if (ctx.can.manageUsers || ctx.can.approve) {
      res.users = Db.all('users').filter(function (u) {
        if (u.deleted) return false;
        if (ctx.role === 'admin') return true;
        return fids.indexOf(u.facilityId) >= 0 || (!u.facilityId && Auth.statusKey(u.status) === 'pending');
      }).map(function (u) {
        var o = clean(u);
        o.role = Auth.roleKey(u.role);
        o.status = Auth.statusKey(u.status);
        // 「担当する園なし」の印（SCOPE_NONE）は、画面には空欄として渡す
        if (o.scope === SCOPE_NONE) o.scope = '';
        delete o.prefs;
        return o;
      });
    }
    if (ctx.can.manageChildren || ctx.can.manageClasses) {
      res.children = Db.all('children').filter(function (c) { return !c.deleted && fids.indexOf(c.facilityId) >= 0; }).map(clean);
    }
    return res;
  }

  function clean(o) {
    var c = {};
    Object.keys(o).forEach(function (k) { if (k.charAt(0) !== '_') c[k] = o[k]; });
    return c;
  }

  function track(ctx, kind, id, facilityId, before, after, action) {
    var fields = History.diff(before || {}, after).filter(function (k) { return ['updatedAt', 'updatedBy', 'prefs'].indexOf(k) < 0; });
    if (!fields.length) return;
    History.add(ctx, kind, id, facilityId, action || (before ? '更新' : '作成'), before || {}, after, fields);
    Logs.op(ctx, KIND_DEFS[kind] ? KIND_DEFS[kind].label + 'を' + (action || (before ? '更新' : '登録')) : action, id, fields.join(','), facilityId);
  }

  function saveFacility(p, ctx) {
    var f = p.item || {};
    var before = f.id ? Db.get('facilities', f.id) : null;
    if (before) {
      Auth.assert(ctx.can.manageFacilities || ctx.role === 'director', '園の情報を変えられるのは園長・本部・管理者です。');
      if (ctx.role !== 'admin') Auth.assertFacility(ctx, f.id);
    } else {
      Auth.assert(ctx.can.manageFacilities, '園を追加できるのは本部・管理者です。');
    }
    if (!U.str(f.name).trim()) throw new AppError('園名を入れてください。');
    var item = {
      name: U.str(f.name).trim(), kind: U.str(f.kind), address: U.str(f.address), tel: U.str(f.tel),
      director: U.str(f.director), policy: U.str(f.policy), order: Number(f.order) || (before ? before.order : 99),
      active: f.active !== false, updatedAt: now(), updatedBy: ctx.email
    };
    if (before) {
      Db.update('facilities', f.id, item);
      track(ctx, 'facilities', f.id, f.id, clean(before), item);
      return f.id;
    }
    item.id = U.id('F');
    item.deleted = false;
    Db.insert('facilities', item);
    track(ctx, 'facilities', item.id, item.id, null, item);
    return item.id;
  }

  function saveClass(p, ctx) {
    var c = p.item || {};
    Auth.assert(ctx.can.manageClasses, 'クラスを登録できるのは主任・園長です。');
    var facilityId = c.facilityId || ctx.facilityId;
    if (facilityId === 'ALL') throw new AppError('本部にはクラスを作れません。園を選んでください。');
    Auth.assertFacility(ctx, facilityId);
    if (!U.str(c.name).trim()) throw new AppError('クラス名を入れてください。');
    var item = {
      facilityId: facilityId, name: U.str(c.name).trim(), age: U.str(c.age), teachers: U.str(c.teachers),
      count: c.count === '' || c.count === undefined ? '' : Number(c.count) || 0, order: Number(c.order) || 99,
      active: c.active !== false, updatedAt: now(), updatedBy: ctx.email
    };
    var before = c.id ? Db.get('classes', c.id) : null;
    // 進級先のクラス（spec 1.2-8：前の年度のこのクラスの記録を、進級先の担任が見られる）。決められるのは園長（自分の園）・管理者
    if (c.promotesTo !== undefined) {
      var to = promotesValue(c.promotesTo, facilityId, c.id);
      if (to !== U.str(before ? before.promotesTo : '')) {
        Auth.assert(ctx.role === 'director' || ctx.role === 'admin', '進級先のクラスを決められるのは、園長・管理者です。');
        item.promotesTo = to;
      }
    }
    if (before) {
      Auth.assertFacility(ctx, before.facilityId);
      Db.update('classes', c.id, item);
      track(ctx, 'classes', c.id, facilityId, clean(before), item);
      return c.id;
    }
    item.id = U.id('K');
    item.deleted = false;
    Db.insert('classes', item);
    track(ctx, 'classes', item.id, facilityId, null, item);
    return item.id;
  }

  /** 進級先のクラスの値をそろえる（同じ園のクラスだけ。自分自身は入れない） */
  function promotesValue(v, facilityId, selfId) {
    var ids = U.list(v);
    var ok = Db.all('classes').filter(function (k) { return !k.deleted && k.facilityId === facilityId; }).map(function (k) { return k.id; });
    var bad = ids.filter(function (id) { return ok.indexOf(id) < 0 || id === selfId; });
    if (bad.length) throw new AppError('進級先は、同じ園のほかのクラスから選んでください。');
    return ids.filter(function (id, i) { return ids.indexOf(id) === i; }).join(',');
  }

  function saveChild(p, ctx) {
    var c = p.item || {};
    Auth.assert(ctx.can.manageChildren, '園児を登録できるのは主任・園長です。');
    var facilityId = c.facilityId || ctx.facilityId;
    if (facilityId === 'ALL') throw new AppError('本部には園児を登録できません。園を選んでください。');
    Auth.assertFacility(ctx, facilityId);
    if (!U.str(c.name).trim()) throw new AppError('名前を入れてください。');
    var classId = U.str(c.classId);
    if (classId) {
      var cls = Db.get('classes', classId);
      if (!cls || cls.deleted || cls.facilityId !== facilityId) throw new AppError('クラスは、その子が通う園のクラスから選んでください。');
    }
    var item = {
      facilityId: facilityId, classId: classId, name: U.str(c.name).trim(), kana: U.str(c.kana).trim(),
      nickname: U.str(c.nickname).trim(), active: c.active !== false, updatedAt: now(), updatedBy: ctx.email
    };
    var before = c.id ? Db.get('children', c.id) : null;
    if (before) {
      Auth.assertFacility(ctx, before.facilityId);
      Db.update('children', c.id, item);
      track(ctx, 'children', c.id, facilityId, clean(before), item);
      return c.id;
    }
    item.id = U.id('P');
    item.deleted = false;
    Db.insert('children', item);
    track(ctx, 'children', item.id, facilityId, null, item);
    return item.id;
  }

  /** 役割ごとに、設定できる役割（管理者はすべて） */
  function assignableRoles(ctx) {
    if (ctx.role === 'admin') return Object.keys(ROLE_DEFS);
    if (ctx.role === 'hq') return ['staff', 'leader', 'director'];
    if (ctx.role === 'director') return ['staff', 'leader'];
    return [];
  }

  /** 「担当する園なし」の印（管理者の担当範囲。空欄は v6 への更新で「すべて」にするため、v6 の画面で決めた「なし」と分ける） */
  var SCOPE_NONE = 'なし';

  function saveUser(p, ctx) {
    var u = p.item || {};
    Auth.assert(ctx.can.manageUsers, '職員を登録できるのは園長・本部・管理者です。');
    var email = U.str(u.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('メールアドレスを正しく入れてください。');
    var role = Auth.roleKey(u.role);
    var before = Db.get('users', email);
    var live = before && !before.deleted ? before : null;
    var beforeRole = live ? Auth.roleKey(live.role) : '';
    var facilityId = U.str(u.facilityId);
    var self = email === ctx.email;
    if (ctx.role !== 'admin') {
      if (role === 'admin' || role === 'hq') Auth.assert(false, '本部・管理者の役割を設定できるのは管理者です。');
      if (live && ['admin', 'hq'].indexOf(beforeRole) >= 0) Auth.assert(false, 'この職員の情報を変えられるのは管理者です。');
      if (self) {
        // 自分の役割・所属する園は変えない（園長が自分を開いて保存しても、保育者・主任に下がらないように）
        if (role !== beforeRole || facilityId !== U.str(live.facilityId)) {
          throw new AppError('自分の役割と所属する園は変えられません。変えるときは本部・管理者に頼んでください。', 'FORBIDDEN');
        }
      } else {
        var can = assignableRoles(ctx);
        if (role === 'director' && can.indexOf('director') < 0) Auth.assert(false, '園長の役割を設定できるのは本部・管理者です。');
        if (can.indexOf(role) < 0) Auth.assert(false, 'この役割を設定できるのは本部・管理者です。');
        // 申請中の人の役割は「希望」なので、承認するときに保育者・主任にしてよい
        if (live && can.indexOf(beforeRole) < 0 && Auth.statusKey(live.status) !== 'pending') Auth.assert(false, 'この職員（' + ROLE_DEFS[beforeRole].label + '）の情報を変えられるのは本部・管理者です。');
      }
      Auth.assertFacility(ctx, facilityId);
      if (before && before.facilityId) Auth.assertFacility(ctx, before.facilityId);
    } else if (self && live && role !== beforeRole) {
      throw new AppError('自分の役割は変えられません（管理者がいなくならないように）。ほかの管理者に頼んでください。', 'FORBIDDEN');
    }
    if (role !== 'hq' && role !== 'admin' && !facilityId) throw new AppError('所属する園を選んでください。');
    if (facilityId && (facilityId === 'ALL' || !Db.get('facilities', facilityId))) throw new AppError('所属する園を選び直してください。');
    var status = Auth.statusKey(u.status || 'active');
    // 止められている職員を「利用中」に戻せるのは管理者だけ（「元に戻す」で状態を戻せるのが管理者だけなのと同じ）。申請の承認（申請中→利用中）はできる
    if (ctx.role !== 'admin' && live && Auth.statusKey(live.status) === 'stopped' && status !== 'stopped') {
      throw new AppError('利用を止めた職員を使えるように戻せるのは管理者です。管理者に頼んでください。', 'FORBIDDEN');
    }
    if (self && live && status !== Auth.statusKey(live.status)) throw new AppError('自分の利用を止めることはできません。', 'FORBIDDEN');
    // 担当クラス（spec 1.2）：その人が所属する園のクラスだけ。* は「すべてのクラス（フリー・延長保育・看護師など）」。本部・管理者は持たない
    var classes = role === 'hq' || role === 'admin' ? [] : U.list(u.classIds);
    if (classes.indexOf('*') >= 0) classes = ['*'];
    else if (classes.length) {
      var inFac = Db.all('classes').filter(function (c) { return c.facilityId === facilityId; }).map(function (c) { return c.id; });
      if (classes.some(function (id) { return inFac.indexOf(id) < 0; })) throw new AppError('担当クラスは、その人が所属する園のクラスから選んでください。');
      classes = classes.filter(function (id, i) { return classes.indexOf(id) === i; });
    }
    // 共有アカウント（クラスのiPadなど）は保育者だけ（spec 1.2）
    var shared = u.shared !== undefined ? U.bool(u.shared) : !!(live && U.bool(live.shared));
    if (shared && role !== 'staff') throw new AppError('共有アカウント（クラスのiPadなど）は「保育者」の役割だけにできます（確認＝承認はできません）。', 'FORBIDDEN');
    var item = {
      email: email, name: U.str(u.name).trim() || email, facilityId: facilityId, role: ROLE_DEFS[role].label,
      classIds: classes.join(','), status: USER_STATUS[status],
      updatedAt: now(), updatedBy: ctx.email, deleted: false
    };
    // 本部の担当範囲と、利用記録を確認できる権限は管理者だけが決める。
    // 送られてきた項目だけを変える（送られていない項目は今の値のまま。複数の園の担当範囲が勝手に「すべて」にならないように）
    var auditorRefused = '利用記録の確認は、園長・本部・管理者だけに任せられます。';
    if (ctx.role === 'admin') {
      if (u.scope !== undefined) item.scope = scopeValue(u.scope, role);
      else if (!before) item.scope = role === 'admin' ? SCOPE_NONE : '';
      if (u.auditor !== undefined) {
        if (u.auditor && Auth.AUDIT_ROLES.indexOf(role) < 0) throw new AppError(auditorRefused, 'FORBIDDEN');
        item.auditor = !!u.auditor;
      } else if (!before) item.auditor = false;
      var auditor = u.auditor !== undefined ? !!u.auditor : !!(before && U.bool(before.auditor));
      if (!auditor) item.auditScope = '';
      else if (u.auditScope !== undefined && scopeValue(u.auditScope)) item.auditScope = scopeValue(u.auditScope);
      else if (!before || !U.str(before.auditScope).trim()) item.auditScope = facilityId || '*';
    }
    // 役割が変わって、利用記録を確認できない役割（主任・保育者）になったら外す。園長は自分の園だけ
    var auditorNow = item.auditor !== undefined ? item.auditor : !!(before && U.bool(before.auditor));
    var auditorCleared = false;
    if (auditorNow && Auth.AUDIT_ROLES.indexOf(role) < 0) { item.auditor = false; item.auditScope = ''; auditorCleared = true; }
    else if (auditorNow && role === 'director') item.auditScope = facilityId;
    // v6 の職員の項目（spec 2.4）。送られてきた項目だけを変える
    if (u.title !== undefined) item.title = U.truncate(U.str(u.title).trim(), 20);
    if (u.shared !== undefined) item.shared = shared;
    // 契約の終わりの日（パート・派遣）。先の日付でよい（その日になると、毎晩の自動処理が利用を止めて共有を外す）
    if (u.leftAt !== undefined) item.leftAt = /^\d{4}-\d{2}-\d{2}$/.test(U.str(u.leftAt).trim()) ? U.str(u.leftAt).trim() : '';
    // 代理で確認できる園は、管理者だけが決める（ほかの人から送られても変えない）
    if (ctx.role === 'admin' && u.approveScope !== undefined) item.approveScope = approveScopeValue(u.approveScope);
    // 前に担当したクラス（spec 1.2-7）：外したクラスは、今日までの記録を見られるように残す（異動で園が変わったときも残る）
    if (live) {
      var oldClasses = U.list(live.classIds);
      var removed = oldClasses.filter(function (id) { return classes.indexOf(id) < 0 || facilityId !== U.str(live.facilityId); });
      if (removed.length) {
        var past = U.parseJson(live.pastClasses, []);
        if (!Array.isArray(past)) past = [];
        var today = U.today();
        removed.forEach(function (id) {
          past = past.filter(function (pc) { return !(pc && pc.classId === id && U.str(pc.facilityId) === U.str(live.facilityId)); });
          past.push({ classId: id, until: today, facilityId: U.str(live.facilityId) });
        });
        item.pastClasses = past.slice(-40);
      }
    }
    if (before) {
      Db.update('users', email, item);
      var b = clean(before);
      delete b.prefs;
      track(ctx, 'users', email, facilityId, b, item);
    } else {
      item.createdAt = now();
      if (ctx.role !== 'admin') { item.scope = ''; item.auditor = false; item.auditScope = ''; }
      Db.insert('users', item);
      track(ctx, 'users', email, facilityId, null, item);
    }
    if (item.auditor && (!before || !U.bool(before.auditor))) {
      Logs.op(ctx, '利用記録を確認する人を指名', email, '範囲：' + item.auditScope, facilityId);
    }
    if (auditorCleared && before && U.bool(before.auditor)) {
      Logs.op(ctx, '利用記録の確認を外す（役割の変更）', email, ROLE_DEFS[role].label + 'には任せられないため', facilityId);
    }
    // 見られる範囲が変わったら、ドライブの共有を見直す（spec 1.4。ロックの外で）
    if (live) {
      var changed = beforeRole !== role || U.str(live.classIds) !== item.classIds || U.str(live.facilityId) !== facilityId ||
        (item.scope !== undefined && U.str(live.scope) !== item.scope) || (U.bool(live.auditor) && item.auditor === false) ||
        (Auth.statusKey(live.status) === 'active' && status !== 'active');
      if (changed) {
        try { Shares.revalidate(email, '職員の情報の変更'); } catch (e) { console.error('共有の見直し: ' + e); }
      }
    }
    return email;
  }

  /** 代理で確認できる園の値をそろえる（* ＝すべての園と本部 / ALL ＝本部の書類 / 園IDのカンマ区切り / 空欄＝なし） */
  function approveScopeValue(v) {
    var seen = {}, out = [];
    U.list(U.str(v).trim()).forEach(function (t) {
      if (t === 'すべて') t = '*';
      if (!seen[t]) { seen[t] = true; out.push(t); }
    });
    return out.indexOf('*') >= 0 ? '*' : out.join(',');
  }

  /**
   * 担当範囲の値をそろえる（* ＝すべての園と本部 / 園IDのカンマ区切り。「本部」を入れると本部の書類も / 空欄＝なし）。
   * role が管理者のときの空欄は「なし」（SCOPE_NONE）と書く（v6 への更新で「すべて」にしないため。Access.migrate）
   */
  function scopeValue(v, role) {
    var s = U.str(v).trim();
    if (s === '*' || s === 'ALL' || s === 'すべて') return '*';
    var seen = {};
    var out = U.list(s).map(function (id) { return id === 'ALL' ? '本部' : id; })
      .filter(function (id) { if (seen[id] || id === SCOPE_NONE) return false; seen[id] = true; return true; }).join(',');
    return !out && role === 'admin' ? SCOPE_NONE : out;
  }

  /**
   * 削除。種類と役割を先に確かめてから行を読み、担当していない園のもの・ないものは、同じ「見つからない」で答える
   * （IDを入れて、ほかの園の職員やクラスがあるかを探られないように。spec 1.2）
   */
  function remove(p, ctx) {
    var kind = p.kind;
    var id = p.id;
    if (kind === 'materials') return Materials.remove(p, ctx);
    var perm = { facilities: 'manageFacilities', users: 'manageUsers', classes: 'manageClasses', children: 'manageChildren' }[kind];
    if (!perm) throw new AppError('削除できない種類です。');
    Auth.assert(ctx.can[perm]);
    if (kind === 'users' && U.str(id).toLowerCase() === ctx.email) throw new AppError('自分自身は削除できません。');
    var row = id ? Db.get(kind, id) : null;
    var fid = row ? (kind === 'facilities' ? row.id : row.facilityId) : '';
    var mine = !!row && !row.deleted && (ctx.role === 'admin' || ctx.facilities.indexOf(fid) >= 0);
    if (!mine) throw new AppError('見つかりません。', 'NOT_FOUND');
    if (kind === 'users' && ctx.role !== 'admin') Auth.assert(['admin', 'hq'].indexOf(Auth.roleKey(row.role)) < 0, 'この職員を削除できるのは管理者です。');
    Db.update(kind, id, { deleted: true, updatedAt: now(), updatedBy: ctx.email });
    History.add(ctx, kind, id, row.facilityId || row.id, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, KIND_DEFS[kind].label + 'を削除', id, row.name || id, row.facilityId || row.id);
    if (kind === 'users') {
      try { Shares.revalidate(row.email || id, '職員の削除'); } catch (e) { console.error('共有の見直し: ' + e); }
    }
    return true;
  }

  /** 自分で申請できる役割（本部・経営と管理者は、管理者が登録する） */
  var REQUESTABLE_ROLES = ['staff', 'leader', 'director'];

  /** 利用の申請（まだ登録されていない人が自分で送る） */
  function requestAccess(p) {
    var email = Auth.email();
    if (!email) throw new AppError('ログインしているアカウントを確認できませんでした。', 'NO_LOGIN');
    var before = Db.get('users', email);
    var wasDeleted = !!(before && before.deleted);
    if (before && !before.deleted) {
      var st = Auth.statusKey(before.status);
      if (st === 'active') return { status: 'active' };
      if (st === 'stopped') throw new AppError('このアカウントは利用が止められているため、申請できません。管理者にお問い合わせください。', 'STOPPED');
    }
    var name = U.str(p.name).trim();
    if (!name) throw new AppError('お名前を入れてください。');
    var role = U.str(p.role).trim() || 'staff';
    if (REQUESTABLE_ROLES.indexOf(role) < 0) throw new AppError('申請できる役割は、保育者・主任・園長です。本部・経営の方は管理者に登録を頼んでください。', 'FORBIDDEN');
    var facilityId = U.str(p.facilityId);
    if (facilityId && Auth.activeFacilityIds().indexOf(facilityId) < 0) throw new AppError('所属している園を選び直してください。');
    // 権限にかかわる項目は、申請では必ず空にする（前に登録されていたときの値も残さない）
    var item = {
      email: email, name: name, facilityId: facilityId, role: ROLE_DEFS[role].label,
      classIds: '', scope: '', auditor: false, auditScope: '',
      status: USER_STATUS.pending, note: (wasDeleted ? '【前に削除された職員からの申請です】' : '') + U.truncate(p.note, 200), deleted: false, updatedAt: now(), updatedBy: email
    };
    if (before) Db.update('users', email, item);
    else { item.createdAt = now(); Db.insert('users', item); }
    Logs.op({ email: email, name: name, facilityId: item.facilityId }, '利用を申請', email, (p.role || '') + ' ' + (p.note || ''), item.facilityId);
    Notify.request(item);
    return { status: 'pending' };
  }

  /** AIでまとめて登録：貼り付けた文章・写真から行を取り出す（登録はまだしない） */
  /** その種類を登録できる権限 */
  var KIND_PERM = { facilities: 'manageFacilities', classes: 'manageClasses', users: 'manageUsers', children: 'manageChildren' };

  function aiImport(p, ctx) {
    var def = KIND_DEFS[p.kind];
    if (!def) throw new AppError('登録する種類を選んでください。');
    Auth.assert(ctx.can[KIND_PERM[p.kind]], def.label + 'をまとめて登録する権限がありません。');
    if (p.kind !== 'facilities' && p.facilityId) Auth.assertFacility(ctx, p.facilityId);
    var text = U.str(p.text);
    var files = (p.files || []).filter(function (f) { return f && f.dataUrl; });
    if (!text.trim() && !files.length) throw new AppError('名簿や一覧の文章を貼り付けるか、写真を選んでください。');
    var prompt = [
      '次の資料から「' + def.label + '」の一覧を取り出して、JSONで返してください。',
      '各行の項目：' + def.fields.map(function (f) { return f[0] + '（' + f[1] + '）'; }).join('、'),
      '資料にない項目は空文字にしてください。推測で作らないでください。見出し行や合計の行は含めないでください。',
      '出力：{"rows":[{...}], "notes":"読み取れなかった点"}',
      '',
      '---',
      text
    ].join('\n');
    var input = text + (files.length ? '\n（写真・PDF ' + files.length + '件）' : '');
    var res = null, data;
    try {
      res = Ai.chat([{ role: 'user', content: files.length ? Ai.contentWithFiles(prompt, files) : prompt }], { feature: 'import', json: true });
      data = U.extractJson(res.text);
    } catch (e) {
      Logs.ai(ctx, { feature: def.label + 'をAIで登録', facilityId: p.facilityId, instruction: def.label + 'の一覧を取り出す', input: input, output: res ? res.text : undefined, res: res, err: e });
      throw e;
    }
    Logs.ai(ctx, {
      feature: def.label + 'をAIで登録', facilityId: p.facilityId, instruction: def.label + 'の一覧を取り出す',
      input: input, output: res.text, res: res
    });
    return { rows: (data.rows || []).slice(0, 300), notes: U.str(data.notes) };
  }

  /** 確認したあとの一括登録 */
  function bulkSave(p, ctx) {
    var kind = p.kind;
    var facilityId = p.facilityId || ctx.facilityId;
    var classes = Db.all('classes').filter(function (c) { return !c.deleted && c.facilityId === facilityId; });
    var classByName = function (n) {
      n = U.str(n).trim();
      if (!n) return '';
      var c = classes.filter(function (x) { return x.name === n || x.name.indexOf(n) >= 0 || n.indexOf(x.name) >= 0; })[0];
      return c ? c.id : '';
    };
    var ok = 0, errors = [];
    (p.rows || []).forEach(function (r, i) {
      try {
        if (kind === 'classes') saveClass({ item: { facilityId: facilityId, name: r.name, age: r.age, teachers: r.teachers, count: r.count, order: i + 1 } }, ctx);
        else if (kind === 'children') saveChild({ item: { facilityId: facilityId, name: r.name, kana: r.kana, nickname: r.nickname, classId: r.classId || classByName(r.className) } }, ctx);
        else if (kind === 'users') saveUser({ item: { email: r.email, name: r.name, facilityId: facilityId, role: r.role || 'staff', classIds: r.classIds || classByName(r.className) } }, ctx);
        else if (kind === 'facilities') saveFacility({ item: r }, ctx);
        else throw new AppError('種類が正しくありません。');
        ok++;
      } catch (e) {
        errors.push((i + 1) + '行目：' + (e.message || e));
      }
    });
    return { ok: ok, errors: errors };
  }

  function savePrefs(p, ctx) {
    var u = Db.get('users', ctx.email);
    var prefs = u.prefs || {};
    Object.keys(p.prefs || {}).forEach(function (k) { prefs[k] = p.prefs[k]; });
    Db.update('users', ctx.email, { prefs: prefs });
    return prefs;
  }

  /** 異動・停止・退職・再開（master.transition。共有を外す・引き継ぎ） */
  function transition(p, ctx) {
    // WS-B fills this in（spec 3.3・V6）
    return U.notReady();
  }

  return {
    load: load, saveFacility: saveFacility, saveClass: saveClass, saveChild: saveChild, saveUser: saveUser,
    remove: remove, requestAccess: requestAccess, aiImport: aiImport, bulkSave: bulkSave, savePrefs: savePrefs,
    transition: transition, KIND_DEFS: KIND_DEFS, SCOPE_NONE: SCOPE_NONE, assignableRoles: assignableRoles
  };
})();

var GS_V_Master = '6.0.0';
