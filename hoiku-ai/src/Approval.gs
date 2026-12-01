/**
 * ほいくAI — 確認（承認）のしくみ：だれが確認できるか・確認の流れ・確認印・封印
 *
 * F0 では、今までと同じ動き（主任・園長が確認できる）をここに集めただけです。
 * 確認の流れ（approveRoute）・自分の書類は確認できない・版にしばった確認・封印・確認した版の保存などは
 * WS-A が入れます（spec 1.1）。どの関数も、ほかのファイルの中身は呼ばれたときに参照します。
 */
var Approval = {
  /** 書類の確認の流れ（any / director / both） */
  route: function (docType, templateId) {
    // WS-A fills this in（approveRoute.〜・独自の書式の route）。いまは今までの approveFlow のまま
    return Settings.get('approveFlow') === 'director' ? 'director' : 'any';
  },

  /** 確認の段（[{step, label, state, names}]） */
  steps: function (rec) {
    // WS-A fills this in
    return [];
  },

  /** この記録を確認できる人の名前（自分で作った書類のときに「だれに頼むか」を出す） */
  candidates: function (rec) {
    // WS-A fills this in（流れ・不在の代理・本部の代理）。いまは今までと同じく、その園の主任・園長
    if (!rec) return [];
    return Db.all('users').filter(function (u) {
      var r = Auth.roleKey(u.role);
      return !u.deleted && Auth.statusKey(u.status) === 'active' && u.facilityId === rec.facilityId &&
        (r === 'leader' || r === 'director') && U.str(u.email).toLowerCase() !== rec.createdBy;
    }).map(function (u) { return u.name || u.email; });
  },

  /** この人がこの記録を確認できるか */
  canApprove: function (ctx, rec) {
    // WS-A fills this in（自分の書類・段・版）。いまは今までと同じ（見られる記録で、確認できる園のもの）。管理者でも指名がなければ確認しない
    return Access.canView(ctx, rec) && (ctx.approveFacilities || []).indexOf(rec.facilityId) >= 0;
  },

  /** 職員（シートの行）がこの段を確認できるか */
  eligible: function (user, rec, step) {
    // WS-A fills this in
    var r = Auth.roleKey(user && user.role);
    return !!rec && (r === 'leader' || r === 'director') && user.facilityId === rec.facilityId;
  },

  /** 提出・確認の前に、まだ確かめていないところ（要確認・必須の空欄など） */
  readiness: function (rec, body, tpl) {
    // WS-A fills this in
    return { ok: true, items: [] };
  },

  /** 文章の中の「要確認」の印を探す */
  scanMarkers: function (text) {
    // WS-A fills this in（spec 5.2）
    return [];
  },

  /** いろいろな「要確認」の書き方を「（要確認：○○）」にそろえる */
  normalizeMarkers: function (text) {
    // WS-A fills this in（spec 5.2）
    return text;
  },

  /** 確認の封印（v1: + HMAC） */
  seal: function (rec, body) {
    // WS-A fills this in（spec 1.1-6）
    return '';
  },

  /** 封印を確かめる（ok / changed-outside / repaired） */
  verify: function (rec, body) {
    // WS-A fills this in
    return 'ok';
  },

  /**
   * 確認印（画面・一覧・印刷・書き出しの1つの出どころ）。
   * いまは今までの出し方（確認した人の印をすべて・作った人の印は提出後）に final（確認済みか）を足したもの。メールアドレスは入れない
   */
  stamps: function (rec, body) {
    // WS-A fills this in（版にしばった印・確認コード・代理・修正して確認）
    if (!rec) return { final: false, note: '', code: '', items: [], creator: null };
    var items = (rec.approvals || []).filter(function (a) { return a.type === 'approve'; }).map(function (a) {
      return { role: a.role || '', roleLabel: a.roleLabel || '', title: a.title || '', name: a.name || '', at: a.at || '', comment: a.comment || '', step: a.step || '' };
    });
    var sent = STATUS_WAITING.indexOf(rec.status) >= 0 || rec.status === 'approved';
    // v6 への更新がまだの行（schemaV が 6 でない）は、前の決まりの印のまま final:false（spec 1.6）
    var legacy = rec.status === 'approved' && !(Number(rec.schemaV) >= 6);
    return {
      final: rec.status === 'approved' && !legacy,
      note: legacy ? '更新中のため確認コードはまだありません' : '',
      code: '',
      items: items,
      creator: sent && rec.createdByName ? { label: rec.classId ? '担任' : '作成', name: rec.createdByName, at: rec.submittedAt || rec.updatedAt || '' } : null
    };
  },

  /** 確認できる人がいない園・書類 */
  coverage: function (facilityId) {
    // WS-A fills this in（spec 1.1-2 の 4）
    return [];
  },

  /** 確認が終わったときの「確認した版」の行 */
  snapshot: function (rec, body, ctx) {
    // WS-A fills this in（spec 1.1-7）
    return null;
  },

  /**
   * v6 への更新：記録1件分（spec 2.7-4）。Setup.migrateV6 がロックの中で1行ずつ呼ぶ（Setup.rowStep の説明を見てください）。
   * → 記録の行に書く patch か null。記録の内容は tx.body() / tx.saveBody(patch)。同じ記録に2回呼ばれても同じ結果にする
   */
  migrate: function (rec, tx) {
    // WS-A fills this in（自分で確認・管理者だけの確認 → recheck、確認のあとに直していない → 封印して確認した版、cycle・stage・planSeal）
    return null;
  },

  /**
   * v6 の更新を元に戻す：記録1件分（spec 1.6）。「再確認待ち → 確認待ち」は Setup.unmigrateV6 がこの前に行う。
   * → 記録の行に書く patch か null
   */
  unmigrate: function (rec, tx) {
    // WS-A fills this in（ほかに前の版へ戻すものがあれば）
    return null;
  },

  /** 動作の点検（SelfTest.run から呼ぶ）→ [{ key, label, ok, warn, detail }] */
  selfCheck: function () {
    // WS-A fills this in（封印の既知の値・確認した版の行の封印）
    return [];
  }
};

var GS_V_Approval = '6.0.0';
