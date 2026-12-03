/**
 * ほいくAI — メールでのお知らせ（spec 1.1-14・5.5）
 *
 * ・メールは、記録のロックを外してから送ります。送れなくても、画面の操作（提出・確認など）は止めません（send は例外を投げない）
 * ・宛先は確認の流れ・不在の代理に合わせます（Approval.plan の段の候補）
 * ・本文には書類の名前（クラス・日付・種類）と人の名前とリンクだけを入れ、項目に書いた文章は入れません
 *   （確認する人のコメントは、設定 notifyIncludeComment が TRUE のときだけ）
 * ・同じお知らせは2回送りません（「通知」シートの重なり防止のキー）。今日の送信の上限に近いときは送らずに記録します
 */
var Notify = (function () {
  function appUrl() {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  }

  /** 記録を開くリンク（<アプリのURL>#/record/<id>） */
  function link(rec) {
    var u = appUrl();
    return u && rec && rec.id ? u + '#/record/' + encodeURIComponent(rec.id) : u;
  }

  function facilityName(id) {
    if (!id) return '';
    if (id === 'ALL') return '本部';
    var f = Db.all('facilities').filter(function (x) { return x.id === id; })[0];
    return f ? f.name || id : id;
  }

  function className(id) {
    return id ? Records.className(id) : '';
  }

  /** 「12/01」 */
  function md(iso) {
    var s = U.str(iso);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(5, 7) + '/' + s.slice(8, 10) : '';
  }

  /** 書類の呼び名「うさぎ組 12/01 の保育日誌」（項目に書いた文章は使わない） */
  function docLabel(rec) {
    var dt = (DOC_TYPES[rec.docType] || {}).label || '書類';
    var where = rec.classId ? className(rec.classId) : facilityName(rec.facilityId);
    var d = md(rec.date);
    return (where ? where + ' ' : '') + (d ? d + ' の' : '') + dt;
  }

  /** 本文（ラベルと名前だけ） */
  function bodyOf(rec, head, extra) {
    var lines = [head, '', '書類：' + docLabel(rec), '園：' + facilityName(rec.facilityId)];
    if (rec.classId) lines.push('クラス：' + className(rec.classId));
    if (rec.createdByName) lines.push('作った人：' + (rec.writerName ? rec.writerName + '（' + rec.createdByName + '）' : rec.createdByName));
    (extra || []).forEach(function (x) { if (x) lines.push(x); });
    return lines.join('\n');
  }

  function lower(e) { return U.str(e).trim().toLowerCase(); }

  /** 先月（'yyyy-MM'） */
  function prevMonth() {
    var m = U.month();
    var y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7)) - 1;
    if (mo < 1) { mo = 12; y--; }
    return y + '-' + (mo < 10 ? '0' : '') + mo;
  }

  /** この重なり防止のキーで、今月か先月にもう送ったか（月の変わり目に同じお知らせを2回送らないため） */
  function sentBefore(key) {
    return [U.month(), prevMonth()].some(function (m) {
      try {
        return Db.whereEquals('notices', 'dedupeKey', key, Db.partName('notices', m)).some(function (r) { return r.status === 'sent'; });
      } catch (e) { return false; }
    });
  }

  function log(row) {
    try { Db.insert('notices', row); } catch (e) { console.error('通知の記録を残せませんでした: ' + e); }
  }

  /** 1人に1通。→ 1（送れた）/ 'deduped'（もう送ってあった）/ 'skipped'（送信の上限）/ 0（送れなかった） */
  function one(kind, rec, email, subject, body, key) {
    var row = {
      id: U.id('N'), at: U.now(), kind: kind, facilityId: rec ? U.str(rec.facilityId) : '', recordId: rec ? U.str(rec.id) : '',
      to: email, channel: 'mail', subject: subject, dedupeKey: key || '', status: '', error: ''
    };
    try {
      if (key && sentBefore(key)) return 'deduped';
      var quota = -1;
      try { quota = MailApp.getRemainingDailyQuota(); } catch (eq) { quota = -1; }
      if (quota >= 0 && quota < 1) {
        row.status = 'skipped_quota';
        Logs.op(null, 'メールの送信上限のため送らなかった', rec ? rec.id : kind, kind + '：' + subject, rec ? rec.facilityId : '');
        return 'skipped';
      }
      var full = subject.indexOf('【') === 0 ? subject : '【' + APP_NAME + '】' + subject;
      var url = link(rec);
      var mail = { to: email, subject: full, body: body + (url ? '\n\n' + url : '') + '\n\n（このメールは送信専用です）', name: APP_NAME, noReply: true };
      try { MailApp.sendEmail(mail); }
      catch (e1) {
        // noReply が使えないアカウント（Google Workspace でない）もあるので、noReply なしでもう1回
        delete mail.noReply;
        MailApp.sendEmail(mail);
      }
      row.status = 'sent';
      return 1;
    } catch (e) {
      row.status = 'failed';
      row.error = U.truncate(U.str(e && e.message || e), 300);
      console.error('メールを送れませんでした: ' + row.error);
      return 0;
    } finally {
      if (row.status) log(row);
    }
  }

  /**
   * 送る（最終の形）。宛先ごとに1通ずつ送り、「通知」シートに残す。失敗しても例外を投げない → 送れた数
   * dedupeKey：重なり防止のキー（'{to}' を宛先に置きかえる。なければ最後に「:宛先」を足す）
   */
  function send(kind, rec, to, subject, body, dedupeKey) {
    return sendDetail(kind, rec, to, subject, body, dedupeKey).sent;
  }

  /**
   * send と同じ。→ { sent（送れた数）, recipients（宛先の数）, deduped（もう送ってあった数）, skipped（送信の上限で送らなかった数）, failed }
   * 「もう送ってあった」と「送れなかった」「宛先がいない」を分けて画面に伝えるため（ヒヤリハットの第一報）
   */
  function sendDetail(kind, rec, to, subject, body, dedupeKey) {
    var out = { sent: 0, recipients: 0, deduped: 0, skipped: 0, failed: 0 };
    try {
      var seen = {};
      var list = [].concat(to || []).filter(Boolean).map(lower).filter(function (e) {
        if (!e || seen[e]) return false;
        seen[e] = true;
        return true;
      });
      out.recipients = list.length;
      list.forEach(function (email) {
        var key = dedupeKey ? (dedupeKey.indexOf('{to}') >= 0 ? dedupeKey.replace('{to}', email) : dedupeKey + ':' + email) : '';
        var r = one(kind, rec, email, U.str(subject), U.str(body), key);
        if (r === 1) out.sent++;
        else if (r === 'deduped') out.deduped++;
        else if (r === 'skipped') out.skipped++;
        else out.failed++;
      });
    } catch (e) {
      console.error('メールのお知らせ: ' + (e && e.stack || e));
    }
    return out;
  }

  /** 段の候補（まだ埋まっていない段）のメールアドレス。actor は除く */
  function poolEmails(plan, actor, requiredOnly) {
    var out = [];
    (plan && plan.slots || []).forEach(function (s) {
      if (s.waived || s.entry || (requiredOnly && !s.required)) return;
      s.pool.forEach(function (x) { if (x.email !== actor && out.indexOf(x.email) < 0) out.push(x.email); });
    });
    return out;
  }

  function safe(fn) {
    try { return fn(); } catch (e) { console.error('メールのお知らせ: ' + (e && e.stack || e)); return 0; }
  }

  /**
   * 提出（再確認待ちも）されたとき：確認の段の候補（不在の人は除き、任された人を入れる）に。
   * 「自分で直す」で再確認待ちにしたとき・保存の途中で止まって再確認待ちになったときも同じ（spec 1.1）。
   * why：だれの操作でもなく再確認待ちになったわけ（「保存の途中で止まったため」）
   */
  function submitted(rec, ctx, plan, why) {
    return safe(function () {
      var isIncident = rec.docType === 'incident';
      if (isIncident ? !Settings.bool('notifyIncident') : !Settings.bool('notifySubmit')) return 0;
      plan = plan || Approval.progress(rec, Approval.plan(rec));
      var recheck = rec.status === 'recheck';
      var subject = (recheck ? '再確認をお願いします：' : isIncident ? 'ヒヤリハット報告が提出されました：' : '書類が提出されました：') + docLabel(rec);
      var head = why ? 'この書類は、' + why + '、再確認待ちになりました。アプリの「確認・承認」から内容を確かめてください。'
        : (ctx.name || '') + 'さんが' + (recheck ? '直した書類をもう一度' : '') + '提出しました。アプリの「確認・承認」から内容を確かめてください。';
      var body = bodyOf(rec, head, [(why ? '再確認待ちになった時刻：' : '提出：') + md(U.now()) + ' ' + U.now().slice(11, 16)]);
      return send('submitted', rec, poolEmails(plan, ctx.email, false), subject, body, 'submitted:' + rec.id + ':{to}:' + (Number(rec.cycle) || 0));
    });
  }

  /** 確認の段が1つ終わり、まだ残っているとき：残りの段の候補に */
  function stepDone(rec, ctx, plan) {
    return safe(function () {
      var isIncident = rec.docType === 'incident';
      if (isIncident ? !Settings.bool('notifyIncident') : !Settings.bool('notifySubmit')) return 0;
      plan = plan || Approval.progress(rec, Approval.plan(rec));
      var subject = '次の確認をお願いします：' + docLabel(rec);
      var body = bodyOf(rec, (ctx.name || '') + 'さんが確認しました。残りの確認をお願いします。');
      return send('stepDone', rec, poolEmails(plan, ctx.email, true), subject, body, 'stepDone:' + rec.id + ':{to}:' + (Number(rec.cycle) || 0) + ':' + (Number(rec.version) || 1));
    });
  }

  /** 差し戻したとき：作った人に（設定 notifyReturn。コメントは notifyIncludeComment のときだけ） */
  function returned(rec, ctx, comment) {
    return safe(function () {
      if (!Settings.bool('notifyReturn')) return 0;
      var to = [rec.createdBy].filter(function (e) { return e && lower(e) !== ctx.email; });
      var extra = [Settings.bool('notifyIncludeComment') && comment ? '理由：' + comment : '理由は、アプリでこの書類を開くと見られます。'];
      // ボタンの名前は画面（js_review の下のボタン）と同じに：振り返りの段階は「振り返りを提出する」、ほかは「直して再提出」（見直し1・G3）
      var btn = Approval.stageOf(rec) === 'review' ? '振り返りを提出する' : '直して再提出';
      var body = bodyOf(rec, (ctx.name || '') + 'さんから差し戻されました。理由を読んで直し、「' + btn + '」を押してください。', extra);
      return send('returned', rec, to, '差し戻されました：' + docLabel(rec), body, 'returned:' + rec.id + ':{to}:' + (Number(rec.cycle) || 0) + ':' + U.now());
    });
  }

  /**
   * 確認する人が内容を直して確認したとき・ほかの人（主任・園長など）が直した版の確認が終わったとき：作った人に（設定 notifyEdited）
   * editorNames：直した人の名前（確認した人と別の人のとき。空なら、確認した人が直した）
   */
  function edited(rec, ctx, editorNames) {
    return safe(function () {
      if (!Settings.bool('notifyEdited')) return 0;
      var to = [rec.createdBy].filter(function (e) { return e && lower(e) !== ctx.email; });
      var names = [].concat(editorNames || []).filter(Boolean);
      var head = names.length
        ? names.join('・') + 'さんが内容を直し、' + (ctx.name || '') + 'さんが確認しました。'
        : (ctx.name || '') + 'さんが内容を直して確認しました。';
      var body = bodyOf(rec, head + '直したところは、アプリでこの書類の「変更の記録」から見られます。');
      var subject = (names.length ? '直された書類が確認されました：' : '確認する人が直して確認しました：') + docLabel(rec);
      return send('edited', rec, to, subject, body, 'edited:' + rec.id + ':{to}:' + (Number(rec.cycle) || 0) + ':' + (Number(rec.version) || 1));
    });
  }

  /**
   * ヒヤリハットの第一報：その園の園長・主任（不在の人のかわりに任された人）に。確認の流れには関係なく、設定でも止めない。
   * level：けがの程度。同じ程度の第一報は1回だけ → { sent, recipients, deduped, skipped, failed }（sendDetail の形）
   */
  function firstReport(rec, ctx, level, occurredAt) {
    try {
      var P = Approval.pools_(rec.facilityId);
      var to = P.directors.concat(P.leaders).map(function (x) { return x.email; }).filter(function (e) { return e !== ctx.email; });
      var place = facilityName(rec.facilityId) + (rec.classId ? ' ' + className(rec.classId) : '');
      var serious = level === Approval.SERIOUS_LEVEL;
      var subject = serious ? '【至急】受診が必要なけがの第一報：' + place : 'ヒヤリハットの第一報：' + place;
      var at = U.str(occurredAt).replace('T', ' ').slice(0, 16);
      var body = bodyOf(rec, (ctx.name || '') + 'さんから、ヒヤリハット・けがの第一報です。口頭でもすぐに伝え合ってください。',
        ['けがの程度：' + (level || 'まだ選ばれていません'), at ? '起きた日時：' + at : '', '知らせた時刻：' + U.now().replace('T', ' ').slice(0, 16)]);
      return sendDetail('firstReport', rec, to, subject, body, 'firstReport:' + rec.id + ':{to}:' + (level || '-'));
    } catch (e) {
      console.error('メールのお知らせ: ' + (e && e.stack || e));
      return { sent: 0, recipients: 0, deduped: 0, skipped: 0, failed: 1 };
    }
  }

  /**
   * 確認できる人がいない書類が提出された・確認待ちの書類が確認できる人のいない形になったとき：管理者に
   * why：Approval.noApproverWhy。'edited'（確認する人が直したため。直した人は確認できない設定）は、その書類のこととして
   * 提出の回ごとに1回。ほかは、同じ園・同じ種類は1日1回（登録の足りないことを知らせる）
   * → { sent, recipients, deduped, skipped, failed }（sendDetail の形。画面は sent か deduped があれば「管理者に知らせました」）
   */
  function noApprover(rec, ctx, why) {
    try {
      var to = Db.all('users').filter(function (u) {
        return !u.deleted && Auth.statusKey(u.status) === 'active' && Auth.roleKey(u.role) === 'admin';
      }).map(function (u) { return u.email; });
      if (why === 'edited') {
        var body = bodyOf(rec, '確認待ちのこの書類は、確認する人が内容を直しました。この法人の設定（直した人は確認できない）では、ほかに確認できる人がいないため、確認されないままです。' +
          'アプリの「クラス・職員」で確認する人（主任・園長、または代理で確認できる本部の人）を登録するか、「アプリの設定」→「確認の流れ」の「確認する人が内容を直したとき」を見直してください。');
        return sendDetail('noApprover', rec, to, '確認する人がいない書類があります（確認する人が直したため）：' + docLabel(rec),
          body, 'noApprover:' + rec.id + ':{to}:edited:' + (Number(rec.cycle) || 0));
      }
      var body2 = bodyOf(rec, 'この書類を確認できる人（主任・園長、または代理で確認できる本部の人）が登録されていません。アプリの「クラス・職員」で、確認する人を登録してください。');
      return sendDetail('noApprover', rec, to, '確認する人がいない書類が提出されました：' + facilityName(rec.facilityId),
        body2, 'noApprover:' + rec.facilityId + ':{to}:' + rec.docType + ':' + U.today());
    } catch (e) {
      console.error('メールのお知らせ: ' + (e && e.stack || e));
      return { sent: 0, recipients: 0, deduped: 0, skipped: 0, failed: 1 };
    }
  }

  /**
   * 確認待ちの書類の内容を直したため、確認をお願いする人が変わったとき（直した人・記入者は段から外れ、段がほかの人に回った）：
   * 新しく候補になった人に（to。提出のお知らせと同じ設定で止められる）
   */
  function reassigned(rec, ctx, to) {
    return safe(function () {
      var isIncident = rec.docType === 'incident';
      if (isIncident ? !Settings.bool('notifyIncident') : !Settings.bool('notifySubmit')) return 0;
      var list = [].concat(to || []).filter(function (e) { return e && lower(e) !== ctx.email; });
      var body = bodyOf(rec, (ctx.name || '') + 'さんが、確認待ちのこの書類の内容を直したため、確認をお願いする人が変わりました。アプリの「確認・承認」から内容を確かめてください。');
      return send('reassigned', rec, list, '確認をお願いします：' + docLabel(rec), body,
        'reassigned:' + rec.id + ':{to}:' + (Number(rec.cycle) || 0) + ':' + (Number(rec.version) || 1));
    });
  }

  /** 利用の申請があったとき：管理者と、その園の園長に */
  function request(user) {
    return safe(function () {
      var to = Db.all('users').filter(function (u) {
        var r = Auth.roleKey(u.role);
        return !u.deleted && Auth.statusKey(u.status) === 'active' && (r === 'admin' || (r === 'director' && u.facilityId === user.facilityId));
      }).map(function (u) { return u.email; });
      return send('request', null, to, '利用の申請がありました：' + user.name,
        user.name + '（' + user.email + '）さんから利用の申請がありました。アプリの「クラス・職員」→「職員」で承認してください。', '');
    });
  }

  /**
   * 設定の「メール」のカード：今日あと何通送れるか（Google の1日の上限）と、今月の送れなかった数 → { quota, failed, skipped }
   * quota は分からないとき null。例外は投げない
   */
  function status() {
    var out = { quota: null, failed: 0, skipped: 0 };
    try { out.quota = MailApp.getRemainingDailyQuota(); } catch (e) { out.quota = null; }
    try {
      Db.all('notices', Db.partName('notices', U.month())).forEach(function (r) {
        if (r.status === 'failed') out.failed++;
        else if (r.status === 'skipped_quota') out.skipped++;
      });
    } catch (e2) { /* 通知のシートがまだない */ }
    return out;
  }

  /** 動作の点検（SelfTest.run から呼ぶ）。メールの残りは SelfTest が見るので、ここでは足さない */
  function selfCheck() {
    return [];
  }

  return {
    submitted: submitted, returned: returned, request: request, noApprover: noApprover, reassigned: reassigned,
    edited: edited, stepDone: stepDone, firstReport: firstReport, selfCheck: selfCheck, send: send, sendDetail: sendDetail, status: status,
    docLabel: docLabel
  };
})();

var GS_V_Notify = '6.0.0';
