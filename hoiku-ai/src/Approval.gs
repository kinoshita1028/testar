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

  /* ---------- 確認の流れ ---------- */

  /** 書類の確認の流れ（any / director / both）。独自の書式は書式の route、空欄なら approveRoute.custom */
  route: function (docType, templateId) {
    var ok = function (v) { v = U.str(v).trim(); return Approval.ROUTES.indexOf(v) >= 0 ? v : ''; };
    if (docType === 'custom' && templateId && U.str(templateId).indexOf('builtin-') !== 0) {
      var t = Db.all('templates').filter(function (x) { return x.id === templateId; })[0];
      var own = t && !t.deleted ? ok(t.route) : '';
      if (own) return own;
    }
    return ok(Settings.get('approveRoute.' + docType)) || APPROVE_ROUTE_PRESET[docType] || 'any';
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
    var data = { list: list, byEmail: byEmail, today: today, pools: {}, scopes: {} };
    Approval._people = { rows: rows, today: today, data: data };
    return data;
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
      var d = P.byEmail[x.away.to];
      if (!d || !d.active || d.shared || d.away || d.email === x.email) return;
      var fits = ((d.role === 'leader' || d.role === 'director') && d.facilityId === facilityId) ||
        (d.role === 'hq' && (Auth.build(d.row).facilities || []).indexOf(facilityId) >= 0);
      if (!fits) return;
      var list = x.role === 'leader' ? leaders : directors;
      if (list.some(function (q) { return q.email === d.email; })) return;
      list.push(Approval.person_(d, { proxy: 'delegate', delegateOf: x.name, delegateRole: x.title || x.roleLabel, delegateOfRole: x.role }));
    });
    var out = { leaders: leaders, directors: directors, proxies: proxies, absent: absent };
    P.pools[facilityId] = out;
    return out;
  },

  /** 職員の役割（いまの役割。見つからないときは保育者） */
  roleOf: function (email) {
    var p = Approval.people_().byEmail[U.str(email).toLowerCase()];
    return p ? p.role : 'staff';
  },

  /**
   * この記録の確認の段 → { route, creatorRole, slots:[{ step, label, pool, required, waived, why, accepts }], noApprover }
   *  pool：その段を埋められる人（作った人は入らない）
   *  waived：「作成」など、埋めなくてよい段（印刷・画面の表示用。保存はしない）
   */
  plan: function (rec) {
    var route = Approval.route(rec.docType, rec.templateId);
    var P = Approval.pools_(rec.facilityId);
    var creator = U.str(rec.createdBy).toLowerCase();
    var creatorRole = Approval.roleOf(creator);
    var excl = function (list) { return list.filter(function (x) { return x.email !== creator; }); };
    var L = excl(P.leaders), D = excl(P.directors), H = excl(P.proxies);
    var hqFirst = U.str(Settings.get('directorDocCheck')).trim() === 'hq';
    // 「確認」の段と、園長のいない園の園長の段：leader（標準）なら主任 → 代理の本部、hq なら本部 → 主任。どちらもいなければ確認できる人なし
    var chain = hqFirst ? (H.length ? H : L) : (L.length ? L : H);
    var slots = [];
    var slot = function (step, label, pool, required, accepts) {
      slots.push({ step: step, label: label, pool: pool, required: required, waived: false, why: '', accepts: accepts || [step] });
    };
    var waived = function (step, label, why) {
      slots.push({ step: step, label: label, pool: [], required: false, waived: true, why: why, accepts: [] });
    };
    var byDirector = creatorRole === 'director', byLeader = creatorRole === 'leader';
    if (route === 'any') {
      if (byDirector) { waived('director', '園長', 'creator'); slot('check', '確認（園長作成のため）', chain, true); }
      else if (L.length || D.length) slot('any', '主任か園長', D.concat(L), true, ['leader', 'director']);
      else slot('check', '確認（代理）', H, true);
    } else if (route === 'director') {
      if (byDirector) { waived('director', '園長', 'creator'); slot('check', '確認（園長作成のため）', chain, true); }
      else if (D.length) {
        if (byLeader && !L.length) waived('leader', '主任', 'creator');
        else if (L.length) slot('leader', '主任（途中の確認）', L, false);
        slot('director', '園長', D, true);
      } else slot('check', '確認（園長がいないため）', chain, true);
    } else {
      var top = byDirector ? { step: 'check', label: '確認（園長作成のため）', pool: chain }
        : D.length ? { step: 'director', label: '園長', pool: D }
          : { step: 'check', label: '確認（園長がいないため）', pool: chain };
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

  /** 今の版・提出の回・段階の確認（これだけが数える） */
  current: function (rec) {
    var v = Number(rec.version) || 1, cy = Number(rec.cycle) || 0, st = Approval.stageOf(rec);
    return (rec.approvals || []).filter(function (a) {
      return a && a.type === 'approve' && Number(a.version) === v && (Number(a.cycle) || 0) === cy && U.str(a.stage) === st;
    });
  },

  /** 段ごとに、埋まっているか（slot.entry）を入れる。plan.complete・plan.entries も入れて plan を返す */
  progress: function (rec, plan) {
    var entries = Approval.current(rec);
    var used = {};
    plan.slots.forEach(function (s) {
      s.entry = null;
      if (s.waived) return;
      for (var i = 0; i < entries.length; i++) {
        if (!used[i] && s.accepts.indexOf(entries[i].step) >= 0) { used[i] = true; s.entry = entries[i]; break; }
      }
    });
    plan.complete = plan.slots.every(function (s) { return s.waived || !s.required || s.entry; });
    plan.entries = entries;
    return plan;
  },

  /**
   * この人が今の版で埋められる段 → { slot, person } / { already: true }（この版でもう確認した）/ {}（埋められる段がない）
   * 必ず要る段を先に、同じなら 確認 → 園長 → どちらか → 主任 の順
   */
  pick: function (plan, email) {
    email = U.str(email).toLowerCase();
    if ((plan.entries || []).some(function (e) { return U.str(e.email).toLowerCase() === email; })) return { already: true };
    var open = plan.slots.filter(function (s) {
      return !s.waived && !s.entry && s.pool.some(function (x) { return x.email === email; });
    });
    open.sort(function (a, b) {
      if (a.required !== b.required) return a.required ? -1 : 1;
      return Approval.STEP_RANK[a.step] - Approval.STEP_RANK[b.step];
    });
    if (!open.length) return {};
    var s = open[0];
    return { slot: s, person: s.pool.filter(function (x) { return x.email === email; })[0] };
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
        names: s.entry ? [Approval.stampLabel(s.entry)] : s.waived ? [] : s.pool.map(function (x) { return x.name; }),
        at: s.entry ? s.entry.at : '', waivedText: s.waived && s.why === 'creator' ? '作成' : ''
      };
    });
  },

  /** この記録を確認できる人の名前（まだ埋まっていない、必ず要る段の候補） */
  candidates: function (rec, plan) {
    if (!rec) return [];
    plan = plan || Approval.progress(rec, Approval.plan(rec));
    var out = [];
    plan.slots.forEach(function (s) {
      if (s.waived || s.entry || !s.required) return;
      s.pool.forEach(function (x) { if (out.indexOf(x.name) < 0) out.push(x.name); });
    });
    return out;
  },

  /** この人がこの記録を、いま確認できるか（見られる・作った人でない・共有アカウントでない・埋められる段がある） */
  canApprove: function (ctx, rec) {
    if (!rec || !ctx || rec.deleted || ctx.shared) return false;
    if (U.str(rec.createdBy).toLowerCase() === ctx.email) return false;
    if (!Access.canView(ctx, rec)) return false;
    var plan = Approval.progress(rec, Approval.plan(rec));
    return !!Approval.pick(plan, ctx.email).slot;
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

  /** 確認待ちの一覧に出す「主任の確認は済み・園長の確認待ち」 */
  stepLabel: function (rec) {
    var plan = Approval.progress(rec, Approval.plan(rec));
    var done = plan.slots.filter(function (s) { return s.entry; }).map(Approval.shortLabel);
    var wait = plan.slots.filter(function (s) { return !s.waived && !s.entry && s.required; }).map(Approval.shortLabel);
    var parts = [];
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
    var who = (a.title || a.roleLabel || '') + ' ' + (a.name || '');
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

  /** 印を探す文章の場所 → [{ key, label, text, field, row, col }]（今の段階の項目と表のマスだけ） */
  textsOf: function (rec, content, tpl) {
    var stage = Approval.stageOf(rec);
    var out = [];
    ((tpl && tpl.fields) || []).forEach(function (f) {
      if (stage === 'plan' && f.stage === 'review') return;
      var v = content[f.key];
      if (f.type === 'table') {
        var cols = (f.columns || []).filter(function (c) { return !(stage === 'plan' && c.stage === 'review'); });
        (Array.isArray(v) ? v : []).forEach(function (r, i) {
          var rowLabel = f.rows ? U.str((r && r.row) || f.rows[i]) : (i + 1) + '行目';
          cols.forEach(function (c) {
            out.push({ key: f.key + '.' + i + '.' + c.key, label: f.label + '（' + rowLabel + '）' + c.label, text: U.str(r && r[c.key]), field: f.key, row: i, col: c.key });
          });
        });
      } else if (['text', 'textarea'].indexOf(f.type || 'text') >= 0) {
        out.push({ key: f.key, label: f.label, text: U.str(v), field: f.key });
      }
    });
    return out;
  },

  /** 必須なのに空の項目（今の段階の項目だけ。振り返りで書く項目・列は、計画の段階では必須にしない） */
  missingRequired: function (rec, content, tpl) {
    var stage = Approval.stageOf(rec);
    return ((tpl && tpl.fields) || []).filter(function (f) {
      if (!f.required || (stage === 'plan' && f.stage === 'review')) return false;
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
   *  pending（確認中）は提出・確認を止めない（確認するときに ackPending が要る）
   */
  readiness: function (rec, body, tpl) {
    var content = (body && body.content) || {};
    var items = [], pending = [];
    Approval.textsOf(rec, content, tpl).forEach(function (t) {
      var n = 0;
      Approval.scanMarkers(t.text).forEach(function (m) {
        if (m.kind === 'pending') pending.push({ kind: 'pending', id: 'p:' + t.key, key: t.key, label: t.label, text: m.note || '確認中' });
        else items.push({ kind: 'marker', id: 'm:' + t.key + ':' + (n++), key: t.key, label: t.label, text: m.text });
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

  /** 一覧の札の数（記録の行に書く）：要確認の印とAIからの確認の残り・確認中 */
  counts: function (rd) {
    return {
      openChecks: rd.items.filter(function (i) { return i.kind !== 'required'; }).length,
      pendingCount: rd.pending.length
    };
  },

  /* ---------- 確認印・封印（封印・確認した版は WS-A の次の段で入れる） ---------- */

  /** 確認の封印（v1: + HMAC） */
  seal: function (rec, body) {
    // WS-A（次の段）で入れる（spec 1.1-6）
    return '';
  },

  /** 封印を確かめる（ok / changed-outside / repaired） */
  verify: function (rec, body) {
    // WS-A（次の段）で入れる
    return 'ok';
  },

  /**
   * 確認印（画面・一覧・印刷・書き出しの1つの出どころ）。メールアドレスは入れない。
   * final：確認済みで、確認した版が今の版（v6 への更新がまだの行は final:false）
   */
  stamps: function (rec, body) {
    if (!rec) return { final: false, note: '', code: '', items: [], creator: null };
    var legacy = rec.status === 'approved' && !(Number(rec.schemaV) >= 6);
    // 確認した版（approvedVersion）がない確認済みは、v6 の確認のしるしをまだ付けていない行（前の決まりの印を出す）。
    // しるしを付ける更新（Approval.migrate）は WS-A の次の段で入れる。それまでは今までどおり final にしておく
    var sealed = Number(rec.approvedVersion) || 0;
    var final = rec.status === 'approved' && !legacy && (!sealed || sealed === (Number(rec.version) || 1)) && U.str(rec.sealState) !== 'changed';
    var old = legacy || (rec.status === 'approved' && !sealed);
    var list = old ? (rec.approvals || []).filter(function (a) { return a && a.type === 'approve'; }) : Approval.current(rec);
    var items = list.map(function (a) {
      return {
        role: a.role || '', roleLabel: a.roleLabel || '', title: a.title || '', name: a.name || '', at: a.at || '', comment: a.comment || '',
        step: a.step || '', proxy: a.proxy || '', delegateOf: a.delegateOf || '', edited: !!a.edited, label: Approval.stampLabel(a)
      };
    });
    var sent = STATUS_WAITING.indexOf(rec.status) >= 0 || rec.status === 'approved';
    return {
      final: final,
      note: legacy ? '更新中のため確認コードはまだありません' : '',
      code: '',
      items: items,
      creator: sent && rec.createdByName ? { label: rec.classId ? '担任' : '作成', name: rec.writerName || rec.createdByName, at: rec.submittedAt || rec.updatedAt || '' } : null
    };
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
      detail: detail.join('／'), facilities: order, count: gaps.length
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

  /** 期間の終わった「確認を任せる」に印をつけて、操作記録に残す（毎晩の自動処理から呼ぶ）→ 終わった数 */
  expireAway: function (ctx) {
    var today = U.today();
    var n = 0;
    Db.all('users').slice().forEach(function (u) {
      var list = U.parseJson(u.away, []);
      if (!Array.isArray(list) || !list.length) return;
      var changed = false;
      list.forEach(function (a) {
        if (a && !a.ended && U.str(a.until) && U.str(a.until).slice(0, 10) < today) { a.ended = true; changed = true; n++; }
      });
      if (!changed) return;
      Db.update('users', u.email, { away: list });
      Logs.op(ctx, '不在のあいだの確認の任せが終わった', u.email, (u.name || u.email), u.facilityId);
    });
    return n;
  },

  /** 確認が終わったときの「確認した版」の行 */
  snapshot: function (rec, body, ctx) {
    // WS-A（次の段）で入れる（spec 1.1-7）
    return null;
  },

  /**
   * v6 への更新：記録1件分（spec 2.7-4）。Setup.migrateV6 がロックの中で1行ずつ呼ぶ（Setup.rowStep の説明を見てください）。
   * → 記録の行に書く patch か null。記録の内容は tx.body() / tx.saveBody(patch)。同じ記録に2回呼ばれても同じ結果にする
   */
  migrate: function (rec, tx) {
    // WS-A（次の段）で入れる（自分で確認・管理者だけの確認 → recheck、確認のあとに直していない → 封印して確認した版、cycle・stage・planSeal）
    return null;
  },

  /**
   * v6 の更新を元に戻す：記録1件分（spec 1.6）。「再確認待ち → 確認待ち」は Setup.unmigrateV6 がこの前に行う。
   * → 記録の行に書く patch か null
   */
  unmigrate: function (rec, tx) {
    // WS-A（次の段）で入れる
    return null;
  },

  /** 動作の点検（SelfTest.run から呼ぶ）→ [{ key, label, ok, warn, detail }] */
  selfCheck: function () {
    // WS-A（次の段）で入れる（封印の既知の値・確認した版の行の封印）
    return [];
  }
};

var GS_V_Approval = '6.0.0';
