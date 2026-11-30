/**
 * ほいくAI — Googleドキュメント・PDFへの書き出し、メール通知
 */
var Exporter = (function () {

  function share(fileId, email, role) {
    if (!email) return;
    try {
      if (typeof Drive !== 'undefined' && Drive.Permissions) {
        Drive.Permissions.create({ role: role || 'writer', type: 'user', emailAddress: email }, fileId, { sendNotificationEmail: false, supportsAllDrives: true });
        return;
      }
    } catch (e) { /* 次の方法で */ }
    try {
      var f = DriveApp.getFileById(fileId);
      if (role === 'reader') f.addViewer(email); else f.addEditor(email);
    } catch (e2) { console.error('共有できませんでした: ' + e2); }
  }

  function folderFor(rec) {
    var fac = Db.get('facilities', rec.facilityId) || {};
    return Folders.get(['書類', fac.name || rec.facilityId, U.fiscalYear(rec.date) + '年度', (DOC_TYPES[rec.docType] || {}).label]);
  }

  function valueText(f, v) {
    if (f.type === 'date') return v ? U.dateJa(v) : '';
    if (f.type === 'datetime') return v ? U.dateJa(v.slice(0, 10)) + ' ' + U.str(v).slice(11, 16) : '';
    if (f.type === 'month') return v ? v.replace(/^(\d{4})-(\d{2})$/, function (a, y, m) { return y + '年' + Number(m) + '月'; }) : '';
    return U.str(v);
  }

  /** 記録の内容を Googleドキュメントに書く */
  function buildDoc(rec, folder) {
    var tpl = rec.template;
    var fac = Db.get('facilities', rec.facilityId) || {};
    var doc = DocumentApp.create(rec.title);
    var body = doc.getBody();
    body.setMarginTop(42).setMarginBottom(42).setMarginLeft(48).setMarginRight(48);
    var style = (DOC_TYPES[rec.docType] || {}).printStyle;
    var c = rec.content || {};
    if (style === 'letter') {
      body.appendParagraph(valueText({ type: 'date' }, c.date)).setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
      body.appendParagraph(U.str(c.audience));
      body.appendParagraph((fac.name || '') + (fac.director ? '\n園長　' + fac.director : '')).setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
      body.appendParagraph(U.str(c.subject)).setHeading(DocumentApp.ParagraphHeading.HEADING1).setAlignment(DocumentApp.HorizontalAlignment.CENTER);
      body.appendParagraph(U.str(c.body));
      if (c.deadline) body.appendParagraph('締切・期日：' + c.deadline);
      if (c.contact) body.appendParagraph('お問い合わせ：' + c.contact);
      tpl.fields.forEach(function (f) {
        if (['date', 'audience', 'subject', 'body', 'deadline', 'contact', 'kind'].indexOf(f.key) >= 0) return;
        appendField(body, f, c[f.key]);
      });
    } else {
      body.appendParagraph(rec.title).setHeading(DocumentApp.ParagraphHeading.HEADING1);
      var meta = [(fac.name || ''), rec.classId ? Records.className(rec.classId) : '', '作成：' + (rec.createdByName || '')].filter(String).join('　');
      body.appendParagraph(meta).setForegroundColor('#555555');
      var stamps = (rec.approvals || []).filter(function (a) { return a.type === 'approve'; });
      if (stamps.length) body.appendParagraph('確認：' + stamps.map(function (a) { return a.roleLabel + ' ' + a.name + '（' + U.str(a.at).slice(0, 10) + '）'; }).join('、')).setForegroundColor('#555555');
      tpl.fields.forEach(function (f) { appendField(body, f, c[f.key]); });
    }
    doc.saveAndClose();
    moveToFolder(DriveApp.getFileById(doc.getId()), folder);
    return doc;
  }

  function moveToFolder(file, folder) {
    try { file.moveTo(folder); } catch (e) {
      try { folder.addFile(file); DriveApp.getRootFolder().removeFile(file); } catch (e2) { /* そのまま */ }
    }
  }

  function appendField(body, f, v) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return;
    body.appendParagraph(f.label).setHeading(DocumentApp.ParagraphHeading.HEADING3);
    if (f.type === 'table' && Array.isArray(v)) {
      var head = (f.rows ? [''] : []).concat(f.columns.map(function (c) { return c.label; }));
      var cells = [head].concat(v.map(function (r) {
        return (f.rows ? [U.str(r.row)] : []).concat(f.columns.map(function (c) { return U.str(r[c.key]); }));
      }));
      var t = body.appendTable(cells);
      t.getRow(0).editAsText().setBold(true);
    } else {
      body.appendParagraph(valueText(f, v));
    }
  }

  function toDoc(p, ctx) {
    var rec = Records.get({ id: p.id }, ctx);
    var doc = buildDoc(rec, folderFor(rec));
    share(doc.getId(), ctx.email, 'writer');
    Db.update('records', rec.id, { docUrl: doc.getUrl() });
    Logs.op(ctx, 'ドキュメントに書き出し', rec.id, rec.title, rec.facilityId);
    return { url: doc.getUrl() };
  }

  function toPdf(p, ctx) {
    var rec = Records.get({ id: p.id }, ctx);
    var folder = folderFor(rec);
    var doc = buildDoc(rec, folder);
    var pdf = folder.createFile(DriveApp.getFileById(doc.getId()).getAs('application/pdf').setName(rec.title + '.pdf'));
    DriveApp.getFileById(doc.getId()).setTrashed(true);
    if (!p.silent) share(pdf.getId(), ctx.email, 'reader');
    Db.update('records', rec.id, { pdfUrl: pdf.getUrl() });
    Logs.op(ctx, 'PDFで保管', rec.id, rec.title, rec.facilityId);
    return { url: pdf.getUrl() };
  }

  return { toDoc: toDoc, toPdf: toPdf, share: share, moveToFolder: moveToFolder };
})();

