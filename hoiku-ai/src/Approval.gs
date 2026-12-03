/**
 * ほいくAI — 確認（承認）のしくみ：だれが確認できるか・確認の流れ・確認印・提出の前の確かめ
 *
 * 決まり（spec 1.1）
 *  ・作った人（メールアドレスでくらべる）は、自分の書類を確認できない。共有アカウント（クラスのiPadなど）は確認しない
 *  ・書類の種類ごとの確認の流れ（approveRoute.〜：any / director / both）。独自の書式は書式ごとの route（空欄は法人の決まり）
 *  ・1つの段は、その段を確認できる人のだれか1人が埋める。1人は、同じ段階・同じ版で1つの段だけ
 *  ・作った人の段は「作成」。園長が作った書類は、園長の段のかわりに「確認（園長作成のため）」（directorDocCheck の順で探す）
 *  ・不在のあいだ確認を任せる（職員の away）。不在の人は確認せず、任された人がその人の段を確認できる
 *  ・確認できる人がいなくても提出はできる（noApprover）。設定のチェックリストにも出す（coverage）
 * 確認は「開いた版」にだけ有効（version・cycle・stage が今の記録と同じ確認だけを数える）。
 * 確認は、その確認で埋めた段（slot）と同じ段にだけ数える。確認の途中で流れを変えても、前の流れの段の確認で今の段を埋めない（progress）。
 * どの関数も、ほかのファイルの中身は呼ばれたときに参照します。
 */
