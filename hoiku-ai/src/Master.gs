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
    // 保育日（開いている曜日。spec 2.4・V2）：送られてきたときだけ変える。空欄は 月火水木金（今日の引き継ぎの「前の保育日」に使う。WS-B）
    if (f.openDays !== undefined) item.openDays = openDaysValue(f.openDays);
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

  /** 保育日の値をそろえる（日月火水木金土と祝だけ・この順。何も選ばれていなければ空欄＝月火水木金） */
  function openDaysValue(v) {
    var s = U.str(v);
    var out = '月火水木金土日祝'.split('').filter(function (ch) { return s.indexOf(ch) >= 0; }).join('');
    if (out === '祝') throw new AppError('開いている曜日を1つ以上選んでください。');
    return out === '月火水木金' ? '' : out;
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
    // 不在のあいだ確認を任せる（away）だけを変える：主任・園長が自分の分を、または職員を扱える人がその人の分を（spec 1.1-3・4.2）
    if (p.awayOnly) return saveAwayOnly(u, ctx);
    Auth.assert(ctx.can.manageUsers, '職員を登録できるのは園長・本部・管理者です。');
    var email = U.str(u.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('メールアドレスを正しく入れてください。');
    var role = Auth.roleKey(u.role);
    var before = Db.get('users', email);
    var live = before && !before.deleted ? before : null;
    var beforeRole = live ? Auth.roleKey(live.role) : '';
    var facilityId = U.str(u.facilityId);
    var self = email === ctx.email;
    // 利用を止めた（契約の終わりの日を過ぎた）職員を、園長・本部が「削除して足し直す」ことで再開できないように（再開は管理者だけ。spec 4.3）。
    // 削除しても、行には止めたときの状態と契約の終わりの日が残っている
    if (before && before.deleted && ctx.role !== 'admin' && (Auth.statusKey(before.status) === 'stopped' || Auth.leftOver(before))) {
      throw new AppError(ERROR_TEXT.RESUME_ADMIN, 'FORBIDDEN');
    }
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
    // 状態は master.transition（異動・利用の停止・退職・再開）で変える（spec 3.2。職員の画面はここに状態を送らない）。
    // ここで変えられるのは、申請の承認（申請中→利用中）だけ。管理者だけは、前からの使い方（API・テスト）のために状態を送ってよいが、
    // そのときも手続きと同じ片づけをする（止めたら共有を見直す・再開したら過ぎた契約の終わりの日を消す・操作記録）。
    // 園長・本部が状態を送ってきたら断る（手続きの確かめと、共有を外す進み具合を飛ばさないように）
    var liveStatus = live ? Auth.statusKey(live.status) : 'active';
    var askedStatus = u.status !== undefined && u.status !== '' ? Auth.statusKey(u.status) : liveStatus;
    var status = liveStatus;
    var statusByAdmin = false;
    if (askedStatus !== liveStatus) {
      if (self) throw new AppError('自分の利用を止めることはできません。', 'FORBIDDEN');
      if (live && liveStatus === 'pending' && askedStatus === 'active') status = 'active';
      else if (ctx.role === 'admin') { status = askedStatus; statusByAdmin = !!live; }
      else throw new AppError('利用を止める・再開するときは、職員の変更の「利用を止める」「退職する」「利用を再開する」のボタンを使ってください（再開できるのは管理者です）。', 'FORBIDDEN');
    }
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
    // 契約の終わりの日（パート・派遣）。その日まで使える。先の日付でよい（次の日の朝に、毎晩の自動処理が利用を止めて共有を外す）
    if (u.leftAt !== undefined) {
      item.leftAt = /^\d{4}-\d{2}-\d{2}$/.test(U.str(u.leftAt).trim()) ? U.str(u.leftAt).trim() : '';
      var leftBefore = live ? U.str(live.leftAt).trim().slice(0, 10) : '';
      if (item.leftAt !== leftBefore) {
        // 自分の契約の終わりの日は変えない（過去の日にすると、すぐに自分が使えなくなる。手続きと同じく、ほかの人に頼む）
        if (live && self) throw new AppError('自分の契約の終わりの日は変えられません。変えるときは本部・管理者に頼んでください。', 'FORBIDDEN');
        // 契約の終わりの日を過ぎた人の日を先にのばす・消すのは、再開と同じ（管理者だけ）
        if (ctx.role !== 'admin' && live && Auth.leftOver(live) && !Auth.leftOver(item)) throw new AppError(ERROR_TEXT.RESUME_ADMIN, 'FORBIDDEN');
        // 園長・本部は、過ぎた日を入れない（保存したとたんに使えなくなり、共有も外れるのに、確かめる画面がなく、
        // 入れまちがえても自分では戻せない（再開は管理者だけ））。今日で辞める人・もう辞めた人は「退職する」（何が変わるかを先に見られる）
        if (ctx.role !== 'admin' && item.leftAt && item.leftAt < U.today()) throw new AppError(ERROR_TEXT.LEFT_PAST, 'LEFT_PAST');
      }
    }
    // 管理者が状態を「利用中」に戻した：再開（master.transition resume）と同じく、過ぎた契約の終わりの日は消す（毎晩また止まらないように）
    if (statusByAdmin && status === 'active') {
      var laNow = U.str(item.leftAt !== undefined ? item.leftAt : live.leftAt).slice(0, 10);
      if (laNow && laNow <= U.today()) item.leftAt = '';
    }
    // 代理で確認できる園は、管理者だけが決める（ほかの人から送られても変えない）
    if (ctx.role === 'admin' && u.approveScope !== undefined) item.approveScope = approveScopeValue(u.approveScope);
    // 不在のあいだ確認を任せる（spec 1.1-3）：送られてきたときだけ。主任・園長でなくなったら、任せは終わりにする
    var awayBefore = live ? live.away : '';
    if (u.away !== undefined) item.away = awayValue(u.away, { email: email, role: role, facilityId: facilityId }, live, ctx.email);
    if (live && activeAwayList(item.away !== undefined ? item.away : live.away).length && (['leader', 'director'].indexOf(role) < 0 || facilityId !== U.str(live.facilityId))) {
      // 前の値（キャッシュの行）を書きかえないように写してから「終わった」にする
      item.away = JSON.parse(JSON.stringify(U.parseJson(item.away !== undefined ? item.away : live.away, []))).map(function (a) { if (a && !a.ended) a.ended = true; return a; });
    }
    // 前に担当したクラス（spec 1.2-7）：外したクラスは、担任だった期間（始めた日〜今日）の記録を見られるように残す（異動で園が変わったときも残る）
    // 始めた日の印は、利用中・止めている職員のクラスを変えたときだけ（新しく登録する人・申請の承認は、前から担任していることが多いので付けない）
    var hist = classHistory(live ? live.pastClasses : '', live ? live.facilityId : '', live ? U.list(live.classIds) : [], facilityId, classes, U.today(),
      !!live && liveStatus !== 'pending');
    if (hist !== null) item.pastClasses = hist;
    // 所属する園が変わった（管理者・本部が職員の情報の保存で。ふつうは「異動する」）：異動と同じく、前の園と異動した日を残す
    // （前の園の記録にある、この人の名前を、AIに送る前の置き換えで隠し続けるため。WS-C は pastFacilityIds を読む）。
    // 削除した行を足し直したときも、前の園は残す。申請中の人の園は「希望」なので残さない
    var oldFac = before ? U.str(before.facilityId) : '';
    if (oldFac && oldFac !== facilityId && Auth.statusKey(before.status) !== 'pending') {
      var pastFacs = U.list(before.pastFacilityIds);
      if (pastFacs.indexOf(oldFac) < 0) pastFacs.push(oldFac);
      item.pastFacilityIds = pastFacs.join(',');
      item.movedAt = U.today();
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
    if (item.away !== undefined) logAway(ctx, item, awayBefore, item.away);
    if (statusByAdmin) Logs.op(ctx, '職員の手続き：' + (status === 'active' ? '利用の再開' : '利用の停止') + '（職員の情報の保存から）', email, item.name, facilityId);
    // 見られる範囲が変わったら、ドライブの共有を見直す（spec 1.4。ロックの外で）
    if (live) {
      var changed = beforeRole !== role || U.str(live.classIds) !== item.classIds || U.str(live.facilityId) !== facilityId ||
        (item.scope !== undefined && U.str(live.scope) !== item.scope) || (U.bool(live.auditor) && item.auditor === false) ||
        (Auth.statusKey(live.status) === 'active' && status !== 'active') ||
        // 契約の終わりの日を過去にした（その日まで使える。利用は毎晩の自動処理が止めるが、共有はすぐ外す）
        (item.leftAt !== undefined && U.str(item.leftAt) !== U.str(live.leftAt) && Auth.leftOver(item));
      if (changed) {
        try { Shares.offboard(email, '職員の情報の変更', { ctx: ctx, by: ctx.email }); } catch (e) { console.error('共有の見直し: ' + e); }
      }
    }
    // 確認する人がいない書類ができていないか（spec 3.2 coverageWarnings・1.1-4。画面が保存のあとに知らせる）
    return { email: email, coverageWarnings: coverageFor([facilityId, live ? U.str(live.facilityId) : '']) };
  }

  /**
   * 変更の記録から職員の項目を元に戻すとき（Restore.apply）に、一緒に書く項目（職員の情報の保存と同じ決まり）→ patch に足すもの
   *  担当クラス・所属する園：前に担当したクラス（pastClasses）。所属する園が変わったら、前の園と異動した日
   *  状態を「利用中」に戻した：過ぎた契約の終わりの日は消す（毎晩また止まらないように）
   */
  function restorePatch(row, patch, ctx) {
    var out = {};
    var newFac = patch.facilityId !== undefined ? U.str(patch.facilityId) : U.str(row.facilityId);
    var newCls = patch.classIds !== undefined ? U.list(patch.classIds) : U.list(row.classIds);
    // 職員の情報の保存（saveUser）と同じ決まりを、元に戻すときも守る（統合のときの見直し。前はシートの行をそのまま戻していた）
    var self = !!ctx && U.str(row.email).toLowerCase() === U.str(ctx.email).toLowerCase();
    var role0 = Auth.roleKey(row.role), role1 = patch.role !== undefined ? Auth.roleKey(patch.role) : role0;
    var st0 = Auth.statusKey(row.status), st1 = patch.status !== undefined ? Auth.statusKey(patch.status) : st0;
    if (self && role1 !== role0) throw new AppError('自分の役割は変えられません（管理者がいなくならないように）。ほかの管理者に頼んでください。', 'FORBIDDEN');
    if (self && st1 !== st0) throw new AppError('自分の利用を止めることはできません。', 'FORBIDDEN');
    if (role1 !== 'hq' && role1 !== 'admin' && !newFac) throw new AppError('所属する園がないので元に戻せません。職員の画面で所属する園を選んでください。');
    if (U.bool(row.shared) && role1 !== 'staff') throw new AppError('共有アカウント（クラスのiPadなど）は「保育者」の役割だけにできます（確認＝承認はできません）。', 'FORBIDDEN');
    if (role1 === 'hq' || role1 === 'admin') {
      if (newCls.length) { out.classIds = ''; newCls = []; }   // 本部・管理者は担当クラスを持たない
    } else if (newCls.length && newCls.indexOf('*') < 0 && (patch.classIds !== undefined || patch.facilityId !== undefined)) {
      var inFac = Db.all('classes').filter(function (c) { return c.facilityId === newFac; }).map(function (c) { return c.id; });
      if (newCls.some(function (id) { return inFac.indexOf(id) < 0; })) {
        throw new AppError('担当クラスは、その人が所属する園のクラスから選んでください（所属する園と担当クラスをいっしょに元に戻すか、職員の画面で選び直してください）。');
      }
    }
    // 不在のあいだの任せ：主任・園長でなくなった・所属する園が変わったら終わりにする（saveUser・異動と同じ）
    if (activeAwayList(row.away).length && (['leader', 'director'].indexOf(role1) < 0 || newFac !== U.str(row.facilityId))) {
      out.away = JSON.parse(JSON.stringify(U.parseJson(row.away, []))).map(function (a) { if (a && !a.ended) a.ended = true; return a; });
    }
    // 利用記録の確認：任せられない役割（主任・保育者）に戻したら外す。園長は自分の園だけ
    var aud = patch.auditor !== undefined ? U.bool(patch.auditor) : U.bool(row.auditor);
    if (aud && Auth.AUDIT_ROLES.indexOf(role1) < 0) { out.auditor = false; out.auditScope = ''; }
    else if (aud && role1 === 'director' && U.str(row.auditScope) !== newFac) out.auditScope = newFac;
    if (patch.classIds !== undefined || patch.facilityId !== undefined || out.classIds !== undefined) {
      var hist = classHistory(row.pastClasses, U.str(row.facilityId), U.list(row.classIds), newFac, newCls, U.today(), Auth.statusKey(row.status) !== 'pending');
      if (hist !== null) out.pastClasses = hist;
      var oldFac = U.str(row.facilityId);
      if (oldFac && oldFac !== newFac) {
        var pastFacs = U.list(row.pastFacilityIds);
        if (pastFacs.indexOf(oldFac) < 0) pastFacs.push(oldFac);
        out.pastFacilityIds = pastFacs.join(',');
        out.movedAt = U.today();
      }
    }
    if (patch.status !== undefined && Auth.statusKey(patch.status) === 'active' && Auth.statusKey(row.status) !== 'active') {
      var la = U.str(row.leftAt).slice(0, 10);
      if (la && la <= U.today()) out.leftAt = '';
    }
    return out;
  }

  /** 元に戻したあと（ロックの外で）：状態を変えたら操作記録、見られる範囲が変わったらドライブの共有を見直す */
  function afterRestore(ctx, row, patch) {
    var email = U.str(row.email).toLowerCase();
    var st0 = Auth.statusKey(row.status), st1 = patch.status !== undefined ? Auth.statusKey(patch.status) : st0;
    if (st1 !== st0) Logs.op(ctx, '職員の手続き：' + (st1 === 'active' ? '利用の再開' : '利用の停止') + '（変更の記録から元に戻す）', email, U.str(row.name), U.str(row.facilityId));
    if (patch.away !== undefined) logAway(ctx, row, row.away, patch.away);
    if (patch.auditor === false && U.bool(row.auditor)) Logs.op(ctx, '利用記録の確認を外す（役割を元に戻した）', email, U.str(row.name), U.str(row.facilityId));
    var keys = ['role', 'classIds', 'facilityId', 'scope', 'auditor', 'status'];
    if (keys.some(function (k) { return patch[k] !== undefined && U.str(patch[k]) !== U.str(row[k]); })) {
      try { Shares.offboard(email, '職員の情報を元に戻した', { ctx: ctx, by: ctx.email }); } catch (e) { console.error('共有の見直し: ' + e); }
    }
  }

  /**
   * 担当クラスの移り変わり（users.pastClasses。spec 1.2-7）→ 新しい pastClasses（変わらなければ null）
   *  - 外したクラス：{ classId, facilityId, from, until }。from は担当を始めた日（印のない、前からの担当でわからないときは書かない＝さかのぼって見られる）。
   *    Access は from〜until の日付の記録だけを見せる（「担任だった期間の分だけ見られます」）
   *  - いま担当しているクラスの、始めた日の印：{ classId, facilityId, since }（until がないので、見られる範囲には使わない）。
   *    mark が false（新しく登録する人・申請の承認）のときは付けない（登録の前から担任していることが多いため。外したときは until までさかのぼって見られる）
   *  - 今日足して今日外したクラス（まちがえて選んだ）は、前のクラスとして残さない
   * 前の期間の分は消さない（同じクラスをまた担当して外しても、前の期間も見られる）。前のクラスは新しい40件まで
   */
  function classHistory(pastJson, oldFac, oldClasses, newFac, newClasses, today, mark) {
    var list = U.parseJson(pastJson, []);
    if (!Array.isArray(list)) list = [];
    list = list.filter(function (x) { return x && x.classId; });
    var sameFac = U.str(oldFac) === U.str(newFac);
    var key = function (cid, fid) { return cid + '|' + U.str(fid); };
    var removed = (oldClasses || []).filter(function (id) { return !sameFac || newClasses.indexOf(id) < 0; });
    var added = (newClasses || []).filter(function (id) { return !sameFac || oldClasses.indexOf(id) < 0; });
    if (!removed.length && !(mark && added.length)) return null;
    var since = {};
    list.forEach(function (x) { if (!x.until) since[key(x.classId, x.facilityId)] = U.str(x.since); });
    var drop = {};
    removed.forEach(function (id) { drop[key(id, oldFac)] = true; });
    added.forEach(function (id) { drop[key(id, newFac)] = true; });
    list = list.filter(function (x) { return !!x.until || !drop[key(x.classId, x.facilityId)]; });
    removed.forEach(function (id) {
      var from = since[key(id, oldFac)] || '';
      if (from && from >= today) return;   // 今日足して今日外した（まちがえて選んだ）
      var e = { classId: id, facilityId: U.str(oldFac), until: today };
      if (from) e.from = from;
      var dup = list.some(function (x) { return x.until && x.classId === e.classId && U.str(x.facilityId) === e.facilityId && U.str(x.from) === U.str(e.from) && U.str(x.until) === e.until; });
      if (!dup) list.push(e);
    });
    if (mark) added.forEach(function (id) { list.push({ classId: id, facilityId: U.str(newFac), since: today }); });
    var past = list.filter(function (x) { return !!x.until; }), marks = list.filter(function (x) { return !x.until; });
    return past.slice(-40).concat(marks);
  }

  /** 今日かかっている、または先の「任せ」（終わっていないもの） */
  function activeAwayList(v) {
    var list = U.parseJson(v, []);
    var today = U.today();
    return (Array.isArray(list) ? list : []).filter(function (a) { return a && !a.ended && !a.cancelled && (!a.until || U.str(a.until).slice(0, 10) >= today); });
  }

  /**
   * 不在のあいだ確認を任せる（users.away：[{ to, from, until, reason, at, by }]）の値をそろえる（spec 1.1-3・2.4）。
   *  ・任せられるのは、主任・園長が不在のとき。任せる人は、その園の利用中の主任・園長か、その園を担当する本部（共有アカウント・本人はだめ）
   *  ・期間（から・まで）は必ず。終わっていない期間どうしは重ねない。前からある分（同じ人・同じ期間）は、書いた日時と書いた人をそのまま残す
   *  ・終わりの日を過ぎたものは「終わった」（ended）として残す（10件まで）
   */
  function awayValue(v, target, live, by) {
    var list = Array.isArray(v) ? v : U.parseJson(v, []);
    if (!Array.isArray(list)) list = [];
    list = list.filter(function (a) { return a && (U.str(a.to).trim() || U.str(a.from).trim() || U.str(a.until).trim()); });
    if (list.length && ['leader', 'director'].indexOf(target.role) < 0) throw new AppError('不在のあいだ確認を任せられるのは、主任・園長です。');
    var old = {};
    U.parseJson(live ? live.away : '', []).forEach(function (a) {
      if (a && a.to) old[[U.str(a.to).toLowerCase(), U.str(a.from), U.str(a.until)].join('|')] = a;
    });
    var today = U.today();
    var day = /^\d{4}-\d{2}-\d{2}$/;
    var out = list.map(function (a) {
      var to = U.str(a.to).trim().toLowerCase();
      var from = U.str(a.from).trim().slice(0, 10), until = U.str(a.until).trim().slice(0, 10);
      if (!to) throw new AppError('確認を任せる人を選んでください。');
      if (!day.test(from) || !day.test(until)) throw new AppError('任せる期間（から・まで）を入れてください。');
      if (from > until) throw new AppError('任せる期間の「から」と「まで」が逆になっています。');
      var key = [to, from, until].join('|');
      var prev = old[key];
      if (!prev && until < today) throw new AppError('任せる期間の終わりの日（' + U.dateJa(until) + '）が過ぎています。');
      if (to === target.email) throw new AppError('自分自身には任せられません。ほかの主任・園長を選んでください。');
      var ended = !!(prev && prev.ended) || until < today;
      if (!ended && !prev) assertDelegate(to, target.facilityId);
      var o = { to: to, from: from, until: until, reason: U.truncate(U.str(a.reason).trim(), 100), at: prev ? U.str(prev.at) : now(), by: prev ? U.str(prev.by) : U.str(by) };
      if (ended) o.ended = true;
      return o;
    });
    var open = out.filter(function (a) { return !a.ended; }).sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    for (var i = 1; i < open.length; i++) {
      if (open[i].from <= open[i - 1].until) throw new AppError('任せる期間が重なっています（' + U.dateJa(open[i].from) + '）。期間を分けてください。');
    }
    return out.slice(-10);
  }

  /** 確認を任せられる人か（その園の利用中の主任・園長か、その園を担当する本部。共有アカウントはだめ） */
  function assertDelegate(to, facilityId) {
    var d = Db.get('users', to);
    var bad = 'その人には確認を任せられません。同じ園の主任・園長か、その園を担当する本部の人を選んでください。';
    if (!d || d.deleted || Auth.statusKey(d.status) !== 'active' || U.bool(d.shared)) throw new AppError(bad);
    var r = Auth.roleKey(d.role);
    var left = U.str(d.leftAt).slice(0, 10);
    if (left && left < U.today()) throw new AppError(bad);
    // 本部は「担当する園」（記録を扱う範囲 recordScope）にその園がある人だけ。「所属する園」だけの本部は記録を見られないので、確認を任せても確認できない
    var ok = ((r === 'leader' || r === 'director') && U.str(d.facilityId) === U.str(facilityId)) ||
      (r === 'hq' && (Auth.build(d).recordScope || []).indexOf(facilityId) >= 0);
    if (!ok) throw new AppError(bad);
  }

  /** 任せを変えたら操作記録に残す（WS-A の Approval.logAway があればそれを使う。spec 1.1-3） */
  function logAway(ctx, user, before, after) {
    try {
      if (typeof Approval.logAway === 'function') { Approval.logAway(ctx, user, before, after); return; }
      var key = function (v) {
        return U.parseJson(v, []).filter(function (a) { return a && !a.ended; }).map(function (a) { return [a.to, a.from, a.until].join('|'); }).sort().join(',');
      };
      if (key(before) === key(after)) return;
      var text = U.parseJson(after, []).filter(function (a) { return a && !a.ended; }).map(function (a) { return a.to + '（' + a.from + '〜' + a.until + '）'; }).join('、');
      Logs.op(ctx, text ? '不在のあいだの確認を任せた' : '不在のあいだの確認の任せを取り消した', user.email, (user.name || user.email) + '：' + (text || 'なし'), user.facilityId);
    } catch (e) { console.error('任せの記録: ' + e); }
  }

  /** 職員の画面の「不在のあいだ確認を任せる」だけを保存する（master.user { awayOnly: true, item: { email, away } }） */
  function saveAwayOnly(u, ctx) {
    var email = U.str(u.email || ctx.email).trim().toLowerCase();
    var row = email ? Db.get('users', email) : null;
    var self = email === ctx.email;
    // いない人・担当していない園の人は、同じ答え
    var mine = !!row && !row.deleted && (self || (ctx.can.manageUsers && (ctx.role === 'admin' || ctx.facilities.indexOf(row.facilityId) >= 0)));
    if (!mine) throw new AppError('職員が見つかりません。', 'NOT_FOUND');
    var role = Auth.roleKey(row.role);
    if (!self && ctx.role !== 'admin' && ['admin', 'hq'].indexOf(role) >= 0) Auth.assert(false, 'この職員の情報を変えられるのは管理者です。');
    var list = awayValue(u.away, { email: email, role: role, facilityId: U.str(row.facilityId) }, row, ctx.email);
    var before = U.parseJson(row.away, []);
    if (JSON.stringify(before) !== JSON.stringify(list)) {
      Db.update('users', email, { away: list, updatedAt: now(), updatedBy: ctx.email });
      History.add(ctx, 'users', email, row.facilityId, '不在のあいだ確認を任せる', { away: before }, { away: list }, ['away']);
      logAway(ctx, row, before, list);
    }
    return { email: email, away: list, coverageWarnings: coverageFor([U.str(row.facilityId)]) };
  }

  /** その園で、確認する人がいない書類（WS-A の Approval.coverage）→ 文の一覧 */
  function coverageFor(fids) {
    var out = [], seen = {};
    (fids || []).forEach(function (fid) {
      if (!fid || fid === 'ALL' || seen[fid]) return;
      seen[fid] = true;
      var gaps = [];
      try { gaps = Approval.coverage(fid) || []; } catch (e) { console.error('確認する人の点検: ' + e); gaps = []; }
      gaps.forEach(function (g) { var t = U.str(g && (g.text || g.label)); if (t && out.indexOf(t) < 0) out.push(t); });
    });
    return out.slice(0, 30);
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
      try { Shares.offboard(row.email || id, '職員の削除', { ctx: ctx, by: ctx.email }); } catch (e) { console.error('共有の見直し: ' + e); }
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
    var stoppedText = 'このアカウントは利用が止められているため、申請できません。管理者にお問い合わせください。';
    if (before && !before.deleted) {
      var st = Auth.statusKey(before.status);
      if (st === 'active') return { status: 'active' };
      if (st === 'stopped') throw new AppError(stoppedText, 'STOPPED');
    }
    // 利用を止めたあとに削除された人も、申請からは戻れない（園長・本部が承認すると、管理者だけの再開を飛ばせてしまうため。spec 4.3）
    if (wasDeleted && (Auth.statusKey(before.status) === 'stopped' || Auth.leftOver(before))) throw new AppError(stoppedText, 'STOPPED');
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

  /**
   * 名簿の文章・写真から行を取り出す（master.ai。spec 1.3）。名簿は名前を読み取るためのものなので、名前の置き換えはせずにそのまま送る。
   * 法人の設定 aiRoster と、使う人が毎回その場で選んだこと（consent:true）が要る。権限の確かめが先（権限がなければ FORBIDDEN）
   */
  function aiImport(p, ctx) {
    var def = KIND_DEFS[p.kind];
    if (!def) throw new AppError('登録する種類を選んでください。');
    Auth.assert(ctx.can[KIND_PERM[p.kind]], def.label + 'をまとめて登録する権限がありません。');
    if (p.kind !== 'facilities' && p.facilityId) Auth.assertFacility(ctx, p.facilityId);
    if (!Settings.bool('aiRoster')) throw new AppError(ERROR_TEXT.ROSTER_AI_OFF, 'ROSTER_AI_OFF');
    if (p.consent !== true) throw new AppError(ERROR_TEXT.NEEDS_CONSENT, 'NEEDS_CONSENT', { kind: 'roster' });
    var text = U.str(p.text);
    var files = (p.files || []).filter(function (f) { return f && f.dataUrl; });
    if (!text.trim() && !files.length) throw new AppError('名簿や一覧の文章を貼り付けるか、写真を選んでください。');
    var logFacility = p.kind !== 'facilities' && p.facilityId ? p.facilityId : (ctx.facilityId || '本部');
    var send = { unmasked: 'roster', facilityIds: logFacility === '本部' ? [] : [logFacility] };
    if (files.length) send.files = 'consented';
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
      res = Ai.chat([{ role: 'user', content: files.length ? Ai.contentWithFiles(prompt, files) : prompt }], { feature: 'import', json: true, send: send });
      data = U.extractJson(res.text);
    } catch (e) {
      Logs.ai(ctx, { feature: def.label + 'をAIで登録', facilityId: logFacility, instruction: def.label + 'の一覧を取り出す（名前の置き換えなし）', input: input, output: res ? res.text : undefined, res: res, err: e });
      throw e;
    }
    Logs.ai(ctx, {
      feature: def.label + 'をAIで登録', facilityId: logFacility, instruction: def.label + 'の一覧を取り出す（名前の置き換えなし）',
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

  var TRANSITION_KINDS = { move: '異動', stop: '利用の停止', leave: '退職', resume: '利用の再開' };

  /**
   * 異動・停止・退職・再開（master.transition。spec 3.3・4.3・V6）
   *  move  ：ほかの園へ（facilityId・classIds）。前の園は pastFacilityIds に、外したクラスは前のクラス（pastClasses）に残す
   *  stop  ：利用を止める（休職など）
   *  leave ：退職。leftAt（退職の日＝その日まで使える）が先の日付なら、次の日の朝に毎晩の自動処理が止める。今日か過去なら、すぐ止める。行は消さない
   *          （名前は過去の記録に残るので、AIに送る前の置き換えに使い続ける）
   *  resume：利用を再開（管理者だけ）
   * 決まりは職員の画面（saveUser）と同じ（園長は自分の園の保育者・主任、本部は担当する園の園長まで、自分の手続きはできない）。
   * dryRun：何も変えずに、画面の確かめの文（preview）と外す共有の数（shares）を返す。
   * 職員の行はロックの中で書き（短く）、共有はロックの外で 20 秒まで外す。のこりは shares.step と毎晩の自動処理
   * → { kind, revoked, remaining, failed, preview, toast, status }
   */
  function transition(p, ctx) {
    var kind = U.str(p.kind);
    if (!TRANSITION_KINDS[kind]) throw new AppError('手続きの種類（異動・利用の停止・退職・再開）を選んでください。');
    Auth.assert(ctx.can.manageUsers, '職員の手続きができるのは園長・本部・管理者です。');
    var email = U.str(p.email).trim().toLowerCase();
    if (email && email === ctx.email) throw new AppError('自分自身の手続きはできません。ほかの管理者に頼んでください。', 'FORBIDDEN');
    var u = email ? Db.get('users', email) : null;
    // いない人・担当していない園の人は、同じ答え（ほかの園の職員がいるかを探られないように）
    var mine = !!u && !u.deleted && (ctx.role === 'admin' || ctx.facilities.indexOf(u.facilityId) >= 0);
    if (!mine) throw new AppError('職員が見つかりません。', 'NOT_FOUND');
    var role = Auth.roleKey(u.role);
    if (ctx.role !== 'admin') {
      if (['admin', 'hq'].indexOf(role) >= 0) Auth.assert(false, 'この職員の手続きができるのは管理者です。');
      if (assignableRoles(ctx).indexOf(role) < 0) Auth.assert(false, 'この職員（' + ROLE_DEFS[role].label + '）の手続きができるのは本部・管理者です。');
    }
    var st = Auth.statusKey(u.status);
    var today = U.today();
    var facName = function (id) { var f = id ? Db.get('facilities', id) : null; return f ? f.name : '前の園'; };
    var patch = {}, preview = [];
    if (kind === 'resume') {
      Auth.assert(ctx.role === 'admin', '利用を再開できるのは管理者です。');
      if (st === 'active') throw new AppError('この職員は、いま利用中です。', 'INVALID_STATE');
      patch.status = USER_STATUS.active;
      if (U.str(u.leftAt) && U.str(u.leftAt) <= today) patch.leftAt = '';   // 退職の日が過ぎたままだと、毎晩また止まるので消す
      preview.push('利用を再開すると、この人はまたアプリを使えます。ドライブの共有は、記録を開いたときに必要な分だけ付けなおします。');
    } else if (kind === 'move') {
      var to = U.str(p.facilityId);
      if (role === 'hq' || role === 'admin') throw new AppError('本部・管理者の担当する園は、職員の画面の「担当する園」で変えます。');
      var toFac = to && to !== 'ALL' ? Db.get('facilities', to) : null;
      if (!toFac || toFac.deleted) throw new AppError('異動先の園を選んでください。');
      if (to === U.str(u.facilityId)) throw new AppError('いまと同じ園です。異動先の園を選び直してください。');
      Auth.assertFacility(ctx, to);
      if (st !== 'active') throw new AppError('利用を止めている職員は、再開してから異動してください。', 'INVALID_STATE');
      var classes = U.list(p.classIds);
      if (classes.indexOf('*') >= 0) classes = ['*'];
      else if (classes.length) {
        var inFac = Db.all('classes').filter(function (c) { return !c.deleted && c.facilityId === to; }).map(function (c) { return c.id; });
        if (classes.some(function (id) { return inFac.indexOf(id) < 0; })) throw new AppError('担当クラスは、異動先の園のクラスから選んでください。');
        classes = classes.filter(function (id, i) { return classes.indexOf(id) === i; });
      }
      var pastFac = U.list(u.pastFacilityIds);
      if (u.facilityId && pastFac.indexOf(u.facilityId) < 0) pastFac.push(u.facilityId);
      var past = classHistory(u.pastClasses, u.facilityId, U.list(u.classIds), to, classes, today, true);
      patch = { facilityId: to, classIds: classes.join(','), pastFacilityIds: pastFac.join(','), movedAt: today };
      if (past !== null) patch.pastClasses = past;
      // 不在のあいだの任せは、前の園の主任・園長・本部に任せたもの。職員の情報の保存（saveUser）で園を変えたときと同じく、終わりにする
      if (activeAwayList(u.away).length) {
        patch.away = JSON.parse(JSON.stringify(U.parseJson(u.away, []))).map(function (a) { if (a && !a.ended) a.ended = true; return a; });
        preview.push('不在のあいだの確認の任せ（前の園の人へ）は、終わりにします。');
      }
      // 異動したあとは、前の園の記録は見られない（Access：読める園は異動先だけ）。記録そのものはアプリに残る
      preview.push(facName(u.facilityId) + 'の記録は見られなくなります（記録はアプリに残ります）。');
    } else if (kind === 'stop') {
      if (st === 'stopped') throw new AppError('この職員の利用は、もう止まっています。', 'INVALID_STATE');
      patch.status = USER_STATUS.stopped;
    } else {
      var la = U.str(p.leftAt).trim();
      if (la && !/^\d{4}-\d{2}-\d{2}$/.test(la)) throw new AppError('退職の日（契約の終わりの日）を正しく入れてください。');
      if (!la) la = today;
      patch.leftAt = la;
      if (la <= today) patch.status = USER_STATUS.stopped;
      else preview.push(U.dateJa(la) + 'まで使えます。次の日の朝に、毎晩の自動処理がこの人の利用を止めて、ドライブの共有を外します。');
    }
    // 外す共有の数：変えたあとの職員で、いまの共有を見直す（退職の日が先なら、その日まではまだ外さない）
    var after = clean(u);
    Object.keys(patch).forEach(function (k) { after[k] = patch[k]; });
    // 共有を外す時間は、台帳にない前の版の共有をさがす時間もふくめて 20 秒まで（のこりは shares.step と毎晩の自動処理）
    var shareStart = Date.now();
    var bad = kind === 'resume' ? [] : Shares.unjustified(Shares.liveRowsFor(email), after);
    // 台帳にない、この人への記録のファイルの共有（前の版で共有したもの）も、同じ決まりで外す（「今までの共有を調べる」の前でも。
    // 前は台帳の共有だけを数えて「0件」と出し、前の版の共有はそのまま残っていた。統合のときの見直し）
    var legacy = kind === 'resume' ? { items: [], ok: true, partial: false } : Shares.untrackedFor(email, after, 8000);
    var nShares = bad.length + legacy.items.length;
    var stopping = !!patch.status && patch.status === USER_STATUS.stopped;
    if (stopping) preview.unshift('利用を止めると、この人に共有していたドライブのファイル（' + nShares + '件）も見られなくなります。');
    else if (kind === 'move') preview.push(nShares ? 'ドライブで共有しているファイル ' + nShares + '件の共有を外します。' : 'ドライブで共有しているファイルで、外すものはありません。');
    if (kind === 'leave') preview.push('名前は、過去の記録に残るため、AIに送る前の置き換えに引き続き使います。');
    // 設定「残す共有」に入っている人は、どの手続きでもドライブの共有を外さない（先に知らせる）
    if (kind !== 'resume' && Shares.keepList().indexOf(email) >= 0) {
      preview.push('この人は、設定の「残す共有（バックアップの管理者など）」に入っているので、ドライブの共有は外しません。外すときは、先に設定の「残す共有」から消してください。');
    }
    // フォルダ・データのスプレッドシートの人への共有（報告だけ。アプリは外さない。spec 1.4）が残っていれば、先に知らせる
    // （止めた人がフォルダからファイルを開けるままにならないように。/shares の「止めた職員のフォルダの共有」にも出る）
    var folderShares = kind === 'resume' ? [] : Shares.reportedFor(email);
    if (folderShares.length) {
      preview.push('この人には、アプリのフォルダかデータのスプレッドシートの共有が ' + folderShares.length + '件あります。これはアプリでは外しません。' +
        (ctx.role === 'admin' ? 'いらなければ、ドライブで外してください（「ドライブの共有」の画面の「報告だけ」）。' : 'いらなければ、管理者にドライブで外してもらってください。'));
    }
    // 「今までの共有を調べる」をまだ確かめていない：台帳のない前の版の共有（ファイルの共有）は、この手続きでは外れない（先に知らせる。
    // 「0件」だけを見て、もう見られないと思わないように。統合のときの見直し）
    var scan = kind === 'resume' ? null : Shares.scanState();
    var askScan = ctx.role === 'admin' ? '設定の「ドライブの共有」で、今までの共有を調べて外してください。' : '管理者に、設定の「ドライブの共有」で今までの共有を調べてもらってください。';
    if (kind !== 'resume' && (!legacy.ok || legacy.partial)) {
      // ドライブで調べられなかった・調べきれなかった：前の版の共有が残ることがある（「0件」だけを見て、もう見られないと思わないように）
      preview.push('ドライブで前の版の共有を' + (legacy.ok ? '調べきれなかったので' : '調べられなかったので') + '、前の版のときに共有したファイルは、この手続きでは外れないことがあります。' + askScan);
    } else if (kind !== 'resume' && !(scan && scan.confirmedAt)) {
      preview.push('「今までの共有を調べる」がまだです。この人に前の版で共有した記録のファイルは、この手続きで外します（上の件数に入っています）。記録と結びつかないファイルの共有は、調べるまで残ることがあります。' + askScan);
    }
    // 確認する人がいなくなる書類（spec 1.1-4。職員の画面の保存と同じく、手続きでも先に知らせる。見直し1）：
    // 手続きのあとの職員でためしに数え、いまはない「確認する人がいない書類」を preview に出す（退職の日が先でも、その日のあとの形で）
    var allFids = Db.all('facilities').filter(function (f) { return !f.deleted; }).map(function (f) { return f.id; });
    var gaps0 = coverageFor(allFids);
    var simRow = Object.assign({}, u, patch, kind === 'leave' ? { status: USER_STATUS.stopped } : {});
    var gaps1 = Approval.withUsers_(function (row) { return U.str(row.email).trim().toLowerCase() === email ? simRow : null; }, function () { return coverageFor(allFids); });
    var newGaps = gaps1.filter(function (g) { return gaps0.indexOf(g) < 0; });
    if (newGaps.length) {
      var verb = kind === 'stop' ? '利用を止めると' : kind === 'leave' ? '退職すると' : kind === 'move' ? '異動すると' : '再開すると';
      // 「こすもす保育園：保育者が作った保育日誌・週案…」のように、園と作った人ごとにまとめる
      var grp = {}, order = [];
      newGaps.forEach(function (g) {
        var m = /^(.*作った)(.*)$/.exec(g), k = m ? m[1] : g;
        if (!grp[k]) { grp[k] = []; order.push(k); }
        if (m && m[2]) grp[k].push(m[2]);
      });
      preview.unshift(verb + '、確認（承認）できる人がいなくなる書類があります：' + order.map(function (k) { return k + grp[k].join('・'); }).join('／') +
        '。先に主任・園長を登録するか、「確認の流れ」を見直してください。');
    }
    if (p.dryRun) return { dryRun: true, kind: kind, preview: preview, shares: nShares, legacyShares: legacy.items.length, folderShares: folderShares.length, revoked: 0, remaining: 0, coverageWarnings: newGaps };

    // 職員の行（ロックの中で短く）。変更の記録には、変えた項目だけを残す
    var before = {};
    Object.keys(patch).forEach(function (k) { before[k] = u[k] === undefined ? '' : u[k]; });
    patch.updatedAt = now();
    patch.updatedBy = ctx.email;
    Db.update('users', email, patch);
    var fields = History.diff(before, patch).filter(function (k) { return ['updatedAt', 'updatedBy'].indexOf(k) < 0; });
    var action = TRANSITION_KINDS[kind] + (p.note ? '（' + U.truncate(p.note, 40) + '）' : '');
    History.add(ctx, 'users', email, patch.facilityId || u.facilityId, action, before, patch, fields);
    Logs.op(ctx, '職員の手続き：' + action, email, (u.name || email) + '：' + fields.join(','), u.facilityId);
    if (patch.away !== undefined) logAway(ctx, u, u.away, patch.away);
    // 共有を外す（ロックの外。20秒まで。のこりは shares.step と毎晩の自動処理）
    var r = { revoked: 0, remaining: 0, failed: 0 };
    if (nShares) {
      r = Shares.offboard(email, TRANSITION_KINDS[kind], { ctx: ctx, by: ctx.email, user: after, untracked: legacy,
        budgetMs: Math.max(0, Shares.STEP_MS - (Date.now() - shareStart)) });
    }
    var toast;
    // 共有していたファイルがなかったときは「0件の共有を外しました」と言わない
    // 外せなかった共有（ドライブのエラー）も「共有していたファイルはありませんでした」と言わない（見直し1・G2）
    var any = r.revoked || r.remaining || r.failed;
    if (stopping) toast = (kind === 'stop' ? '利用を止めました。' : '退職の手続きをしました。') + (any ? (r.revoked ? '共有していたファイル ' + r.revoked + '件の共有を外しました。' : '') : 'この人に共有していたファイルはありませんでした。');
    else if (kind === 'leave') toast = U.dateJa(patch.leftAt) + 'まで使えます（次の日の朝に利用を止めます）。';
    else if (kind === 'move') toast = facName(patch.facilityId) + 'に異動しました。' + (r.revoked ? '共有していたファイル ' + r.revoked + '件の共有を外しました。' : '');
    else toast = '利用を再開しました。';
    if (r.remaining) toast += 'のこり ' + r.remaining + '件は、このあと外します。';
    if (r.failed) toast += SHARE_FAILED_TEXT.replace('{n}', String(r.failed));
    // 手続きのあとに、確認する人がいない書類（職員の画面の保存と同じ coverageWarnings。画面が知らせる）
    return { kind: kind, revoked: r.revoked, remaining: r.remaining, failed: r.failed, preview: preview, toast: toast, status: Auth.statusKey(patch.status || u.status),
      coverageWarnings: coverageFor(allFids).filter(function (g) { return gaps0.indexOf(g) < 0; }) };
  }

  /** 外せなかった共有の知らせ（手続きの結果。画面はこの文があるとシートで出す） */
  var SHARE_FAILED_TEXT = 'ドライブの共有を外せなかったものが {n}件あります（このあと毎晩の自動処理がもう一度外します。外せないときは、アプリの設定の「ドライブの共有」に「外せなかった共有」として出ます）。';

  return {
    load: load, saveFacility: saveFacility, saveClass: saveClass, saveChild: saveChild, saveUser: saveUser, restorePatch: restorePatch, afterRestore: afterRestore,
    remove: remove, requestAccess: requestAccess, aiImport: aiImport, bulkSave: bulkSave, savePrefs: savePrefs,
    transition: transition, KIND_DEFS: KIND_DEFS, SCOPE_NONE: SCOPE_NONE, assignableRoles: assignableRoles
  };
})();

var GS_V_Master = '6.0.0';