/** メールでのお知らせ（設定で切り替え） */
var Notify = (function () {
  function approvers(facilityId) {
    return Db.all('users').filter(function (u) {
      var r = Auth.roleKey(u.role);
      return !u.deleted && Auth.statusKey(u.status) === 'active' && u.facilityId === facilityId && (r === 'leader' || r === 'director');
    }).map(function (u) { return u.email; });
  }

  function appUrl() {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  }

  function send(to, subject, body) {
    if (!to || !to.length) return;
    try {
      MailApp.sendEmail({ to: to.join(','), subject: '【' + APP_NAME + '】' + subject, body: body + '\n\n' + appUrl(), name: APP_NAME });
    } catch (e) { console.error('メールを送れませんでした: ' + e); }
  }

  function submitted(rec, ctx) {
    var isIncident = rec.docType === 'incident';
    if (isIncident ? !Settings.bool('notifyIncident') : !Settings.bool('notifySubmit')) return;
    var to = approvers(rec.facilityId).filter(function (e) { return e !== ctx.email; });
    send(to, (isIncident ? 'ヒヤリハット報告が提出されました：' : '書類が提出されました：') + rec.title,
      ctx.name + 'さんが「' + rec.title + '」を提出しました。アプリの「確認・承認」から内容を確認してください。');
  }

  function returned(rec, ctx, comment) {
    if (!Settings.bool('notifySubmit')) return;
    send([rec.createdBy], '書類が差し戻されました：' + rec.title, ctx.name + 'さんから「' + rec.title + '」が差し戻されました。\n理由：' + comment);
  }

  function request(user) {
    var to = Db.all('users').filter(function (u) {
      var r = Auth.roleKey(u.role);
      return !u.deleted && Auth.statusKey(u.status) === 'active' && (r === 'admin' || (r === 'director' && u.facilityId === user.facilityId));
    }).map(function (u) { return u.email; });
    send(to, '利用の申請がありました：' + user.name, user.name + '（' + user.email + '）さんから利用の申請がありました。アプリの「クラス・職員」→「職員」で承認してください。');
  }

  return { submitted: submitted, returned: returned, request: request };
})();
