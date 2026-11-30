/**
 * ほいくAI — 園・クラス・職員・園児・園の資料の登録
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
    Auth.assertFacility(ctx, facilityId);
    if (!U.str(c.name).trim()) throw new AppError('クラス名を入れてください。');
    var item = {
      facilityId: facilityId, name: U.str(c.name).trim(), age: U.str(c.age), teachers: U.str(c.teachers),
      count: c.count === '' || c.count === undefined ? '' : Number(c.count) || 0, order: Number(c.order) || 99,
      active: c.active !== false, updatedAt: now(), updatedBy: ctx.email
    };
    var before = c.id ? Db.get('classes', c.id) : null;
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

  function saveChild(p, ctx) {
    var c = p.item || {};
    Auth.assert(ctx.can.manageChildren, '園児を登録できるのは主任・園長です。');
    var facilityId = c.facilityId || ctx.facilityId;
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

  function saveUser(p, ctx) {
    var u = p.item || {};
    Auth.assert(ctx.can.manageUsers, '職員を登録できるのは園長・本部・管理者です。');
    var email = U.str(u.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('メールアドレスを正しく入れてください。');
    var role = Auth.roleKey(u.role);
    var before = Db.get('users', email);
    var facilityId = U.str(u.facilityId);
    if (ctx.role !== 'admin') {
      if (role === 'admin' || role === 'hq') Auth.assert(false, '本部・管理者の役割を設定できるのは管理者です。');
      if (role === 'director') Auth.assert(ctx.role === 'hq', '園長の役割を設定できるのは本部・管理者です。');
      Auth.assertFacility(ctx, facilityId);
      if (before && before.facilityId) Auth.assertFacility(ctx, before.facilityId);
      if (before && ['admin', 'hq'].indexOf(Auth.roleKey(before.role)) >= 0) Auth.assert(false, 'この職員の情報を変えられるのは管理者です。');
    }
    if (role !== 'hq' && role !== 'admin' && !facilityId) throw new AppError('所属する園を選んでください。');
    var status = Auth.statusKey(u.status || 'active');
    // 止められている職員を「利用中」に戻せるのは管理者だけ（「元に戻す」で状態を戻せるのが管理者だけなのと同じ）。申請の承認（申請中→利用中）はできる
    if (ctx.role !== 'admin' && before && !before.deleted && Auth.statusKey(before.status) === 'stopped' && status !== 'stopped') {
      throw new AppError('利用を止めた職員を使えるように戻せるのは管理者です。管理者に頼んでください。', 'FORBIDDEN');
    }
    var item = {
      email: email, name: U.str(u.name).trim() || email, facilityId: facilityId, role: ROLE_DEFS[role].label,
      classIds: U.list(u.classIds).join(','), status: USER_STATUS[status],
      updatedAt: now(), updatedBy: ctx.email, deleted: false
    };
    // 本部の担当範囲と、利用記録を確認できる権限は管理者だけが決める。
    // 送られてきた項目だけを変える（送られていない項目は今の値のまま。複数の園の担当範囲が勝手に「すべて」にならないように）
    if (ctx.role === 'admin') {
      if (u.scope !== undefined) item.scope = scopeValue(u.scope);
      else if (!before) item.scope = '';
      if (u.auditor !== undefined) item.auditor = !!u.auditor;
      else if (!before) item.auditor = false;
      var auditor = u.auditor !== undefined ? !!u.auditor : !!(before && before.auditor);
      if (!auditor) item.auditScope = '';
      else if (u.auditScope !== undefined && scopeValue(u.auditScope)) item.auditScope = scopeValue(u.auditScope);
      else if (!before || !U.str(before.auditScope).trim()) item.auditScope = facilityId || '*';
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
    if (item.auditor && (!before || !before.auditor)) {
      Logs.op(ctx, '利用記録を確認する人を指名', email, '範囲：' + item.auditScope, facilityId);
    }
    return email;
  }

  /** 担当範囲の値をそろえる（* ＝すべて / 園IDのカンマ区切り / 空欄＝なし） */
  function scopeValue(v) {
    var s = U.str(v).trim();
    if (s === '*' || s === 'ALL' || s === 'すべて') return '*';
    var seen = {};
    return U.list(s).filter(function (id) { if (seen[id]) return false; seen[id] = true; return true; }).join(',');
  }

  function remove(p, ctx) {
    var kind = p.kind;
    var id = p.id;
    var row = Db.get(kind, id);
    if (!row) throw new AppError('見つかりません。', 'NOT_FOUND');
    if (kind === 'facilities') { Auth.assert(ctx.can.manageFacilities); if (ctx.role !== 'admin') Auth.assertFacility(ctx, id); }
    else if (kind === 'users') {
      Auth.assert(ctx.can.manageUsers);
      if (id === ctx.email) throw new AppError('自分自身は削除できません。');
      if (ctx.role !== 'admin') { Auth.assertFacility(ctx, row.facilityId); Auth.assert(['admin', 'hq'].indexOf(Auth.roleKey(row.role)) < 0); }
    } else if (kind === 'classes') { Auth.assert(ctx.can.manageClasses); Auth.assertFacility(ctx, row.facilityId); }
    else if (kind === 'children') { Auth.assert(ctx.can.manageChildren); Auth.assertFacility(ctx, row.facilityId); }
    else if (kind === 'materials') return Materials.remove(p, ctx);
    else throw new AppError('削除できない種類です。');
    Db.update(kind, id, { deleted: true, updatedAt: now(), updatedBy: ctx.email });
    History.add(ctx, kind, id, row.facilityId || row.id, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, KIND_DEFS[kind].label + 'を削除', id, row.name || id, row.facilityId || row.id);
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

  return {
    load: load, saveFacility: saveFacility, saveClass: saveClass, saveChild: saveChild, saveUser: saveUser,
    remove: remove, requestAccess: requestAccess, aiImport: aiImport, bulkSave: bulkSave, savePrefs: savePrefs,
    KIND_DEFS: KIND_DEFS
  };
})();