var Approval = {
  ROUTES: ['any', 'director', 'both'],
  ROUTE_LABELS: {
    any: '主任か園長のどちらか1人が確認したら完了',
    director: '園長が確認したら完了（主任は途中で確認できます）',
    both: '主任と園長の両方が確認したら完了'
  },
  /** 段の並び（同じ人が埋められる段が2つあるときは、先のものを選ぶ） */
  STEP_RANK: { check: 0, director: 1, any: 2, leader: 3 },
  /** 第一報をすぐ送るけがの程度 */
  SERIOUS_LEVEL: '受診が必要なけが',

  /**
   * 理由の文字数（直す・削除の理由は4文字以上）。スペース・句読点・かっこ・記号は数えない（「。。。。」は0文字）。
   * 画面（js_review の Review.reasonLen）も同じ文字を除く
   */
  REASON_SKIP: /[\s\u3000!-\/:-@\[-`{-~\u3001-\u3003\u3008-\u3011\u3014-\u301f\u30fb\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2010-\u2027\u2030-\u205e]/g,
  reasonLen: function (s) {
    return U.str(s).replace(Approval.REASON_SKIP, '').length;
  },
  /** 理由が4文字に足りなければ REASON_REQUIRED */
  assertReason: function (s) {
    if (Approval.reasonLen(s) >= 4) return;
    throw new AppError(U.str(s).trim() ? APPROVAL_TEXT.REASON_SHORT : ERROR_TEXT.REASON_REQUIRED, 'REASON_REQUIRED');
  },

  /* ---------- 確認の流れ ---------- */

  /** 書類の確認の流れ（any / director / both）。独自の書式は書式の route、空欄なら approveRoute.custom */
  route: function (docType, templateId) {
    var ok = function (v) { v = U.str(v).trim(); return Approval.ROUTES.indexOf(v) >= 0 ? v : ''; };
    if (docType === 'custom' && templateId && U.str(templateId).indexOf('builtin-') !== 0) {
      var t = Db.all('templates').filter(function (x) { return x.id === templateId; })[0];
      var own = t && !t.deleted ? ok(t.route) : '';
      if (own) return own;
    }
    return ok(Approval.routeSetting(docType)) || APPROVE_ROUTE_PRESET[docType] || 'any';
  },
  /**
   * 法人の決まりの確認の流れ（approveRoute.〜）。まだ設定のシートにない（v6 を公開して、v6への更新を始めるまでのあいだ）ときは、
   * 前の版の「園長が確認したら完了」（approveFlow=director）を守る（Setup.routeDefault。標準の any で主任が完了させないように。見直し1・G4）
   */
  routeSetting: function (docType) {
    var key = 'approveRoute.' + docType;
    return Settings.stored(key) === undefined ? Setup.routeDefault(docType) : Settings.get(key);
  },

  /** 段階（計画と振り返りのある書類は plan / review、ほかは ''） */
  stageOf: function (rec) {
    var dt = DOC_TYPES[rec && rec.docType] || {};
    if (!dt.stages) return '';
    return U.str(rec.stage) === 'review' ? 'review' : 'plan';
  },

  /* ---------- 人（職員のシートから。1回の実行の中では使い回す） ---------- */

  /** 不在のあいだ確認を任せる（away）のうち、今日かかっているもの → { to, from, until, reason } / null */
  activeAway: function (away, today) {
    var list = U.parseJson(away, []);
    if (!Array.isArray(list)) return null;
    today = today || U.today();
    for (var i = 0; i < list.length; i++) {
      var a = list[i] || {};
      var to = U.str(a.to).trim().toLowerCase();
      var from = U.str(a.from).slice(0, 10), until = U.str(a.until).slice(0, 10);
      if (!to || a.ended || a.cancelled) continue;
      if ((!from || from <= today) && (!until || until >= today)) return { to: to, from: from, until: until, reason: U.str(a.reason) };
    }
    return null;
  },

  people_: function () {
    var rows = Db.all('users');
    var today = U.today();
    var c = Approval._people;
    if (c && c.rows === rows && c.today === today) return c.data;
    var data = Approval.peopleOf_(rows, today);
    Approval._people = { rows: rows, today: today, data: data };
    return data;
  },

  /**
   * 職員の行を、ためしに変えたとして fn を動かす（職員の手続きの dryRun：止める・退職・異動のあとに、確認する人がいなくなる書類を先に知らせる。見直し1）。
   * patchFn(row) → 変えた行（変えないときは null）。シートには書かない
   */
  withUsers_: function (patchFn, fn) {
    var rows = Db.all('users');
    var today = U.today();
    var keep = Approval._people;
    var sim = rows.map(function (u) { return patchFn(u) || u; });
    Approval._people = { rows: rows, today: today, data: Approval.peopleOf_(sim, today) };
    try { return fn(); } finally { Approval._people = keep; }
  },

  peopleOf_: function (rows, today) {
    var byEmail = {}, list = [];
    rows.forEach(function (u) {
      var email = U.str(u.email).trim().toLowerCase();
      if (!email) return;
      var role = Auth.roleKey(u.role);
      var left = U.str(u.leftAt).slice(0, 10);
      var p = {
        email: email, name: u.name || email, role: role, roleLabel: ROLE_DEFS[role].label, title: U.str(u.title).trim(),
        facilityId: U.str(u.facilityId), shared: U.bool(u.shared),
        active: !u.deleted && Auth.statusKey(u.status) === 'active' && !(left && left < today),
        away: Approval.activeAway(u.away, today), row: u
      };
      byEmail[email] = p;
      list.push(p);
    });
    return { list: list, byEmail: byEmail, today: today, pools: {}, scopes: {} };
  },

  /** 本部・管理者が代理で確認できる園（Auth と同じ決まり） */
  approveScopeOf_: function (p) {
    var P = Approval.people_();
    if (!P.scopes[p.email]) P.scopes[p.email] = Auth.build(p.row).approveFacilities || [];
    return P.scopes[p.email];
  },

  /** 人を段の候補の形に */
  person_: function (p, extra) {
    var o = { email: p.email, name: p.name, role: p.role, roleLabel: p.roleLabel, title: p.title, proxy: '', delegateOf: '', delegateRole: '' };
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return o;
  },

  /**
   * その園で確認できる人 → { leaders, directors, proxies }（作った人を除くのは plan）
   *  leaders / directors：利用中で共有アカウントでない主任・園長（不在の人は除き、任された人を足す）
   *  proxies：approveScope でその園を指名された本部・管理者
   */
  pools_: function (facilityId) {
    var P = Approval.people_();
    if (P.pools[facilityId]) return P.pools[facilityId];
    var leaders = [], directors = [], proxies = [], absent = [];
    P.list.forEach(function (p) {
      if (!p.active || p.shared) return;
      if ((p.role === 'leader' || p.role === 'director') && p.facilityId === facilityId) {
        if (p.away) { absent.push(p); return; }
        (p.role === 'leader' ? leaders : directors).push(Approval.person_(p));
      } else if ((p.role === 'hq' || p.role === 'admin') && !p.away) {
        if (Approval.approveScopeOf_(p).indexOf(facilityId) >= 0) proxies.push(Approval.person_(p, { proxy: 'hq' }));
      }
    });
    // 不在の人の段は、任された人が確認できる（任された人は、その園の主任・園長か、その園を担当する本部）
    absent.forEach(function (x) {
      var d = Approval.delegateFor_(x, facilityId);
      if (!d) return;
      var list = x.role === 'leader' ? leaders : directors;
      if (list.some(function (q) { return q.email === d.email; })) return;
      list.push(Approval.person_(d, { proxy: 'delegate', delegateOf: x.name, delegateRole: x.title || x.roleLabel, delegateOfRole: x.role }));
    });
    var out = { leaders: leaders, directors: directors, proxies: proxies, absent: absent };
    P.pools[facilityId] = out;
    return out;
  },

  /** 不在の人（x：people_ の人）の確認を任された人（利用中・共有でない・不在でない・その園の主任・園長か、その園を担当する本部）→ 人 / null */
  delegateFor_: function (x, facilityId) {
    if (!x || !x.away) return null;
    var d = Approval.people_().byEmail[x.away.to];
    if (!d || !d.active || d.shared || d.away || d.email === x.email) return null;
    // 本部は「担当する園」（記録を扱う範囲 recordScope）にその園がある人だけ（WS-B の Master.assertDelegate と同じ。
    // 「所属する園」だけの本部は記録を見られないので、任された人として数えない）
    var fits = ((d.role === 'leader' || d.role === 'director') && d.facilityId === facilityId) ||
      (d.role === 'hq' && Access.recordScope(Auth.build(d.row)).indexOf(facilityId) >= 0);
    return fits ? d : null;
  },

  /**
   * ホームのお知らせ「12/3〜12/5 は 主任 美香さんが園長の確認を代わりにします」（spec 4.2 不在のあいだ）→ [{ facilityId, text, me }]
   * 出すのは、不在の人・任された人・その園の主任・園長（今日かかっている任せだけ）。me：自分が任された人
   */
  delegations: function (ctx) {
    if (!ctx || ctx.shared) return [];
    var P = Approval.people_();
    var me = U.str(ctx.email).toLowerCase();
    var md = function (s) { s = U.str(s); return /^\d{4}-\d{2}-\d{2}/.test(s) ? Number(s.slice(5, 7)) + '/' + Number(s.slice(8, 10)) : ''; };
    var out = [];
    P.list.forEach(function (x) {
      if (!x.away || !x.active || x.shared || (x.role !== 'leader' && x.role !== 'director')) return;
      var d = Approval.delegateFor_(x, x.facilityId);
      if (!d) return;
      var near = (ctx.role === 'leader' || ctx.role === 'director') && U.str(ctx.facilityId) === x.facilityId;
      if (x.email !== me && d.email !== me && !near) return;
      var from = md(x.away.from), until = md(x.away.until);
      var span = from && until ? (from === until ? from + ' は' : from + '〜' + until + ' は') : until ? until + 'までは' : from ? from + 'から' : 'いまは';
      out.push({ facilityId: x.facilityId, me: d.email === me, text: span + ' ' + d.name + 'さんが' + (x.title || x.roleLabel) + 'の確認を代わりにします' });
    });
    return out;
  },

  /**
   * 確認する人がいない書類のある園（クラス・職員の画面の札。spec 1.1-4）→ [{ facilityId, facilityName, count, labels }]
   * 見るのは、その園の職員を扱える人（管理者・本部・園長）の担当の園だけ
   */
  coverageFor: function (ctx) {
    if (!ctx || !(ctx.can && (ctx.can.manageUsers || ctx.can.manageFacilities || ctx.can.settings) || ctx.role === 'director')) return [];
    var facs = ctx.role === 'admin' ? null : (ctx.facilities || []);
    var by = {}, order = [];
    Approval.coverage().forEach(function (g) {
      if (facs && facs.indexOf(g.facilityId) < 0) return;
      if (!by[g.facilityId]) { by[g.facilityId] = { facilityId: g.facilityId, facilityName: g.facilityName, count: 0, labels: [] }; order.push(g.facilityId); }
      var f = by[g.facilityId];
      f.count++;
      if (f.labels.indexOf(g.label) < 0) f.labels.push(g.label);
    });
    return order.map(function (k) { return by[k]; });
  },

  /** 職員の役割（いまの役割。見つからないときは保育者） */
  roleOf: function (email) {
    var p = Approval.people_().byEmail[U.str(email).toLowerCase()];
    return p ? p.role : 'staff';
  },

  /**
   * この記録の確認の段 → { route, creatorRole, slots:[{ step, id, label, pool, required, waived, why, accepts }], noApprover }
   *  pool：その段を埋められる人（作った人は入らない）
   *  id：段の名前（確認の記録の slot）。「確認」の段は、埋められる人の組で分ける（check:L 主任から・check:H 代理の本部から）。
   *      確認は、記録した段と同じ id の段にだけ数える（Approval.progress。流れを途中で変えたときに、前の段の確認で今の段を埋めない）
   *  waived：「作成」など、埋めなくてよい段（印刷・画面の表示用。保存はしない）
   */
  plan: function (rec, opts) {
    var route = Approval.route(rec.docType, rec.templateId);
    var P = Approval.pools_(rec.facilityId);
    var creator = U.str(rec.createdBy).toLowerCase();
    var creatorRole = Approval.roleOf(creator);
    // 共有アカウントで書いた書類は、記入者として名前を選んだ人（この記録のどの保存の記入者も）を段に入れない（Approval.writtenBy と同じくらべ方）
    var writers = Approval.writersOf(rec);
    // 直した人は確認できない設定（approverEdit=strict）：今回直した人（記録の行の facets.ed）も段に入れない（見直し1）。
    // 作った人と同じく、その段はほかの人へ（spec 1.1-2 の順：主任 → 代理の本部 → 確認できる人なし）。候補・お知らせにも出ない
    // opts.keepEditors：差し戻し・提出の取り消し・開き直しのできる人を決めるとき（直した人も、この書類の確認の段の人のまま）
    var strictEd = U.str(Settings.get('approverEdit')).trim() === 'strict';
    var ed = !(opts && opts.keepEditors) && strictEd && rec.facets && Array.isArray(rec.facets.ed) ? rec.facets.ed : [];
    // opts.addEd：この人がいま直して保存したとしたら（確認する人の「保存して確認」の前の知らせ。Approval.afterEdit）
    if (strictEd && opts && opts.addEd) ed = ed.concat([Approval.edKey(opts.addEd)]);
    var excl = function (list) {
      return list.filter(function (x) { return x.email !== creator && !Approval.nameHit_(writers, x.name) && !(ed.length && ed.indexOf(Approval.edKey(x.email)) >= 0); });
    };
    var L = excl(P.leaders), D = excl(P.directors), H = excl(P.proxies);
    // 園長はいるが、今回直したため（strict）段に入れない：「園長がいないため」ではなく「園長が直したため」と出す
    var noD = ed.length && P.directors.some(function (x) { return x.email !== creator && ed.indexOf(Approval.edKey(x.email)) >= 0; }) ? '確認（園長が直したため）' : '確認（園長がいないため）';
    var hqFirst = U.str(Settings.get('directorDocCheck')).trim() === 'hq';
    // 「確認」の段と、園長のいない園の園長の段：leader（標準）なら主任 → 代理の本部、hq なら本部 → 主任。どちらもいなければ確認できる人なし
    var chain = hqFirst ? (H.length ? H : L) : (L.length ? L : H);
    var chainKind = chain === L && L.length ? 'L' : 'H';
    var slots = [];
    var slot = function (step, label, pool, required, accepts, kind) {
      slots.push({ step: step, id: step === 'check' ? 'check:' + (kind || chainKind) : step, label: label, pool: pool, required: required, waived: false, why: '', accepts: accepts || [step] });
    };
    var waived = function (step, label, why) {
      slots.push({ step: step, id: step, label: label, pool: [], required: false, waived: true, why: why, accepts: [] });
    };
    var byDirector = creatorRole === 'director', byLeader = creatorRole === 'leader';
    if (route === 'any') {
      if (byDirector) { waived('director', '園長', 'creator'); slot('check', '確認（園長作成のため）', chain, true); }
      else if (L.length || D.length) slot('any', '主任か園長', D.concat(L), true, ['leader', 'director']);
      else slot('check', '確認（代理）', H, true, null, 'H');
    } else if (route === 'director') {
      if (byDirector) { waived('director', '園長', 'creator'); slot('check', '確認（園長作成のため）', chain, true); }
      else if (D.length) {
        if (byLeader && !L.length) waived('leader', '主任', 'creator');
        else if (L.length) slot('leader', '主任（途中の確認）', L, false);
        slot('director', '園長', D, true);
      } else slot('check', noD, chain, true);
    } else {
      var top = byDirector ? { step: 'check', label: '確認（園長作成のため）', pool: chain }
        : D.length ? { step: 'director', label: '園長', pool: D }
          : { step: 'check', label: noD, pool: chain };
      if (byDirector) waived('director', '園長', 'creator');
      var union = {};
      L.concat(top.pool).forEach(function (x) { union[x.email] = true; });
      if (!L.length) waived('leader', '主任', byLeader ? 'creator' : 'none');
      // 1人は1つの段だけ：主任の段と上の段を埋められる人が1人しかいないときは、その人が上の段を埋め、主任の段は省く（spec 1.1-2 の 2）
      else if (Object.keys(union).length < 2) waived('leader', '主任', byLeader ? 'creator' : 'one-person');
      else slot('leader', '主任', L, true);
      slot(top.step, top.label, top.pool, true);
    }
    var noApprover = slots.some(function (s) { return s.required && !s.waived && !s.pool.length; });
    return { route: route, creatorRole: creatorRole, slots: slots, noApprover: noApprover };
  },

  /**
   * 確認できる人がいない（plan.noApprover）わけ → 'edited'（確認する人はいるが、今回直したため段に入れない。approverEdit=strict）/
   * 'none'（主任・園長・代理の本部が登録されていない・作った人や記入者しかいない）/ ''（確認できる人がいる）。
   * 管理者へのお知らせ（Notify.noApprover）と画面の文を分けるため（見直し2・G1）
   */
  noApproverWhy: function (rec) {
    if (!rec || !Approval.plan(rec).noApprover) return '';
    return Approval.plan(rec, { keepEditors: true }).noApprover ? 'none' : 'edited';
  },

  /**
   * 確認待ちの記録の段の候補（内容を書く前と書いたあとをくらべる：RecordLife.tellWaiting）
   * → { noApprover, all（段のどこかの候補）, open（まだ埋まっていない、必ず要る段の候補） }。メールアドレス（画面には出さない）
   */
  waitPools: function (rec) {
    var plan = Approval.progress(rec, Approval.plan(rec));
    var all = [], open = [];
    plan.slots.forEach(function (s) {
      if (s.waived) return;
      s.pool.forEach(function (x) {
        if (all.indexOf(x.email) < 0) all.push(x.email);
        if (s.required && !s.entry && open.indexOf(x.email) < 0) open.push(x.email);
      });
    });
    return { noApprover: plan.noApprover, all: all, open: open };
  },

  /**
   * 直した人は確認できない設定（approverEdit=strict）で、この人がいま内容を直して保存したら、だれが確認するか
   * （確認する人の「直したところがまだ保存されていません」の知らせ。保存すると版が上がるので、今の版の確認は数えない）
   * opts.reopen：確認済みの書類を「自分で直す（再確認待ちにする）」で開き直して直したら（開き直しは新しい提出の回で、
   * 「今回直した人」は空から数え直す：RecordLife.reopen）。開き直しの画面で、先に知らせるため（見直し3・G1）
   * → { candidates（名前）, noApprover }
   */
  afterEdit: function (rec, email, opts) {
    var probe = Object.assign({}, rec, { version: (Number(rec.version) || 1) + 1 });
    if (opts && opts.reopen) {
      probe.status = 'recheck';
      probe.cycle = (Number(rec.cycle) || 0) + 1;
      probe.facets = Object.assign({}, rec.facets && typeof rec.facets === 'object' ? rec.facets : {}, { ed: [] });
    }
    var plan = Approval.progress(probe, Approval.plan(probe, { addEd: email }));
    return { candidates: Approval.candidates(probe, plan), noApprover: !!plan.noApprover };
  },

  /**
   * 今の版・提出の回・段階の確認（この中で、今の段に合うものだけが数える：Approval.progress）。
   * 数えない印（stale：確認の流れが変わり、今の段に合わなかった確認。確認済みにしたときにつける）のついた確認は入れない
   */
  current: function (rec) {
    // 差し戻し・提出の取り消しで下書きになった回の確認は、もう数えない（出し直すと次の回。印・段の表示にも出さない。見直し1）
    if (rec.status === 'draft' || rec.status === 'returned') return [];
    var v = Number(rec.version) || 1, cy = Number(rec.cycle) || 0, st = Approval.stageOf(rec);
    return (rec.approvals || []).filter(function (a) {
      return a && a.type === 'approve' && !a.stale && Number(a.version) === v && (Number(a.cycle) || 0) === cy && U.str(a.stage) === st;
    });
  },

  /**
   * 確認（a）が、段（s）の確認として数えるか：確認したときの段の id（a.slot）が今の段の id と同じとき。
   * slot のない前の形の確認は、段の名前（a.step）をその段が受けつけるとき（今までと同じ）
   */
  fits_: function (a, s) {
    var id = U.str(a && a.slot);
    if (id) return id === s.id;
    return s.accepts.indexOf(U.str(a && a.step)) >= 0;
  },

  /**
   * 段ごとに、埋まっているか（slot.entry）を、今の確認の流れ（plan）でくらべて入れる。
   * 数えるのは、今の段と同じ段で記録した、作った人・記入者でない人の確認だけ（1人は1つの段だけ）。
   * 確認の流れを途中で変えた（「おすすめに戻す」も）・職員が変わって段が変わったときの、前の段の確認は数えない（plan.stale）。
   * → plan（complete：必ず要る段がそろった・entries：数える確認・stale：数えない確認・waiting：確認待ちの状態）
   */
  progress: function (rec, plan) {
    var all = Approval.current(rec);
    var creator = U.str(rec.createdBy).trim().toLowerCase();
    var writers = Approval.writersOf(rec);
    var used = [], who = {};
    plan.slots.forEach(function (s) {
      s.entry = null;
      if (s.waived) return;
      for (var i = 0; i < all.length; i++) {
        var a = all[i], e = U.str(a.email).trim().toLowerCase();
        if (used.indexOf(a) >= 0 || who[e] || e === creator || Approval.nameHit_(writers, a.name)) continue;
        if (!Approval.fits_(a, s)) continue;
        used.push(a); who[e] = true; s.entry = a;
        break;
      }
    });
    plan.complete = plan.slots.every(function (s) { return s.waived || !s.required || s.entry; });
    plan.entries = all.filter(function (a) { return used.indexOf(a) >= 0; });
    plan.stale = all.filter(function (a) { return used.indexOf(a) < 0; });
    // 確認待ちで段がもうそろっている：流れが途中で変わって止まっている（Approval.pick の finish で、段の候補が確認済みにする）
    plan.waiting = STATUS_WAITING.indexOf(rec.status) >= 0;
    return plan;
  },

  /** 数えない確認（流れが変わる前の段の確認）を画面に出す形（名前だけ）→ [{ label, at }] */
  staleOf: function (plan) {
    return ((plan && plan.stale) || []).map(function (a) { return { label: Approval.stampLabel(a), at: U.str(a.at) }; });
  },

  /**
   * この人が今の版で埋められる段 → { slot, person, add } / { already: true }（この版の今の段をもう確認した）/ {}（埋められる段がない）
   * 必ず要る段を先に、同じなら 確認 → 園長 → どちらか → 主任 の順。ただし、この人がその段を埋めると、残りの必ず要る段を
   * ほかの人で埋められなくなるときは、次の段にする（例：主任が園長に任せていて、園長が2人いる「両方」の流れ。
   * 先に確認した園長は主任の段（主任代理）を埋め、園長の段は副園長が埋める）。
   * 同じ人が自分の役割と任された人の両方で入っているときは、自分の役割で（「どちらか」の段で、主任の確認を園長代理にしない）。
   * 数えない確認（plan.stale：流れが変わる前の段の確認）は「もう確認した」に入れない（今の段をもう一度確認できる）
   */
  pick: function (plan, email) {
    email = U.str(email).toLowerCase();
    var done = {};
    (plan.entries || []).forEach(function (e) { done[U.str(e.email).toLowerCase()] = true; });
    var mineIn = function (s) { return s.pool.filter(function (x) { return x.email === email; }); };
    var best = function (list) { return list.filter(function (x) { return !x.proxy; })[0] || list[0]; };
    // 必ず要る段は今の流れの確認でそろっているのに、確認待ちのまま（確認の流れを途中で変えた・「おすすめに戻す」・職員が変わった）：
    // 段の候補なら、だれでも確認済みに仕上げられる（だれも仕上げられないと、だれの確認待ちにも出ずに止まるため）。
    // まだ埋まっていない「なくてもよい段」をこの人が埋められるときは、その段の確認として足す（add）。ほかは確認を足さない
    if (plan.complete && plan.waiting) {
      if (!done[email]) {
        var opt = plan.slots.filter(function (s) { return !s.waived && !s.entry && mineIn(s).length; })[0];
        if (opt) return { slot: opt, person: best(mineIn(opt)), finish: true, add: true };
      }
      var any = plan.slots.filter(function (s) { return !s.waived && mineIn(s).length; })[0];
      if (!any) return {};
      return { slot: any, person: best(mineIn(any)), finish: true, add: false, mine: !!done[email] };
    }
    if (done[email]) return { already: true };
    var open = plan.slots.filter(function (s) {
      return !s.waived && !s.entry && s.pool.some(function (x) { return x.email === email; });
    });
    open.sort(function (a, b) {
      if (a.required !== b.required) return a.required ? -1 : 1;
      return Approval.STEP_RANK[a.step] - Approval.STEP_RANK[b.step];
    });
    if (!open.length) return {};
    var need = plan.slots.filter(function (s) { return !s.waived && !s.entry && s.required; });
    var s = open.filter(function (c) {
      return Approval.fillable_(need.filter(function (x) { return x !== c; }), email, done);
    })[0] || open[0];
    return { slot: s, person: best(mineIn(s)), add: true };
  },

  /**
   * 段（slots）を、それぞれちがう人で埋められるか。except と done（この版でもう確認した人）は数えない。
   * 段は多くても3つなので、小さな組み合わせの探し方（増加道）で十分
   */
  fillable_: function (slots, except, done) {
    var match = {};
    var place = function (i, seen) {
      var pool = slots[i].pool;
      for (var k = 0; k < pool.length; k++) {
        var e = pool[k].email;
        if (e === except || done[e] || seen[e]) continue;
        seen[e] = true;
        if (match[e] === undefined || place(match[e], seen)) { match[e] = i; return true; }
      }
      return false;
    };
    for (var i = 0; i < slots.length; i++) if (!place(i, {})) return false;
    return true;
  },

  /** この人は、この記録のどれかの段の候補か（すでに埋まった段も入れる。差し戻し・提出の取り消しの判断用） */
  inPlan: function (plan, email) {
    email = U.str(email).toLowerCase();
    return plan.slots.some(function (s) { return s.pool.some(function (x) { return x.email === email; }); });
  },

  /** 確認の記録に入れる段の名前（「どちらか」の段は、その人の役割で主任／園長） */
  stepOf: function (slot, person) {
    if (slot.step !== 'any') return slot.step;
    var r = person.proxy === 'delegate' ? person.delegateOfRole : person.role;
    return r === 'director' ? 'director' : 'leader';
  },

  /** 確認の段（画面の「提出 → 主任 美香 ✓ → 園長（まだ）」）→ [{ step, label, state:'done'|'waiting'|'waived', names, at }] */
  steps: function (rec, plan) {
    if (!rec) return [];
    plan = plan || Approval.progress(rec, Approval.plan(rec));
    return plan.slots.map(function (s) {
      return {
        step: s.step, label: s.label, state: s.waived ? 'waived' : s.entry ? 'done' : 'waiting', required: s.required,
        // 候補の名前は1回ずつ（自分の役割と任された人の両方で入っている人を2回出さない）
        names: s.entry ? [Approval.stampLabel(s.entry)] : s.waived ? [] : s.pool.map(function (x) { return x.name; }).filter(function (n, i, a) { return a.indexOf(n) === i; }),
        at: s.entry ? s.entry.at : '', waivedText: s.waived && s.why === 'creator' ? '作成' : ''
      };
    });
  },

  /**
   * この記録を確認できる人の名前（まだ埋まっていない、必ず要る段の候補）。
   * 段はそろっているのに確認待ちのまま（流れが途中で変わった）なら、確認済みにできる段の候補のだれでも
   */
  candidates: function (rec, plan) {
    if (!rec) return [];
    plan = plan || Approval.progress(rec, Approval.plan(rec));
    var ready = plan.complete && plan.waiting;
    var out = [];
    plan.slots.forEach(function (s) {
      if (s.waived || (!ready && (s.entry || !s.required))) return;
      s.pool.forEach(function (x) { if (out.indexOf(x.name) < 0) out.push(x.name); });
    });
    return out;
  },

  /**
   * 共有アカウント（クラスのiPadなど）で書いた書類の記入者が、この人か（記入者は名前で残る：WS-E の writerName）。
   * 作った人（createdBy）は iPad なので、記入者として名前を選んだ人も「自分の書類」として確認させない。名前は空白をのぞいてくらべる
   */
  writtenBy: function (rec, ctx) {
    return !!ctx && Approval.nameHit_(Approval.writersOf(rec), ctx.name);
  },
  /**
   * この記録の記入者の名前（くらべる形）：いまの記入者と、前の保存の記入者（記録の行の facets.wr。RecordLife.writersAfter）。
   * 共有の端末で、あとから別の人が記入者を選んで保存しても、前に書いた人は確認できないまま（見直し1）
   */
  writersOf: function (rec) {
    var out = [];
    var add = function (n) { n = Approval.squash_(n); if (n && out.indexOf(n) < 0) out.push(n); };
    add(rec && rec.writerName);
    var wr = rec && rec.facets && rec.facets.wr;
    if (Array.isArray(wr)) wr.forEach(add);
    return out;
  },
  /**
   * 記入者の名前が、この人の名前か（見直し1）：同じ名前のほか、記入者として書いた名前が登録の名前の一部（「美香」「小林」）、
   * 登録の名前をふくむ（「主任 美香先生」）ときも本人とみなす（2文字以上。確認できない側に寄せる。記入者は書いた文字のため）
   */
  nameHit_: function (writers, name) {
    var n = Approval.squash_(name);
    if (!n) return false;
    return (writers || []).some(function (w) {
      if (!w) return false;
      if (w === n) return true;
      // 「ゆり先生」「美香さん」：呼びかけの言葉を外してもくらべる
      var bare = w.replace(/(先生|せんせい|センセイ|さん|ちゃん)$/, '');
      return [w, bare].some(function (x) { return (x.length >= 2 && n.indexOf(x) >= 0) || (n.length >= 2 && x.indexOf(n) >= 0); });
    });
  },
  /** 共有の端末の記入者の候補：この園の、利用中の職員の名前（共有のアカウントは入れない。名前だけ） */
  staffNames: function (facilityIds) {
    var ids = facilityIds || [];
    var out = [];
    Approval.people_().list.forEach(function (p) {
      if (!p.active || p.shared || ids.indexOf(p.facilityId) < 0 || ['staff', 'leader', 'director'].indexOf(p.role) < 0) return;
      if (p.name && out.indexOf(p.name) < 0) out.push(p.name);
    });
    return out;
  },
  /** 名前をくらべる形（空白をのぞく） */
  squash_: function (v) {
    return U.str(v).replace(/[\s\u3000]+/g, '');
  },

  /** この人がこの記録を、いま確認できるか（見られる・作った人でない・記入者でない・共有アカウントでない・埋められる段がある） */
  canApprove: function (ctx, rec) {
    if (!rec || !ctx || rec.deleted || ctx.shared) return false;
    if (U.str(rec.createdBy).toLowerCase() === ctx.email || Approval.writtenBy(rec, ctx)) return false;
    // 直した人は確認できない設定（approverEdit=strict）：今回直した人（記録の行の facets.ed）は、確認待ちの一覧・件数にも出さない
    if (Approval.editedByMe(rec, ctx)) return false;
    if (!Access.canView(ctx, rec)) return false;
    var plan = Approval.progress(rec, Approval.plan(rec));
    return !!Approval.pick(plan, ctx.email).slot;
  },

  /**
   * 今回直した人の印（記録の行の facets.ed。一覧は記録の内容を読まないので、記録の内容の cycleEditors を短い指紋で写す）。
   * メールアドレスそのものは記録の行に置かない（facets は画面に送るため。RecordRead.slim は ed も外す）
   */
  edKey: function (email) {
    var e = U.str(email).trim().toLowerCase();
    var memo = Approval._edMemo || (Approval._edMemo = {});
    if (!memo[e]) memo[e] = U.sha256Hex('ed:' + e).slice(0, 12);
    return memo[e];
  },
  edOf: function (editors) {
    var out = [];
    [].concat(editors || []).forEach(function (e) { var k = e ? Approval.edKey(e) : ''; if (k && out.indexOf(k) < 0) out.push(k); });
    return out;
  },
  /** approverEdit=strict で、この人が今回直した（確認できない）か（記録の行だけで決める） */
  editedByMe: function (rec, ctx) {
    if (U.str(Settings.get('approverEdit')).trim() !== 'strict') return false;
    var ed = (rec && rec.facets && rec.facets.ed) || [];
    return Array.isArray(ed) && ed.indexOf(Approval.edKey(ctx.email)) >= 0;
  },

  /** 職員（シートの行）がこの段を確認できるか（step を省くと、どれかの段） */
  eligible: function (user, rec, step) {
    if (!user || !rec) return false;
    var email = U.str(user.email).toLowerCase();
    if (email === U.str(rec.createdBy).toLowerCase()) return false;
    var plan = Approval.plan(rec);
    return plan.slots.some(function (s) {
      return !s.waived && (!step || s.step === step || s.accepts.indexOf(step) >= 0) && s.pool.some(function (x) { return x.email === email; });
    });
  },

  /**
   * いま確認できる記録だけを残す（確認待ちの一覧とホームの件数で同じものを使う）。
   * 確認待ち・再確認待ちで、自分の書類でなく、自分の埋められる段があるもの
   */
  reviewable: function (ctx, rows) {
    if (!ctx || ctx.shared) return [];
    var inFac = {};
    var near = function (fid) {
      // まず、その園の確認する人（主任・園長・任された人・代理の本部）に入っているかだけを見る（たくさんの記録でも速く）
      if (inFac[fid] === undefined) {
        var P = Approval.pools_(fid);
        inFac[fid] = P.leaders.concat(P.directors, P.proxies).some(function (x) { return x.email === ctx.email; });
      }
      return inFac[fid];
    };
    return (rows || []).filter(function (r) {
      return !r.deleted && STATUS_WAITING.indexOf(r.status) >= 0 && near(r.facilityId) && Approval.canApprove(ctx, r);
    });
  },

  /**
   * 確認待ちの一覧に出す「主任の確認は済み・園長の確認待ち」。確認の流れが途中で変わったときは、そのことも
   * （「流れが変わり、前の確認は数えません・主任か園長の確認待ち」「確認の段はそろっています（確認済みにしてください）」）
   */
  stepLabel: function (rec) {
    var plan = Approval.progress(rec, Approval.plan(rec));
    if (plan.complete && plan.waiting) return '確認の段はそろっています（確認済みにしてください）';
    var done = plan.slots.filter(function (s) { return s.entry; }).map(Approval.shortLabel);
    var wait = plan.slots.filter(function (s) { return !s.waived && !s.entry && s.required; }).map(Approval.shortLabel);
    var parts = [];
    if (plan.stale.length) parts.push('流れが変わり、前の確認は数えません');
    if (done.length) parts.push(done.join('・') + 'の確認は済み');
    if (wait.length) parts.push(wait.join('・') + 'の確認待ち');
    return parts.join('・');
  },

  shortLabel: function (slot) {
    if (slot.step === 'any') return '主任か園長';
    if (slot.step === 'leader') return '主任';
    if (slot.step === 'director') return '園長';
    return '確認';
  },

  /** はんこの名前「副園長 中村 和子」「主任 主任 美香（園長代理）」「本部・経営 森 健一（代理）」 */
  stampLabel: function (a) {
    if (!a) return '';
    var role = U.str(a.title || a.roleLabel), name = U.str(a.name);
    // 名前に役職が入っている人（「主任 美香」など）は、役職を2回つけない
    var who = role && name.indexOf(role) === 0 ? name : role + ' ' + name;
    if (a.proxy === 'delegate') who += '（' + (a.delegateRole || '') + '代理）';
    else if (a.proxy === 'hq') who += '（代理）';
    return who.trim();
  },

  /* ---------- 提出の前の確かめ（要確認の印・AIからの確認・必須の空欄） ---------- */

  /**
   * 文章の中の「要確認」「確認中」の印 → [{ kind: 'marker'|'pending', text, start, end, note }]
   * spec 5.2：（要確認：○○）（要確認）(要確認) 【要確認】 ※要確認 要確認：○○ は印。「要確認事項」のような文は印ではない
   */
  scanMarkers: function (text) {
    var s = U.str(text);
    var out = [];
    if (s.indexOf('要確認') < 0 && s.indexOf('確認中') < 0) return out;
    var re = /[（(]\s*要確認\s*(?:[：:]\s*([^）)\n]*?))?\s*[）)]|【\s*要確認\s*(?:[：:]\s*([^】\n]*?))?\s*】|※\s*要確認(?:\s*[：:]\s*([^\s。．、，,）)】]*))?|要確認\s*[：:]\s*([^\n。．）)】]*)|[（(]\s*確認中\s*(?:[：:]\s*([^）)\n]*?))?\s*[）)]/g;
    var m;
    while ((m = re.exec(s))) {
      var pending = /^[（(]\s*確認中/.test(m[0]);
      var note = [m[1], m[2], m[3], m[4], m[5]].filter(function (x) { return x !== undefined; })[0];
      out.push({ kind: pending ? 'pending' : 'marker', text: m[0], start: m.index, end: m.index + m[0].length, note: U.str(note).trim() });
      if (!m[0].length) re.lastIndex++;
    }
    return out;
  },

  /** いろいろな「要確認」の書き方を「（要確認）」「（要確認：○○）」にそろえる（※要確認・要確認：○○ はそのまま） */
  normalizeMarkers: function (text) {
    if (typeof text !== 'string' || (text.indexOf('要確認') < 0 && text.indexOf('確認中') < 0)) return text;
    var s = text.replace(/[（(]\s*要確認\s*(?:[：:]\s*([^）)\n]*?))?\s*[）)]|【\s*要確認\s*(?:[：:]\s*([^】\n]*?))?\s*】/g, function (all, a, b) {
      var note = U.str(a !== undefined ? a : b).trim();
      return note ? '（要確認：' + note + '）' : '（要確認）';
    });
    return s.replace(/[（(]\s*確認中\s*(?:[：:]\s*([^）)\n]*?))?\s*[）)]/g, function (all, a) {
      var note = U.str(a).trim();
      return note ? '（確認中：' + note + '）' : '（確認中）';
    });
  },

  /** 内容のすべての文章（表のマスも）の印をそろえる（新しいオブジェクトを返す） */
  normalizeContent: function (content) {
    if (!content || typeof content !== 'object') return content;
    var out = {};
    Object.keys(content).forEach(function (k) {
      var v = content[k];
      if (typeof v === 'string') out[k] = Approval.normalizeMarkers(v);
      else if (Array.isArray(v)) {
        out[k] = v.map(function (r) {
          if (!r || typeof r !== 'object') return Approval.normalizeMarkers(r);
          var o = {};
          Object.keys(r).forEach(function (c) { o[c] = c === 'row' ? r[c] : Approval.normalizeMarkers(r[c]); });
          return o;
        });
      } else out[k] = v;
    });
    return out;
  },

  /**
   * 印を探す文章の場所 → [{ key, label, text, field, row, col }]（今の段階の項目と表のマス）。
   * 今の書式にない項目・行・列（書式から消したところに残っている文）も入れる（見直し1：そこに「要確認」が残ったまま、
   * 提出・確認・印刷されないように。画面の「この項目を消す」で消せる）。
   * そこには orphan:true と drop（画面の「消す」に渡すもの：{ key } 項目 ／ { key, col } 列 ／ { key, row } 行）を付ける
   * （提出の前の確かめで「ここでは直せません。消すか、いまは分からない」と言い、その場で消せるように。見直し2・G1）
   */
  textsOf: function (rec, content, tpl) {
    var stage = Approval.stageOf(rec);
    var out = [];
    content = content || {};
    ((tpl && tpl.fields) || []).forEach(function (f) {
      if (stage === 'plan' && f.stage === 'review') return;
      var v = content[f.key];
      if (f.type === 'table') {
        var cols = (f.columns || []).filter(function (c) { return !(stage === 'plan' && c.stage === 'review'); });
        var extra = RecordSave.orphanCols(f, v, rec.docType);
        var inTpl = {};
        (f.rows || []).forEach(function (l) { inTpl[Generate.rowKey(l)] = true; });
        (Array.isArray(v) ? v : []).forEach(function (r, i) {
          var label = f.rows ? U.str((r && r.row) || f.rows[i]) : (i + 1) + '行目';
          var oRow = !!(f.rows && f.rows.length && !inTpl[Generate.rowKey(label)]);
          var rowLabel = oRow ? '（今の書式にない行）' + label : label;
          cols.forEach(function (c) {
            var t = { key: f.key + '.' + i + '.' + c.key, label: f.label + '（' + rowLabel + '）' + c.label, text: U.str(r && r[c.key]), field: f.key, row: i, col: c.key };
            if (oRow) { t.orphan = true; t.drop = { key: f.key, row: label }; }
            out.push(t);
          });
          extra.forEach(function (c) {
            out.push({ key: f.key + '.' + i + '.' + c.key, label: f.label + '（' + rowLabel + '）（今の書式にない列）' + c.label, text: U.str(r && r[c.key]), field: f.key, row: i, col: c.key, orphan: true,
              drop: oRow ? { key: f.key, row: label } : { key: f.key, col: c.key } });
          });
        });
      } else if (['text', 'textarea'].indexOf(f.type || 'text') >= 0) {
        out.push({ key: f.key, label: f.label, text: U.str(v), field: f.key });
      }
    });
    Approval.orphanFields(tpl, content, rec.docType).forEach(function (f) {
      var v = content[f.key];
      if (Array.isArray(v)) {
        v.forEach(function (r, i) {
          if (!r || typeof r !== 'object') { out.push({ key: f.key, label: f.label, text: U.str(r), field: f.key, orphan: true, drop: { key: f.key } }); return; }
          Object.keys(r).forEach(function (c) {
            if (c === 'row') return;
            out.push({ key: f.key + '.' + i + '.' + c, label: f.label + '（' + (U.str(r.row) || (i + 1) + '行目') + '）', text: U.str(r[c]), field: f.key, row: i, col: c, orphan: true, drop: { key: f.key } });
          });
        });
      } else if (v && typeof v === 'object') {
        out.push({ key: f.key, label: f.label, text: JSON.stringify(v), field: f.key, orphan: true, drop: { key: f.key } });
      } else {
        out.push({ key: f.key, label: f.label, text: U.str(v), field: f.key, orphan: true, drop: { key: f.key } });
      }
    });
    return out;
  },

  /**
   * 必須なのに空の項目（今の段階の項目だけ。振り返りで書く項目・列は、計画の段階では必須にしない）。
   * 振り返りの段階では、振り返りで書く項目の1つめ（評価・反省／振り返り）も必須（「当日の変更」などは、なければ空でよい）
   */
  missingRequired: function (rec, content, tpl) {
    var stage = Approval.stageOf(rec);
    var fields = (tpl && tpl.fields) || [];
    var main = stage === 'review' ? (fields.filter(function (f) { return f.stage === 'review' && f.type !== 'table'; })[0] || {}).key : '';
    return fields.filter(function (f) {
      if (stage === 'plan' && f.stage === 'review') return false;
      if (!f.required && !(main && f.key === main)) return false;
      var v = content[f.key];
      if (f.type === 'table') {
        var cols = (f.columns || []).filter(function (c) { return !(stage === 'plan' && c.stage === 'review'); });
        return !(Array.isArray(v) ? v : []).some(function (r) { return cols.some(function (c) { return U.str(r && r[c.key]).trim(); }); });
      }
      return !U.str(v).trim();
    });
  },

  /** 確かめること（記録の内容の checks）。done・確認中のものも入る */
  checksOf: function (body) {
    var c = U.parseJson(body && body.checks, []);
    return Array.isArray(c) ? c : [];
  },

  /**
   * 提出・確認の前に、まだ確かめていないところ
   * → { ok, items:[{ kind:'marker'|'check'|'required', id, key, label, text }], pending:[{ kind:'pending', id, key, label, text }] }
   *  pending（確認中）は提出・確認を止めない（確認するときに ackPending が要る）。
   *  今の書式にない項目・行・列の印には orphan:true と drop を付ける（textsOf。画面で「消す」をその場で出す。見直し2・G1）
   */
  readiness: function (rec, body, tpl) {
    var content = (body && body.content) || {};
    var items = [], pending = [];
    Approval.textsOf(rec, content, tpl).forEach(function (t) {
      var n = 0;
      Approval.scanMarkers(t.text).forEach(function (m) {
        if (m.kind === 'pending') pending.push({ kind: 'pending', id: 'p:' + t.key, key: t.key, label: t.label, text: m.note || '確認中' });
        else {
          var it = { kind: 'marker', id: 'm:' + t.key + ':' + (n++), key: t.key, label: t.label, text: m.text };
          if (t.orphan) { it.orphan = true; it.drop = t.drop; }
          items.push(it);
        }
      });
    });
    Approval.checksOf(body).forEach(function (c) {
      if (!c || c.done || c.source === 'pending') return;
      if (c.pending) { pending.push({ kind: 'pending', id: c.id, key: c.field || '', label: 'AIからの確認：' + c.text, text: c.reason || '確認中' }); return; }
      items.push({ kind: 'check', id: c.id, key: c.field || '', label: 'AIからの確認', text: c.text });
    });
    Approval.missingRequired(rec, content, tpl).forEach(function (f) {
      items.push({ kind: 'required', id: 'r:' + f.key, key: f.key, label: f.label, text: '' });
    });
    return { ok: !items.length, items: items, pending: pending };
  },

  /** 確認待ちの一覧の2行に出す、書類の中心の項目（前にあるものから。なければ書式の最初の文章の項目） */
  PREVIEW_KEYS: {
    diary: ['children', 'activities'], weekly: ['aim', 'contents'], monthly: ['aim', 'contents'],
    notice: ['subject', 'body'], newsletter: ['greeting', 'title'], event: ['purpose', 'eventName'],
    incident: ['situation', 'response'], minutes: ['summary', 'decisions', 'agenda'], custom: ['subject', 'body']
  },

  /**
   * 確認待ちの一覧の2行（spec 1.1-16）：「子どもの姿：砂場で山を…」（90文字まで）。振り返りの段階は振り返りの項目を先に。
   * 天気・出欠など、どの日も同じような項目は使わない
   */
  previewOf: function (rec, tpl, content) {
    content = content || {};
    var fields = (tpl && tpl.fields) || [];
    var byKey = {};
    fields.forEach(function (f) { byKey[f.key] = f; });
    var keys = (Approval.PREVIEW_KEYS[rec.docType] || []).slice();
    if (Approval.stageOf(rec) === 'review') keys = Approval.reviewParts(tpl).fields.concat(keys);
    fields.forEach(function (f) { if (f.type === 'textarea' && f.stage !== 'review' && keys.indexOf(f.key) < 0) keys.push(f.key); });
    for (var i = 0; i < keys.length; i++) {
      var v = content[keys[i]];
      if (typeof v !== 'string') continue;
      var text = v.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      var label = (byKey[keys[i]] || {}).label || '';
      return U.truncate((label ? label + '：' : '') + text, 90);
    }
    return '';
  },

  /** 一覧の札の数（記録の行に書く）：要確認の印とAIからの確認の残り・確認中 */
  counts: function (rd) {
    return {
      openChecks: rd.items.filter(function (i) { return i.kind !== 'required'; }).length,
      pendingCount: rd.pending.length
    };
  },

  /* ---------- 封印（spec 1.1-6）・確認した版（1.1-7）・アプリの外での書きかえ（1.1-8） ---------- */

  /**
   * 1回の実行の中で使い回す値（封印の鍵・v6 への更新が終わったか・更新中か）。開く・印刷・書き出しのたびに
   * スクリプトのプロパティを何度も読まないため（1日の読み出しの上限・速さ）。
   * 設定を読み直したとき（api() のはじめ・更新の区切りの Settings.reset）に作り直す。fn が例外を投げたときは覚えない
   */
  memo_: function (name, fn) {
    var tok = Settings.all();
    var m = Approval._memo;
    if (!m || m.tok !== tok) { m = { tok: tok, v: {} }; Approval._memo = m; }
    if (!Object.prototype.hasOwnProperty.call(m.v, name)) m.v[name] = fn();
    return m.v[name];
  },

  /** v6 への更新が終わったか（1回の実行の中で使い回す） */
  migrated_: function () {
    return Approval.memo_('migrated', function () {
      try { return !!Setup.migrated(); } catch (e) { return false; }
    });
  },

  /**
   * v6 の更新を元に戻した（unmigrateV6）あとか、そのあとの「もう一度の更新」の途中か（1回の実行の中で使い回す）。
   * このときだけ、データの版 5（Setup.ROLLED_BACK_V）を「元に戻した行」として扱う（ほかのときの 5 はシートの書きかえ）
   */
  rolledBack_: function () {
    return Approval.memo_('rolledBack', function () {
      try {
        var c = Setup.migrationState();
        return !!c && (c.job === 'unmigrate' || (c.job === 'migrate' && !!c.afterRollback && c.state !== 'done'));
      } catch (e) { return false; }
    });
  },

  /** 元に戻した行か（データの版が 5 で、元に戻したあと・もう一度の更新の途中） */
  isRolledBack_: function (rec) {
    return !!rec && Number(rec.schemaV) === Setup.ROLLED_BACK_V && Approval.rolledBack_();
  },

  /** 更新中か（更新中は、開いたときの書きこみ（封印の印・直された印・保存の途中で止まった記録の直し）をしない） */
  quiet_: function () {
    return Approval.memo_('quiet', function () { return !!Setup.maintenance(); });
  },

  /** 封印の鍵（スクリプトのプロパティ INTEGRITY_KEY）。なければ作る。画面・記録・書き出しには決して出さない */
  key_: function () {
    return Approval.memo_('key', function () {
      var k = Setup.integrityKey();
      if (!k) { Setup.ensureKeys(); k = Setup.integrityKey(); }
      if (!k) throw new AppError('確認の封印の鍵を用意できませんでした。管理者に知らせてください。', 'INTEGRITY');
      return k;
    });
  },

  /** 確かめに使う鍵：今の鍵と、前に使っていた鍵（INTEGRITY_KEYS：[{ id, key }]） */
  keys_: function () {
    return Approval.memo_('keys', function () {
      var out = [Approval.key_()];
      var old = U.parseJson(Props.get('INTEGRITY_KEYS'), []);
      (Array.isArray(old) ? old : []).forEach(function (k) { if (k && k.id && k.key && k.id !== out[0].id) out.push(k); });
      return out;
    });
  },

  hmac_: function (obj, key) {
    return 'v1:' + U.hmacHex(U.canonicalJson(obj), key);
  },

  /** 確認コード「3F9A-21C7」（封印の HMAC の最初の8文字） */
  codeOf: function (seal) {
    var m = /^v1:([0-9a-f]{8})/.exec(U.str(seal));
    return m ? (m[1].slice(0, 4) + '-' + m[1].slice(4)).toUpperCase() : '';
  },

  /** 振り返りで書く項目・列 → { fields: [key], cols: { 表のキー: [列のキー] } }（書式から。計画の封印に一緒に残す） */
  reviewParts: function (tpl) {
    var out = { fields: [], cols: {} };
    ((tpl && tpl.fields) || []).forEach(function (f) {
      if (f.stage === 'review') { out.fields.push(f.key); return; }
      if (f.type === 'table') {
        var cs = (f.columns || []).filter(function (c) { return c.stage === 'review'; }).map(function (c) { return c.key; });
        if (cs.length) out.cols[f.key] = cs;
      }
    });
    return out;
  },

  /** 計画の段階の内容：振り返りで書く項目と、表の振り返りの列を除いたもの（parts は reviewParts の形） */
  planContent: function (content, parts) {
    content = content || {};
    parts = parts || { fields: [], cols: {} };
    var out = {};
    Object.keys(content).forEach(function (k) {
      if ((parts.fields || []).indexOf(k) >= 0) return;
      var v = content[k];
      var rc = (parts.cols || {})[k];
      if (rc && rc.length && Array.isArray(v)) {
        v = v.map(function (r) {
          if (!r || typeof r !== 'object') return r;
          var o = {};
          Object.keys(r).forEach(function (c) { if (rc.indexOf(c) < 0) o[c] = r[c]; });
          return o;
        });
      }
      out[k] = v;
    });
    return out;
  },

  /**
   * 計画の部分（振り返り以外）が変わったか。parts を渡すと、それ（計画の確認のときに残した振り返りの部分）でくらべる
   * （あとから書式を変えても、計画の封印と同じ分け方で見るため）
   */
  planChanged: function (before, after, tpl, parts) {
    parts = parts && parts.fields ? parts : Approval.reviewParts(tpl);
    var drop = function (c) {
      // 空の値は「ない」と同じに（画面が空の列を送る・送らないのちがいで、計画が変わったことにしない）。
      // 表は見出しで合わせてくらべる（書式の行がふえた・へった・ならびが変わっただけでは、計画が変わったことにしない。見直し1）
      var o = Approval.planContent(c, parts), out = {};
      Object.keys(o).forEach(function (k) {
        var v = o[k];
        if (Array.isArray(v)) v = Approval.tableShape_(v);
        if (v !== '' && v !== null && v !== undefined) out[k] = v;
      });
      return U.canonicalJson(out);
    };
    return drop(before) !== drop(after);
  },

  /**
   * くらべるための表の形（planChanged）：空のマスを除き、何も書いていない行は除く。
   * どの行にも見出しがあれば、見出しのキー（Generate.rowKey）で（行の順番・書式にない空の行のちがいを見ない）
   */
  tableShape_: function (rows) {
    var list = [];
    rows.forEach(function (r) {
      if (!r || typeof r !== 'object') { if (U.str(r) !== '') list.push({ v: r }); return; }
      var x = {}, any = false;
      Object.keys(r).forEach(function (c) { if (c !== 'row' && U.str(r[c]) !== '') { x[c] = r[c]; any = true; } });
      if (any) list.push({ row: r.row, x: x });
    });
    var labelled = list.length && list.every(function (e) { return e.x && U.str(e.row).trim() !== ''; });
    if (!labelled) return list.map(function (e) { return e.x ? (e.row !== undefined && U.str(e.row) !== '' ? Object.assign({ row: e.row }, e.x) : e.x) : e.v; });
    var out = {}, seen = {};
    list.forEach(function (e) {
      var k = Generate.rowKey(e.row);
      seen[k] = (seen[k] || 0) + 1;
      out[k + '#' + seen[k]] = e.x;
    });
    return out;
  },

  /**
   * 計画の確認が生きているあいだの保存（RecordLife.contentGate）：計画の部分は、計画を確認したときの形（before）のまま残し、
   * 振り返りの項目・表の振り返りの列だけを after から書く（after を書きかえる）。
   * 書式の行が変わって表の形がちがっても、計画の封印（planSeal）が合ったままになる（見直し1）。
   * 計画になかった行に振り返りを書いた → false（計画を直してから。書いた文は画面に残る）。
   * missing（配列）を渡すと、計画になかった行の見出しを入れる（「『土』の行は確認した計画にありません」と言うため。見直し2・G1）
   */
  keepPlan: function (before, after, parts, missing) {
    parts = parts && parts.fields ? parts : { fields: [], cols: {} };
    before = before || {};
    var keys = {};
    Object.keys(before).concat(Object.keys(after)).forEach(function (k) { keys[k] = true; });
    var ok = true;
    Object.keys(keys).forEach(function (k) {
      if ((parts.fields || []).indexOf(k) >= 0) return;
      var rc = (parts.cols || {})[k];
      if (rc && rc.length && Array.isArray(before[k])) {
        var res = Approval.mergeReviewCols_(before[k], after[k], rc, missing);
        if (!res) ok = false; else after[k] = res;
        return;
      }
      if (Object.prototype.hasOwnProperty.call(before, k)) after[k] = JSON.parse(JSON.stringify(before[k]));
      else delete after[k];
    });
    return ok;
  },

  /**
   * 計画の表（before の形のまま）に、after の振り返りの列（rc）を見出し（見出しがなければ順番）で書く。計画にない行に書いた → null
   * （その行を足すと計画の封印が合わなくなるので足さない。missing に見出し（なければ「n行め」）を入れる）
   */
  mergeReviewCols_: function (bRows, aRows, rc, missing) {
    var out = JSON.parse(JSON.stringify(bRows));
    var labelled = out.length > 0 && out.every(function (r) { return r && typeof r === 'object' && U.str(r.row).trim() !== ''; });
    var used = {}, ok = true;
    (Array.isArray(aRows) ? aRows : []).forEach(function (ar, j) {
      if (!ar || typeof ar !== 'object') return;
      var i = -1;
      if (labelled) {
        var k = Generate.rowKey(ar.row);
        for (var x = 0; x < out.length && i < 0; x++) if (!used[x] && Generate.rowKey(out[x].row) === k) i = x;
      } else if (j < out.length) i = j;
      if (i >= 0 && out[i] && typeof out[i] === 'object') {
        used[i] = true;
        rc.forEach(function (c) { if (ar[c] !== undefined) out[i][c] = U.str(ar[c]); });
        return;
      }
      if (rc.some(function (c) { return U.str(ar[c]).trim() !== ''; })) {
        ok = false;
        var lab = U.str(ar.row).trim() || (j + 1) + '行め';
        if (Array.isArray(missing) && missing.indexOf(lab) < 0) missing.push(lab);
      }
    });
    return ok ? out : null;
  },

  /** 封印に入れる確認の記録（メールアドレスは入れない） */
  sealEntry_: function (a) {
    return {
      step: U.str(a.step), role: U.str(a.role), roleLabel: U.str(a.roleLabel), title: U.str(a.title), name: U.str(a.name),
      at: U.str(a.at), comment: U.str(a.comment), edited: !!a.edited, proxy: U.str(a.proxy), delegateOf: U.str(a.delegateOf),
      pendingAtApproval: Array.isArray(a.pendingAtApproval) ? a.pendingAtApproval.map(String) : []
    };
  },

  /**
   * その段階・その版の確認の記録。v6 の記録（version つき）がなければ、v6 への更新で封印した前の版の確認（version なし、
   * 最後の差し戻しのあとのもの）を使う
   */
  stageEntries: function (rec, stage, version, cycle) {
    var list = (rec.approvals || []).filter(function (a) { return a && a.type === 'approve'; });
    // 数えない印（stale）の確認は入れない（確認済みにしたときに、今の段に合わなかった確認につけた印。封印・確認印に入れない）
    var v6 = list.filter(function (a) {
      return a.version !== undefined && !a.stale && Number(a.version) === Number(version) && (Number(a.cycle) || 0) === (Number(cycle) || 0) && U.str(a.stage) === U.str(stage);
    });
    if (v6.length) return v6;
    return Approval.legacyEntries(rec);
  },

  /**
   * 前の版の確認（version のない確認の記録のうち、最後の差し戻しのあとのもの）。
   * 作った人の確認と、管理者（確認の記録に残った役割）の確認は数えない（spec 1.1-15。v6 への更新で封印する確認・確認印に入れない）。
   * 役割は確認の記録に残った値だけで決める（あとで役割が変わっても、封印の中身が変わらないように）
   */
  legacyEntries: function (rec) {
    var out = Approval.lastSegment_(rec);
    if (!out.length || !out.every(function (a) { return a.version === undefined; })) return [];
    return Approval.countingLegacy(rec, out);
  },

  /** 最後の差し戻しより後の確認（type approve）の記録 */
  lastSegment_: function (rec) {
    var all = rec.approvals || [];
    var from = 0;
    all.forEach(function (a, i) { if (a && a.type === 'return') from = i + 1; });
    return all.slice(from).filter(function (a) { return a && a.type === 'approve'; });
  },

  /** 前の版の確認のうち、数えるもの（作った人・管理者の確認を除く） */
  countingLegacy: function (rec, list) {
    var creator = U.str(rec.createdBy).trim().toLowerCase();
    return (list || []).filter(function (a) {
      return a && U.str(a.email).trim().toLowerCase() !== creator && Auth.roleKey(a.role) !== 'admin';
    });
  },

  /** この版につながる訂正（開き直し）の理由 → { reason, fromVersion } / null */
  reopenOf: function (rec, version) {
    var r = null;
    (rec.approvals || []).forEach(function (a) {
      if (a && a.type === 'reopen' && Number(a.fromVersion) < Number(version)) r = { reason: U.str(a.reason), fromVersion: Number(a.fromVersion) };
    });
    return r;
  },

  /**
   * 封印のもとになるもの（spec 1.1-6）。o：{ stage, version（確認した版）, cycle, content, parts（計画の段階で除くもの）, planSeal }
   * タイトル・日付（記録の行）・要約・URL・更新日時は入れない（ほかの処理がふつうに書きかえるため）。日付の項目は内容の中で入る
   */
  sealPayload: function (rec, o) {
    var stage = U.str(o.stage);
    var content = o.content || {};
    return {
      v: 1, id: U.str(rec.id), docType: U.str(rec.docType), facilityId: U.str(rec.facilityId), classId: U.str(rec.classId),
      templateId: U.str(rec.templateId), stage: stage,
      content: stage === 'plan' ? Approval.planContent(content, o.parts) : content,
      approvedVersion: Number(o.version) || 0,
      approvals: Approval.stageEntries(rec, stage, o.version, o.cycle).map(Approval.sealEntry_),
      reopen: Approval.reopenOf(rec, o.version),
      planSeal: stage === 'review' ? (U.str(o.planSeal) || null) : null
    };
  },

  /** 確認の封印（'v1:' + HMAC-SHA-256 の16進）。key を省くと今の鍵 */
  seal: function (rec, o, key) {
    return Approval.hmac_(Approval.sealPayload(rec, o), (key || Approval.key_()).key);
  },

  /** 封印が合うか（今の鍵・前の鍵のどれかで） */
  sealMatches: function (rec, o, seal) {
    seal = U.str(seal);
    if (!/^v1:[0-9a-f]{64}$/.test(seal)) return false;
    var payload = Approval.sealPayload(rec, o);
    return Approval.keys_().some(function (k) { return Approval.hmac_(payload, k.key) === seal; });
  },

  /** 記録の内容の「計画の確認」（json） */
  planSealOf: function (body) {
    var p = U.parseJson(body && body.planSeal, null);
    return p && typeof p === 'object' && p.seal ? p : null;
  },

  /**
   * v6 のコードが書いたしるしがあるか（記録の内容の版・指紋・封印・計画の確認、または版つきの確認の記録）。
   * v6 への更新の前の行（前の版のままの行）には、どれもない
   */
  v6Touched: function (rec, body) {
    if (body && (Number(body.bodyVersion) > 0 || U.str(body.contentHash) !== '' || U.str(body.approvedSeal) !== '' || Approval.planSealOf(body))) return true;
    return ((rec && rec.approvals) || []).some(function (a) { return a && a.type === 'approve' && a.version !== undefined && a.version !== null && a.version !== ''; });
  },

  /**
   * 前の版の決まりで確認印を出してよい確認済みの行か（spec 1.6 の「更新中」の行）。
   *  データの版（schemaV）が6より前・v6 のしるしがない・v6 への更新がまだ終わっていない、のすべてのときだけ。
   *  更新が終わったあとの schemaV<6 や、v6 が書いた行の schemaV を下げたものは「アプリの外での書きかえ」（verify が changed にする）
   */
  isLegacy: function (rec, body) {
    if (!rec || rec.status !== 'approved' || Number(rec.schemaV) >= 6) return false;
    // 元に戻した（unmigrateV6）行は、もう一度更新が終わるまで前の決まりの印（前の版に戻していたあいだの確認・直しを「外で変わった」にしない）
    if (!Approval.isRolledBack_(rec) && Approval.v6Touched(rec, body)) return false;
    return !Approval.migrated_();
  },

  /**
   * 封印と内容の版を確かめる（records.get・印刷・書き出しのたび。spec 1.1-8）
   * → { state: ''（守るものがない・v6 への更新の前）| 'ok' | 'torn'（保存の途中で止まった）| 'changed'（アプリの外で変わった）, why }
   * データの版（schemaV）を下げても確かめは止まらない：更新が終わったあとの確認済みの schemaV<6 は changed（why 'schemaV'）、
   * v6 が書いた行は schemaV に関係なく確かめる。前の決まりの印を出すのは、更新が終わる前の前の版の行だけ（isLegacy）
   */
  verify: function (rec, body) {
    if (!rec || !body || rec.deleted) return { state: '' };
    if (!(Number(rec.schemaV) >= 6)) {
      if (Approval.isLegacy(rec, body)) return { state: '' };
      if (rec.status === 'approved') {
        if (Approval.migrated_()) return { state: 'changed', why: 'schemaV' };
      } else if (!Approval.v6Touched(rec, body)) return { state: '' };
    }
    var v = Number(rec.version) || 1, bv = Number(body.bodyVersion) || 0;
    if (bv && bv === v + 1) return { state: 'torn' };
    var twoStage = !!(DOC_TYPES[rec.docType] || {}).stages;
    var stage = Approval.stageOf(rec);
    var plan = twoStage && stage === 'review' ? Approval.planSealOf(body) : null;
    var approved = rec.status === 'approved';
    if (!approved && !plan) return { state: '' };
    var changed = function (why) { return { state: 'changed', why: why }; };
    if (bv && bv !== v) return changed('version');
    var content = body.content || {};
    if (U.str(body.contentHash) && U.str(body.contentHash) !== U.sha256Hex(U.canonicalJson(content))) return changed('content');
    if (approved) {
      if (Number(rec.approvedVersion) !== v) return changed('approvedVersion');
      var own = stage === 'plan' ? Approval.planSealOf(body) : null;
      var o = { stage: twoStage ? stage : '', version: v, cycle: Number(rec.cycle) || 0, content: content,
        parts: own ? own.parts : null, planSeal: plan ? plan.seal : '' };
      if (!Approval.sealMatches(rec, o, body.approvedSeal)) return changed('seal');
    }
    if (plan && !Approval.sealMatches(rec, { stage: 'plan', version: plan.version, cycle: plan.cycle, content: content, parts: plan.parts }, plan.seal)) return changed('planSeal');
    return { state: 'ok' };
  },

  /* ---------- 確認した版のシート（spec 1.1-7・2.3） ---------- */

  /** 行の封印：rowSeal を除いた行のすべて */
  rowSealOf: function (row, key) {
    var o = {};
    Object.keys(row || {}).forEach(function (k) { if (k !== 'rowSeal' && k.charAt(0) !== '_') o[k] = row[k]; });
    // 大きすぎて残さなかった書式は、シートから読むと空（null）。書いたときの形（前の版の ''）とそろえて封印する
    if (o.template === '' || o.template === undefined) o.template = null;
    return Approval.hmac_(o, key);
  },

  /** 確認した版の行が書きかえられていないか */
  verifyRow: function (row) {
    if (!row) return 'missing';
    var want = U.str(row.rowSeal);
    if (!/^v1:[0-9a-f]{64}$/.test(want)) return 'changed-outside';
    var ok = Approval.keys_().some(function (k) { return Approval.rowSealOf(row, k.key) === want; });
    return ok ? 'ok' : 'changed-outside';
  },

  /** 確認した人（メールアドレスなし）。印刷・画面の印に使う形 */
  publicEntry: function (a) {
    var e = Approval.sealEntry_(a);
    e.delegateRole = U.str(a.delegateRole);
    if (a.legacy || a.version === undefined) e.legacy = true;
    e.label = Approval.stampLabel(a);
    return e;
  },

  /**
   * 段階の確認が終わったときに「確認した版」へ1行足す（記録のロックの中で。書き換えない）
   * o：{ stage, version, cycle, seal, content, tpl, at, creatorRole, parts（計画の段階の振り返りの部分。なければ書式から） }
   */
  snapshot: function (rec, o) {
    var key = Approval.key_();
    var tpl = o.tpl || {};
    var template = { name: U.str(tpl.name), fields: tpl.fields || [], print: tpl.print || {} };
    var tplText = JSON.stringify(template);
    if (tplText.length > Db.CELL_LIMIT) {
      // 空（null）にする：シートの空のセルは null で読み戻るので、封印（rowSeal）も null で（'' だと合わなくなる）
      template = null;
      console.warn('確認した版：書式が大きすぎるため残しませんでした ' + rec.id);
    }
    var reopen = Approval.reopenOf(rec, o.version);
    // 計画の段階：計画の封印がおおうのは計画の部分だけ。振り返り（評価・反省、実際・変更）は、計画の確認のときに書いてあっても
    // 確認した版には入れない（「確認した版を印刷」で、確認していない振り返りを確認済みとして出さないため）
    var content = o.content || {};
    if (U.str(o.stage) === 'plan') content = Approval.planContent(content, o.parts && o.parts.fields ? o.parts : Approval.reviewParts(tpl));
    var row = {
      id: o.id || U.id('V'), recordId: U.str(rec.id), facilityId: U.str(rec.facilityId), docType: U.str(rec.docType), stage: U.str(o.stage),
      version: Number(o.version) || 0, cycle: Number(o.cycle) || 0, seal: U.str(o.seal), keyId: key.id, at: o.at || U.now(),
      approvers: Approval.stageEntries(rec, o.stage, o.version, o.cycle).map(Approval.publicEntry),
      meta: {
        title: U.str(rec.title), date: U.str(rec.date), classId: U.str(rec.classId), className: rec.classId ? RecordRead.className(rec.classId) : '',
        templateId: U.str(rec.templateId), createdByName: U.str(rec.createdByName), writerName: U.str(rec.writerName),
        creatorRole: U.str(o.creatorRole), reopenReason: reopen ? reopen.reason : '', reopenFrom: reopen ? reopen.fromVersion : 0,
        submittedAt: U.str(rec.submittedAt),
        // 共有の端末で書いた記録をあとで直した人（印刷の「記入：山田 花子・直し：主任 美香」。確認した版の印刷も同じに。見直し1）
        writerFix: U.str(rec.writerName) && rec.facets && Array.isArray(rec.facets.fx) ? rec.facets.fx.slice(0, 3).map(U.str) : []
      },
      content: content, template: template
    };
    // シートから読み戻した形（数は数、JSON はそのまま）で封印する
    row = JSON.parse(JSON.stringify(row));
    row.rowSeal = Approval.rowSealOf(row, key.key);
    Db.insert('approvedVersions', row, Db.partName('approvedVersions', U.str(row.at).slice(0, 4)));
    return row;
  },

  /** その記録の確認した版の行（新しい順）。年ごとのシートを見る */
  snapshotRows: function (recordId) {
    var out = [];
    Db.parts('approvedVersions').forEach(function (part) {
      Db.whereEquals('approvedVersions', 'recordId', recordId, Db.partName('approvedVersions', part)).forEach(function (r) { out.push(r); });
    });
    // 新しい順。同じ時刻なら、あとから足した行（同じ版の計画 → 振り返りなど）を先に
    var idx = out.map(function (r, i) { return { r: r, i: i }; });
    idx.sort(function (a, b) {
      var x = U.str(a.r.at), y = U.str(b.r.at);
      return x < y ? 1 : x > y ? -1 : b.i - a.i;
    });
    return idx.map(function (o) { return o.r; });
  },

  /** 版 N（と段階）の確認した版の行（いちばん新しいもの） */
  snapshotFor: function (recordId, version, stage) {
    return Approval.snapshotRows(recordId).filter(function (r) {
      return Number(r.version) === Number(version) && (stage === undefined || stage === null || U.str(r.stage) === U.str(stage));
    })[0] || null;
  },

  /**
   * 今の書式にない項目（書式から消した・名前を変えた項目の値）→ 書式の項目の形 [{ key, label:'（今の書式にない項目）…', type, orphan:true }]
   * 印刷・書き出しで落とさずに出すため（spec 1.1-12）
   */
  orphanFields: function (tpl, content, docType) {
    var have = {};
    ((tpl && tpl.fields) || []).forEach(function (f) { have[f.key] = true; });
    var std = {};
    ((DOC_TYPES[docType] || {}).fields || []).forEach(function (f) { std[f.key] = f; });
    // 書式から外した項目の名前（Templates.retireFields。見直し1・G4）
    var names = {};
    ((tpl && tpl.retiredFields) || []).forEach(function (x) { if (x && x.key) names[x.key] = x.label; });
    var out = [];
    Object.keys(content || {}).forEach(function (k) {
      if (have[k]) return;
      var v = content[k];
      if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) return;
      var s = std[k];
      var f = { key: k, label: '（今の書式にない項目）' + (s ? s.label : names[k] || k), type: s ? s.type : (Array.isArray(v) ? 'table' : 'textarea'), orphan: true };
      if (f.type === 'table') {
        var cols = s && s.columns ? s.columns : [];
        if (!cols.length && Array.isArray(v)) {
          var seen = {};
          v.forEach(function (r) { Object.keys(r || {}).forEach(function (c) { if (c !== 'row' && !seen[c]) { seen[c] = true; cols.push({ key: c, label: c }); } }); });
        }
        f.columns = cols;
        if (s && s.rows) f.rows = s.rows;
      }
      if (f.type === 'select') f.type = 'text';
      out.push(f);
    });
    return out;
  },

  /* ---------- 確認印（画面・一覧・印刷・書き出し・自動保管の名前の、1つの出どころ。spec 1.1-12） ---------- */

  /**
   * 一覧の確認印：記録の行の値だけで決める（記録の内容は読まない）
   * final：確認済み・確認した版が今の版・アプリの外での書きかえが見つかっていない（計画と振り返りの書類は振り返りまで）
   */
  listStamps: function (r) {
    var final = Approval.isFinal(r);
    // 確認した人の名前は、封印に入る確認の記録（その版・その段階）から作る。「確認した人」の列（approvedBy）は封印に入らないので使わない
    return { final: final, code: final ? U.str(r.approvedCode) : '', by: final ? Approval.namesOf(r) : '' };
  },

  /** 今の版・今の段階の確認した人「主任 美香・園長 花子」（確認の記録から。メールアドレスは入れない） */
  namesOf: function (r) {
    var stage = (DOC_TYPES[r.docType] || {}).stages ? Approval.stageOf(r) : '';
    return Approval.stageEntries(r, stage, Number(r.version) || 1, Number(r.cycle) || 0).map(Approval.stampLabel).join('・');
  },

  isFinal: function (r, integrity) {
    if (!r || r.status !== 'approved' || !(Number(r.schemaV) >= 6)) return false;
    if (Number(r.approvedVersion) !== (Number(r.version) || 1)) return false;
    if (U.str(r.sealState) === 'changed' || integrity === 'changed') return false;
    return !(DOC_TYPES[r.docType] || {}).stages || U.str(r.stage) === 'review';
  },

  /** 印のマス（園長・主任・担任）→ { director: [印], leader: [印], creator: 印 | null } */
  cellsOf: function (entries, info) {
    var cell = function (a, extra) {
      var o = { name: U.str(a.name), at: U.str(a.at), label: a.label || Approval.stampLabel(a), title: U.str(a.title || a.roleLabel),
        mark: a.proxy ? '代' : '', edited: !!a.edited, comment: U.str(a.comment) };
      Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
      return o;
    };
    var out = { director: [], leader: [], creator: null };
    (entries || []).forEach(function (a) {
      var step = U.str(a.step) || (a.role === 'director' ? 'director' : a.role === 'leader' ? 'leader' : '');
      if (step === 'director') out.director.push(cell(a));
      else if (step === 'leader') out.leader.push(cell(a));
      else if (step === 'check') out.leader.push(cell(a, { check: info.creatorRole === 'director' ? '確認（園長作成のため）' : '確認' }));
      else if (a.role === 'admin' || a.role === 'hq') out.director.push(cell(a, { mark: '代' }));
    });
    // 作った人の段は「作成」
    if (info.creatorRole === 'director' && !out.director.length) out.director.push({ name: info.creatorName, at: info.at || '', label: '作成 ' + info.creatorName, mark: '作成', created: true });
    if (info.creatorRole === 'leader' && !out.leader.length) out.leader.push({ name: info.creatorName, at: info.at || '', label: '作成 ' + info.creatorName, mark: '作成', created: true });
    if (info.sent && info.creatorName) out.creator = { label: info.classId ? '担任' : '作成', name: info.writerName || info.creatorName, at: info.at || '' };
    return out;
  },

  /**
   * 確認印（1件を開く・印刷・書き出し）。メールアドレスは入れない。
   * opts：{ integrity: 'changed'（アプリの外で変わっていた）}
   * → { final, code, version, items, cells, rows（計画と振り返りの書類の2段）, footer, watermark, band, parents, note, reopen, creator }
   */
  stamps: function (rec, body, opts) {
    opts = opts || {};
    var empty = { final: false, note: '', code: '', items: [], creator: null, cells: { director: [], leader: [], creator: null }, rows: [], footer: '', watermark: '', band: '' };
    if (!rec) return empty;
    var dt = DOC_TYPES[rec.docType] || {};
    var twoStage = !!dt.stages;
    var v = Number(rec.version) || 1;
    // データの版が6より前の確認済み：v6 への更新が終わる前だけ「更新中」の印（前の決まり）。終わったあとは、アプリの外での書きかえ
    var old = rec.status === 'approved' && !(Number(rec.schemaV) >= 6);
    var migrated = false;
    if (old) migrated = Approval.migrated_();
    var changed = U.str(rec.sealState) === 'changed' || opts.integrity === 'changed' || (old && migrated);
    var legacy = old && !changed;
    var stage = twoStage ? Approval.stageOf(rec) : '';
    var final = Approval.isFinal(rec, opts.integrity);
    var approvedNow = rec.status === 'approved' && !legacy && !changed && Number(rec.approvedVersion) === v;
    var sent = STATUS_WAITING.indexOf(rec.status) >= 0 || rec.status === 'approved';
    var creatorRole = opts.creatorRole || Approval.roleOf(rec.createdBy);
    var info = { creatorRole: creatorRole, creatorName: U.str(rec.createdByName), writerName: U.str(rec.writerName), classId: rec.classId, sent: sent, at: U.str(rec.submittedAt) };
    var list;
    if (changed) list = [];
    else if (legacy) list = (rec.approvals || []).filter(function (a) { return a && a.type === 'approve'; });
    else if (approvedNow) list = Approval.stageEntries(rec, stage, v, Number(rec.cycle) || 0);
    // 確認待ち：今の確認の流れで数える確認だけ（流れが変わる前の段の確認は、印に出さない）
    else if (STATUS_WAITING.indexOf(rec.status) >= 0) list = Approval.progress(rec, Approval.plan(rec)).entries;
    else list = Approval.current(rec);
    var items = list.map(Approval.publicEntry);
    var out = {
      final: final, legacy: legacy, changed: changed, stage: stage, version: v,
      note: legacy ? '更新中のため確認コードはまだありません' : changed ? '確認したあとに、アプリの外で内容が変わっています。確認印は出していません。' : '',
      code: final ? (Approval.codeOf(body && body.approvedSeal) || U.str(rec.approvedCode)) : '',
      items: items, cells: Approval.cellsOf(items, info), rows: [],
      creator: sent && rec.createdByName ? { label: rec.classId ? '担任' : '作成', name: rec.writerName || rec.createdByName, at: rec.submittedAt || rec.updatedAt || '' } : null,
      parents: dt.audience === 'parents', reopen: null, footer: '', watermark: '', band: ''
    };
    // 計画と振り返りの書類：印の段を2つ（計画の確認・振り返りの確認）
    var planOk = false;
    if (twoStage && !changed && !legacy) {
      var ps = body ? Approval.planSealOf(body) : null;
      var planEntries = [];
      if (stage === 'plan' && approvedNow) { planEntries = items; planOk = true; }
      else if (stage === 'review' && ps) { planEntries = Approval.stageEntries(rec, 'plan', ps.version, ps.cycle).map(Approval.publicEntry); planOk = true; }
      var reviewEntries = stage === 'review' ? items : [];
      out.rows = [
        { stage: 'plan', label: '計画の確認', done: planOk, cells: Approval.cellsOf(planEntries, info) },
        { stage: 'review', label: '振り返りの確認', done: final, cells: Approval.cellsOf(reviewEntries, info) }
      ];
    }
    if (final) {
      var re = Approval.reopenOf(rec, v);
      out.reopen = re;
      out.footer = '版' + v + (re ? '（版' + re.fromVersion + 'を訂正：' + re.reason + '）' : '') + (out.code ? '・確認コード ' + out.code : '');
    } else if (legacy) {
      // v6 への更新の途中（まだ更新していない確認済みの行）：前の決まりの印を出し、透かしは出さない
      out.footer = out.note;
    } else {
      out.footer = changed ? '確認したあとに内容が変わっています（確認印は出していません）' : 'まだ確認されていない書類です';
      if (twoStage && planOk) out.band = '振り返り：' + (STATUS_WAITING.indexOf(rec.status) >= 0 ? '確認前' : '下書き（確認前）');
      // 計画が確認済みの週案などは、計画の印があるので透かしは出さず「振り返り：確認前」の帯にする
      else out.watermark = rec.status === 'draft' || rec.status === 'returned' ? '下書き' : '確認前';
    }
    return out;
  },

  /* ---------- 確認できる人がいない園・書類（設定のチェックリスト・職員の画面の注意） ---------- */

  /**
   * 確認する人がいない園・書類 → [{ facilityId, facilityName, docType, templateId, label, creator: 'staff'|'leader'|'director', text }]
   * 保育者が作った書類と、その園の主任・園長のひとりひとりが作った書類について、確認の段を埋められる人がいるかを調べる。
   * 記録がなくても（初期設定・職員の登録のときから）分かる（spec 1.1-4）。本部（ALL）の書類はまだ調べない
   */
  coverage: function (facilityId) {
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted && f.active !== false && (!facilityId || f.id === facilityId); });
    var customs = Db.all('templates').filter(function (t) { return !t.deleted && t.docType === 'custom' && Approval.ROUTES.indexOf(U.str(t.route).trim()) >= 0; });
    var P = Approval.people_();
    var who = { staff: '保育者が作った', leader: '主任が作った', director: '園長が作った' };
    var out = [];
    facs.forEach(function (f) {
      var kinds = Object.keys(DOC_TYPES).map(function (k) { return { docType: k, templateId: '', label: DOC_TYPES[k].label }; });
      customs.forEach(function (t) {
        if (t.facilityId === 'ALL' || t.facilityId === f.id) kinds.push({ docType: 'custom', templateId: t.id, label: t.name || DOC_TYPES.custom.label });
      });
      var creators = [{ email: '', role: 'staff' }];
      P.list.forEach(function (p) {
        if (p.active && !p.shared && p.facilityId === f.id && (p.role === 'leader' || p.role === 'director')) creators.push({ email: p.email, role: p.role });
      });
      var seen = {};
      kinds.forEach(function (k) {
        creators.forEach(function (c) {
          var key = k.docType + '|' + k.templateId + '|' + c.role;
          if (seen[key]) return;
          if (!Approval.plan({ facilityId: f.id, docType: k.docType, templateId: k.templateId, createdBy: c.email }).noApprover) return;
          seen[key] = true;
          out.push({
            facilityId: f.id, facilityName: f.name || f.id, docType: k.docType, templateId: k.templateId, label: k.label, creator: c.role,
            text: (f.name || f.id) + '：' + who[c.role] + k.label
          });
        });
      });
    });
    return out;
  },

  /** 設定のチェックリストの項目（AppSettings.checklist が足す） */
  checklist: function () {
    var gaps = [];
    try { gaps = Approval.coverage(); } catch (e) { console.error('確認する人の点検: ' + e); }
    var who = { staff: '保育者', leader: '主任', director: '園長' };
    var byFac = {}, order = [];
    gaps.forEach(function (g) {
      if (!byFac[g.facilityName]) { byFac[g.facilityName] = {}; order.push(g.facilityName); }
      var k = who[g.creator] + 'が作った書類';
      byFac[g.facilityName][k] = (byFac[g.facilityName][k] || 0) + 1;
    });
    var detail = order.map(function (name) {
      return name + '：' + Object.keys(byFac[name]).map(function (w) { return w + '（' + byFac[name][w] + '種類）'; }).join('・');
    });
    return [{
      key: 'coverage', label: '確認する人がいない園・書類をなくす', done: !gaps.length, route: '/master/users',
      detail: detail.join('／'), facilities: order, count: gaps.length,
      // 設定の「確認の流れ」のカードに出す一覧（園・書類・作った人。多すぎるときは60件まで）
      items: gaps.slice(0, 60).map(function (g) { return { facilityId: g.facilityId, facilityName: g.facilityName, docType: g.docType, templateId: g.templateId, label: g.label, creator: g.creator, text: g.text }; })
    }];
  },

  /* ---------- 不在のあいだ確認を任せる（操作記録） ---------- */

  /** 職員の away を変えたときに、操作記録に残す（職員の画面の保存から呼ぶ）→ 残したか */
  logAway: function (ctx, user, before, after) {
    var norm = function (v) {
      var l = U.parseJson(v, []);
      return (Array.isArray(l) ? l : []).filter(function (a) { return a && !a.ended; })
        .map(function (a) { return [U.str(a.to).toLowerCase(), U.str(a.from), U.str(a.until)].join('|'); }).sort();
    };
    var b = norm(before), a = norm(after);
    if (b.join(',') === a.join(',')) return false;
    var P = Approval.people_();
    var text = function (list) {
      return list.map(function (x) { var p = x.split('|'); var d = P.byEmail[p[0]]; return (d ? d.name : p[0]) + '（' + p[1] + '〜' + p[2] + '）'; }).join('、');
    };
    var action = !b.length ? '不在のあいだの確認を任せた' : !a.length ? '不在のあいだの確認の任せを取り消した' : '不在のあいだの確認の任せを変えた';
    Logs.op(ctx, action, U.str(user.email), (user.name || user.email) + '：' + (text(a) || 'なし') + (b.length ? '（前：' + text(b) + '）' : ''), user.facilityId);
    return true;
  },

  /**
   * 期間の終わった「確認を任せる」を、その日はじめてホームの件数を出すときにも片づける（spec 1.1-3 の操作記録）。
   * 毎晩の自動処理（WS-B の Jobs.nightly_ から Approval.expireAway）がなくても、終わった任せが操作記録に残るように。
   * 1日1回だけ（CacheService）。終わった任せがないときは書かない。更新中は書かない → 終わった数
   */
  expireAwayDaily: function () {
    if (Approval.quiet_()) return 0;
    var today = U.today(), key = 'hoiku-away-expire:' + today, cache = null;
    try { cache = CacheService.getScriptCache(); if (cache.get(key)) return 0; } catch (e) { cache = null; }
    var due = Db.all('users').some(function (u) {
      var list = U.parseJson(u.away, []);
      return Array.isArray(list) && list.some(function (a) { return a && !a.ended && U.str(a.until) && U.str(a.until).slice(0, 10) < today; });
    });
    try { if (cache) cache.put(key, '1', 21600); } catch (e2) { /* 重なってもよい（終わった印は1回だけつく） */ }
    if (!due) return 0;
    try { return Approval.expireAway(null); } catch (e3) { console.error('終わった任せを片づけられませんでした: ' + e3); return 0; }
  },

  /**
   * 期間の終わった「確認を任せる」に印をつけて、操作記録に残す（毎晩の自動処理・expireAwayDaily から呼ぶ）→ 終わった数
   * 職員の表のロックの中で読み直してから書く（ホームを同時に開いた2人が2回書く・職員の画面の保存を上書きする、をしない）
   */
  expireAway: function (ctx) {
    return Db.withLock(function () { return Approval.expireAwayLocked_(ctx); }, ['users']);
  },
  expireAwayLocked_: function (ctx) {
    var today = U.today();
    var n = 0;
    var P = Approval.people_();
    Db.all('users').slice().forEach(function (u) {
      var list = U.parseJson(u.away, []);
      if (!Array.isArray(list) || !list.length) return;
      var changed = false;
      list.forEach(function (a) {
        if (a && !a.ended && U.str(a.until) && U.str(a.until).slice(0, 10) < today) { a.ended = true; changed = true; n++; }
      });
      if (!changed) return;
      Db.update('users', u.email, { away: list });
      Logs.op(ctx, '不在のあいだの確認の任せが終わった', u.email, (u.name || u.email) + '：' + list.filter(function (a) { return a && a.ended && U.str(a.until).slice(0, 10) < today; })
        .map(function (a) { var d = P.byEmail[U.str(a.to).toLowerCase()]; return (d ? d.name : U.str(a.to)) + '（' + U.str(a.from) + '〜' + U.str(a.until) + '）'; }).slice(-3).join('、'), u.facilityId);
    });
    return n;
  },

  /**
   * v6 への更新：記録1件分（spec 2.7-4）。Setup.migrateV6 がロックの中で1行ずつ呼ぶ（Setup.rowStep の説明を見てください）。
   * → 記録の行に書く patch か null。記録の内容は tx.body() / tx.saveBody(patch)。同じ記録に2回呼ばれても同じ結果にする
   *  確認済み：作った人と管理者の確認は数えない（spec 1.1-15。作った人＋管理者の確認も、だれも確かめていないのと同じ）。
   *           数える確認がない → 再確認待ち（「確認のやり直しが必要（自分で確認していたため）」）
   *           数える最後の確認が内容の最後の保存より後 → そのまま封印（数える確認だけを封印と確認印に入れる。確認した版の行も作る）
   *           v6 のしるしがある行（schemaV だけ前の版）→ v6 の封印が合えばそのまま、合わなければ再確認待ち（シートの書きかえを封印しない）
   *           元に戻した行（schemaV=5。元に戻したあとの更新だけ）→ v6 の封印が合えばそのまま。合わず、最後の提出の回の確認が
   *           すべて前の版の確認なら、前の版の行と同じ決まりで。v6 の確認がまざっていれば再確認待ち
   *           それ以外（確認のあとに直した）→ 再確認待ち
   *  足す行（変更履歴・確認した版）は決まった ID。途中で切れた区切りのやり直し（tx.rerun）では、もうある行は足さない。
   *  済んだ印（schemaV=6）のある行は、やり直しのときだけ migrateRepair_（記録の内容に封印が書けていなければ書き直す）
   *           計画と振り返りの書類で振り返りが空 → 計画の段階（stage=plan）の確認済みとして封印（planSeal）
   *  確認待ち：提出の回を1に（前の版の確認は版がないので、もう数えない）
   * 前の版の列（確認・差し戻しなど）は書きかえない（元に戻したときに前の版のまま使えるように）
   */
  migrate: function (rec, tx) {
    if (!rec || rec.deleted) return null;
    if (Number(rec.schemaV) >= 6) return tx && tx.rerun ? Approval.migrateRepair_(rec, tx) : null;
    var patch = {};
    if (STATUS_WAITING.indexOf(rec.status) >= 0 && !(Number(rec.cycle) > 0)) patch.cycle = 1;
    if (rec.status !== 'approved') return Object.keys(patch).length ? patch : null;
    var ctx = tx.ctx;
    var body = tx.body();
    var content = (body && body.content) || {};
    var v = Number(rec.version) || 1;
    // 元に戻した（unmigrateV6）あとの行。前の版に戻していたあいだに、確認・直しがあったかもしれない
    var rolledBack = Approval.isRolledBack_(rec);
    var recheck = function (why) {
      // 次の提出の回（前の回の確認を数えないように。前の版の行は1）
      var cycle = (Number(rec.cycle) || 0);
      (rec.approvals || []).forEach(function (a) { if (a && Number(a.cycle) > cycle) cycle = Number(a.cycle); });
      cycle++;
      // 決まった ID：途中で切れたやり直しで、二重に足さない（tx.has はやり直しのときだけ読む）
      var hid = 'H-v6-' + rec.id + '-' + cycle;
      if (!tx.has || !tx.has('history', hid, Db.partName('history', U.today().slice(0, 4)))) {
        History.addStatus(ctx, rec, why, 'approved', 'recheck', { version: v, cycle: cycle }, hid);
      }
      var p = { status: 'recheck', cycle: cycle, submittedAt: U.str(rec.submittedAt) || U.now(), reopened: 'recheck' };
      if (rolledBack) p.sealState = '';   // 確認済みではなくなったので、「アプリの外で変わった」の印も外す
      return p;
    };
    // v6 が書いたしるしのある行（データの版だけが6より前）：前の版の確認として封印しない（シートで書きかえた確認を封印してしまわないため）。
    // v6 で確認した封印がそのまま合うときだけ、v6 の確認済みとして残す
    if (Approval.v6Touched(rec, body)) {
      var asV6 = Object.assign({}, rec, { schemaV: 6 });
      if (U.str(body && body.approvedSeal) && Approval.verify(asV6, body).state === 'ok') return { sealState: 'ok' };
      if (!rolledBack) return recheck('確認のやり直しが必要（確認のしるしを確かめられなかったため）');
      // 元に戻していたあいだに前の版で確認・直した行：最後の提出の回の確認がすべて前の版の確認なら、前の版の行と同じ決まりで（下へ）。
      // v6 の確認が混ざっていれば再確認待ち
      var seg = Approval.lastSegment_(rec);
      if (!seg.length || !seg.every(function (a) { return a.version === undefined; })) {
        return recheck('確認のやり直しが必要（前の版に戻していたあいだに確認・内容が変わったため）');
      }
    }
    // 最後の確認（作った人・管理者の確認は数えない。spec 1.1-15）。数える確認がなければ再確認待ち
    var L = Approval.legacySeal_(rec, content);
    if (!L.latest.length) return recheck('確認のやり直しが必要（自分で確認していたため）');
    if (!L.fresh) return recheck('確認のやり直しが必要（確認のあとに内容が直されていたため）');
    // そのまま封印する（前の版の確認。印には「前の版での確認」として出る）
    if (L.stage !== 'plan' && Approval.planSealOf(body)) L.bodyPatch.planSeal = '';   // 元に戻す前の v6 の計画の確認（もう合わない）は外す
    tx.saveBody(L.bodyPatch);
    // 確認した版の行は決まった ID で（途中で切れたやり直しで、二重に足さない。封印の先頭も入れて、元に戻したあとの封印し直しとは分ける）
    var vid = 'V-v6-' + rec.id + '-' + v + (L.stage ? '-' + L.stage : '') + '-' + U.str(L.seal).slice(3, 11);
    if (!tx.has || !tx.has('approvedVersions', vid, Db.partName('approvedVersions', L.at.slice(0, 4)))) {
      Approval.snapshot(L.probe, { id: vid, stage: L.stage, version: v, cycle: 0, seal: L.seal, content: content, tpl: L.tpl, at: L.at, creatorRole: Approval.roleOf(rec.createdBy), parts: L.parts });
    }
    patch.stage = L.stage;
    patch.cycle = 0;
    patch.approvedVersion = v;
    patch.approvedAt = L.at;
    patch.approvedBy = L.latest.map(function (a) { return Approval.stampLabel(a); }).join('・');
    patch.approvedCode = Approval.codeOf(L.seal);
    patch.sealState = 'ok';
    return patch;
  },

  /**
   * 前の版の確認済みを、前の版の決まりで封印するときの中身（Approval.migrate と、やり直しの migrateRepair_ が使う。何も書かない）
   * → { latest（数える確認）, fresh（最後の確認が内容の最後の保存より後）, stage, seal, probe, parts, tpl, at, bodyPatch }
   */
  legacySeal_: function (rec, content) {
    var latest = Approval.legacyEntries(rec).filter(function (a) { return Approval.roleOf(a.email) !== 'admin'; });
    var last = latest[latest.length - 1];
    var out = { latest: latest, fresh: !!last && U.str(last.at) >= U.str(rec.contentAt || rec.createdAt) };
    if (!latest.length || !out.fresh) return out;
    var v = Number(rec.version) || 1;
    var tpl = Templates.resolve(rec.docType, rec.facilityId, rec.templateId, null);
    var twoStage = !!(DOC_TYPES[rec.docType] || {}).stages;
    var parts = Approval.reviewParts(tpl);
    var reviewEmpty = twoStage && !parts.fields.some(function (k) { return U.str(content[k]).trim(); }) &&
      !Object.keys(parts.cols).some(function (k) {
        return (Array.isArray(content[k]) ? content[k] : []).some(function (r) { return parts.cols[k].some(function (c) { return U.str(r && r[c]).trim(); }); });
      });
    var stage = twoStage ? (reviewEmpty ? 'plan' : 'review') : '';
    var probe = Object.assign({}, rec, { stage: stage, cycle: 0 });
    var seal = Approval.seal(probe, { stage: stage, version: v, cycle: 0, content: content, parts: parts });
    var at = U.str(last.at) || U.now();
    var bodyPatch = { approvedSeal: seal };
    if (stage === 'plan') bodyPatch.planSeal = { version: v, cycle: 0, seal: seal, at: at, byNames: latest.map(function (a) { return Approval.stampLabel(a); }).join('・'), parts: parts };
    return Object.assign(out, { stage: stage, seal: seal, probe: probe, parts: parts, tpl: tpl, at: at, bodyPatch: bodyPatch });
  },

  /**
   * やり直しの区切り（前の実行が途中で切れた。Setup.rowStep の tx.rerun）で、もう済んだ印（schemaV=6）のある行。
   * 記録の行を書いたあと、記録の内容を書く前に切れていれば、前の版の決まりの封印が記録の内容にない：同じ計算で書き直す。
   * 記録の行の確認コード（approvedCode）と合うときだけ書く（合わなければ何もしない。開いたときに「アプリの外で変わった」になる）→ いつも null
   */
  migrateRepair_: function (rec, tx) {
    var body = tx.body();
    if (rec.status !== 'approved' || !body || U.str(rec.sealState) !== 'ok' || !U.str(rec.approvedCode) || (Number(rec.cycle) || 0) !== 0) return null;
    if (U.str(body.approvedSeal) && Approval.verify(rec, body).state === 'ok') return null;   // 記録の内容も書けている
    var L = Approval.legacySeal_(rec, body.content || {});
    if (!L.seal || Approval.codeOf(L.seal) !== U.str(rec.approvedCode) || U.str(L.stage) !== U.str(rec.stage)) return null;
    // 元に戻したあとの封印し直し：元に戻す前の封印・計画の確認が残っていれば、書きかえる・外す
    if (L.stage !== 'plan' && Approval.planSealOf(body)) L.bodyPatch.planSeal = '';
    tx.saveBody(L.bodyPatch);
    return null;
  },

  /**
   * v6 の更新を元に戻す：記録1件分（spec 1.6）。「再確認待ち → 確認待ち」は Setup.unmigrateV6 がこの前に行う。
   * v6 で足した列（封印・確認した版・段階・提出の回など）は、前の版が使わないので残す（もう一度更新するときにそのまま使う）。
   * 前の版の列（確認・差し戻しの記録・状態）は、更新のときに書きかえていないので、ここで戻すものはない → いつも null
   */
  unmigrate: function (rec, tx) {
    return null;
  },

  /** 動作の点検（SelfTest.run から呼ぶ）→ [{ key, label, ok, warn, detail }] */
  selfCheck: function () {
    var out = [];
    // 1) 封印の鍵があるか（値は出さない）
    var key = null;
    try { key = Setup.integrityKey(); } catch (e) { key = null; }
    out.push({ key: 'integrityKey', label: '確認の封印の鍵（INTEGRITY_KEY）', ok: !!key, warn: false, detail: key ? '鍵ID ' + key.id : '鍵がありません。メニューの「v6への更新」か初期設定で作られます' });
    // 2) 封印の計算が既知の値と合うか（日本語・全角・絵文字・= で始まる文字・数）
    var sample = { id: 'R-selftest', docType: 'diary', facilityId: 'F1', classId: 'K1', templateId: '', approvals: [
      { type: 'approve', role: 'leader', roleLabel: '主任', title: '', name: '主任 美香', email: 'x@example.invalid', at: '2026-12-01T10:00:00', comment: '', version: 3, cycle: 1, stage: '', step: 'leader' }] };
    var got = Approval.hmac_(Approval.sealPayload(sample, { stage: '', version: 3, cycle: 1, content: { a: 'はなちゃん🌸', b: 'ＡＢＣ１２３', c: '=SUM(A1)', d: "'x", n: 12 } }), '鍵-key');
    out.push({ key: 'sealVector', label: '確認の封印の計算', ok: got === Approval.SEAL_VECTOR, warn: false, detail: got === Approval.SEAL_VECTOR ? '既知の値と合いました' : '既知の値と合いません（' + got.slice(0, 15) + '…）' });
    // 3) 確認した版の行の封印（今年の新しいもの20行まで）
    try {
      var rows = Db.all('approvedVersions', Db.partName('approvedVersions', U.today().slice(0, 4))).slice(-20);
      var bad = key ? rows.filter(function (r) { return Approval.verifyRow(r) !== 'ok'; }) : [];
      out.push({ key: 'snapshots', label: '確認した版の行', ok: !bad.length, warn: false, detail: rows.length ? rows.length + '行を確かめました' + (bad.length ? '・合わない行 ' + bad.length + '（' + bad.map(function (r) { return r.recordId; }).slice(0, 3).join('、') + '）' : '') : 'まだ行がありません' });
    } catch (e2) {
      out.push({ key: 'snapshots', label: '確認した版の行', ok: false, warn: true, detail: '読めませんでした：' + U.str(e2 && e2.message || e2) });
    }
    return out;
  },

  /** 封印の既知の値（selfCheck の sample・鍵 '鍵-key'）。Node の createHmac と同じ値 */
  SEAL_VECTOR: 'v1:d0d132a279661c1c204019124b5c288b03b50468306e8d6f213f537705b55fab'
};

var GS_V_Approval = '6.0.0';