/** 園の資料（方針・年間計画・マニュアル・過去のおたよりなど） */
var Materials = (function () {
  var CATEGORIES = ['保育方針・理念', '年間計画・行事予定', 'マニュアル・手順', '過去のおたより・文書', '研修資料', 'その他'];

  function visible(ctx) {
    return Db.all('materials').filter(function (m) { return m.facilityId === 'ALL' || ctx.facilities.indexOf(m.facilityId) >= 0; });
  }

  function list(p, ctx) {
    var rows = visible(ctx).filter(function (m) { return p.deleted ? m.deleted : !m.deleted; });
    if (p.category) rows = rows.filter(function (m) { return m.category === p.category; });
    if (p.q) {
      var q = U.str(p.q).toLowerCase();
      rows = rows.filter(function (m) { return (m.title + ' ' + m.summary + ' ' + m.tags + ' ' + m.text).toLowerCase().indexOf(q) >= 0; });
    }
    rows.sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : -1; });
    return rows.map(function (m) {
      return { id: m.id, facilityId: m.facilityId, category: m.category, title: m.title, summary: m.summary, tags: m.tags, updatedAt: m.updatedAt, createdBy: m.createdBy, length: U.str(m.text).length, deleted: m.deleted };
    });
  }

  function get(p, ctx) {
    var m = Db.get('materials', p.id);
    if (!m || (m.facilityId !== 'ALL' && ctx.facilities.indexOf(m.facilityId) < 0)) throw new AppError('資料が見つかりません。', 'NOT_FOUND');
    var o = {};
    Object.keys(m).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = m[k]; });
    o.canEdit = canEdit(ctx, m);
    return o;
  }

  function canEdit(ctx, m) {
    if (m.facilityId === 'ALL') return ctx.can.manageCorp;
    return ctx.facilities.indexOf(m.facilityId) >= 0 && (m.createdBy === ctx.email || ctx.can.editOthers);
  }

  function save(p, ctx) {
    var m = p.item || {};
    var facilityId = m.facilityId || ctx.facilityId;
    if (facilityId === 'ALL') Auth.assert(ctx.can.manageCorp, '法人共通の資料を登録できるのは本部・管理者です。');
    else Auth.assertFacility(ctx, facilityId);
    if (!U.str(m.title).trim()) throw new AppError('タイトルを入れてください。');
    if (!U.str(m.text).trim()) throw new AppError('資料の内容を入れてください（文章の貼り付けか、ファイルの読み込み）。');
    var summary = U.str(m.summary);
    if (!summary && Ai.hasKey()) {
      try {
        var res = Ai.chat([{ role: 'user', content: '次の資料を、保育園の職員が後で探しやすいように120字以内で要約してください。要約だけを返してください。\n---\n' + U.truncate(m.text, 8000) }], { feature: 'summary' });
        summary = U.truncate(res.text.trim(), 200);
        Logs.ai(ctx, { feature: '資料の要約', facilityId: facilityId, instruction: '資料を要約', input: m.title, output: summary, res: res });
      } catch (e) {
        // 要約できなくても資料の保存は続ける（失敗は記録に残す）
        Logs.ai(ctx, { feature: '資料の要約', facilityId: facilityId, instruction: '資料を要約', input: m.title, err: e });
        summary = U.truncate(m.text, 120);
      }
    }
    var item = {
      facilityId: facilityId, category: CATEGORIES.indexOf(m.category) >= 0 ? m.category : 'その他', title: U.str(m.title).trim(),
      text: U.str(m.text), summary: summary || U.truncate(m.text, 120), tags: U.str(m.tags), fileUrl: U.str(m.fileUrl),
      updatedBy: ctx.email, updatedAt: U.now()
    };
    var before = m.id ? Db.get('materials', m.id) : null;
    if (before) {
      Auth.assert(canEdit(ctx, before), 'この資料を変えられるのは登録した人か、主任・園長です。');
      Db.update('materials', m.id, item);
      var b = {}, a = {};
      ['facilityId', 'category', 'title', 'text', 'summary', 'tags'].forEach(function (k) { b[k] = before[k]; a[k] = item[k]; });
      var changed = History.diff(b, a);
      if (changed.length) History.add(ctx, 'materials', m.id, facilityId, '更新', b, a, changed);
      Logs.op(ctx, '資料を更新', m.id, item.title, facilityId);
      return get({ id: m.id }, ctx);
    }
    item.id = U.id('D');
    item.createdBy = ctx.email;
    item.createdAt = U.now();
    item.deleted = false;
    Db.insert('materials', item);
    History.add(ctx, 'materials', item.id, facilityId, '作成', {}, { title: item.title, category: item.category }, ['title', 'category']);
    Logs.op(ctx, '資料を登録', item.id, item.title, facilityId);
    return get({ id: item.id }, ctx);
  }

  function remove(p, ctx) {
    var m = Db.get('materials', p.id);
    if (!m) throw new AppError('資料が見つかりません。', 'NOT_FOUND');
    Auth.assert(canEdit(ctx, m));
    Db.update('materials', m.id, { deleted: true, updatedAt: U.now(), updatedBy: ctx.email });
    History.add(ctx, 'materials', m.id, m.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '資料を削除', m.id, m.title, m.facilityId);
    return true;
  }

  return { list: list, get: get, save: save, remove: remove, CATEGORIES: CATEGORIES, canEdit: canEdit };
})();
