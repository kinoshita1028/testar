/**
 * ほいくAI — 印刷・保存（PDF・Word・Googleドキュメント・ZIP・Excel・CSV）、メール通知
 *
 * ・ファイルはいったん Googleドキュメントに書いてから変換します（一時ドキュメントは必ずゴミ箱へ）。
 * ・小さなファイルはそのまま画面に渡してダウンロード。大きいとき・スマホで保存できないときは
 *   「ダウンロード用（一時）」フォルダに置き、開いた人だけに閲覧で共有したリンクを返します。
 * ・ドライブに保管するときは「書類／園／年度／書類の種類」のフォルダに、上書きせず名前に (2) (3) を付けて保存します。
 * ・どの記録も、その記録を見られる人だけが書き出せます（まとめて書き出すときも1件ずつ確かめます）。
 */
var Exporter = (function () {
  var MIME = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    csv: 'text/csv',
    zip: 'application/zip'
  };
  var LIM = {
    inline: 3 * 1024 * 1024, // これより大きいファイルは、ドライブに置いてリンクで渡す
    bulk: 100,               // 1つのPDF・Wordにまとめられる件数
    zip: 30,                 // 別々のPDF（ZIP）にできる件数（1件ずつ変換するので時間がかかる）
    list: 3000               // 一覧（Excel・CSV）の行数
  };
  var TEMP_FOLDER = 'ダウンロード用（一時）';
  var TEMP_DAYS = 14;
  var ISSUES_KEY = 'EXPORT_ISSUES';
  var A4 = { w: 595.28, h: 841.89 }; // pt

  var PRESETS = {
    weekDiary: { docType: 'diary', label: 'この週の日誌', range: 'week' },
    monthDiary: { docType: 'diary', label: 'この月の日誌', range: 'month' },
    monthIncident: { docType: 'incident', label: 'この月のヒヤリハット', range: 'month' }
  };

  /* ---------- 共有・フォルダ・名前 ---------- */

  function ownerEmail() {
    try { return U.str(Session.getEffectiveUser().getEmail()).toLowerCase(); } catch (e) { return ''; }
  }

  /** ファイルを1人に共有（reader＝閲覧 / writer＝編集）。通知メールは送らない */
  function share(fileId, email, role) {
    if (!email || U.str(email).toLowerCase() === ownerEmail()) return;
    role = role === 'reader' ? 'reader' : 'writer';
    // すでに編集できる人に「閲覧」を付けると、Drive では編集の権限が閲覧に下がってしまうことがあるので、先に確かめる
    if (hasEditAccess(fileId, email)) return;
    try {
      if (typeof Drive !== 'undefined' && Drive && Drive.Permissions) {
        Drive.Permissions.create({ role: role, type: 'user', emailAddress: email }, fileId, { sendNotificationEmail: false, supportsAllDrives: true });
        return;
      }
    } catch (e) { /* 次の方法で */ }
    try {
      var f = DriveApp.getFileById(fileId);
      if (role === 'reader') f.addViewer(email); else f.addEditor(email);
    } catch (e2) { console.error('共有できませんでした: ' + e2); }
  }

  /** その人がすでにファイルを編集できるか（わからないときは false） */
  function hasEditAccess(fileId, email) {
    var em = U.str(email).toLowerCase();
    try {
      var eds = DriveApp.getFileById(fileId).getEditors();
      for (var i = 0; i < eds.length; i++) {
        if (U.str(eds[i].getEmail()).toLowerCase() === em) return true;
      }
    } catch (e) { /* 確かめられないときは、そのまま共有する */ }
    return false;
  }

  function moveToFolder(file, folder) {
    try { file.moveTo(folder); } catch (e) {
      try { folder.addFile(file); DriveApp.getRootFolder().removeFile(file); } catch (e2) { /* そのまま */ }
    }
  }

  /** 一時ファイルを消す。ゴミ箱に入れるだけだと30日間ドライブの容量を使うので、できれば完全に消す */
  function trash(fileId) {
    if (!fileId) return;
    try {
      if (typeof Drive !== 'undefined' && Drive && Drive.Files) { Drive.Files.remove(fileId, { supportsAllDrives: true }); return; }
    } catch (e) { /* ゴミ箱へ */ }
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e2) { console.error('一時ファイルを片づけられませんでした: ' + fileId + ' ' + e2); }
  }

  /** ドライブのファイルのURLから ID を取り出す */
  function fileIdOf(url) {
    var m = /\/d\/([A-Za-z0-9_\-]{6,})/.exec(U.str(url)) || /[?&]id=([A-Za-z0-9_\-]{6,})/.exec(U.str(url));
    return m ? m[1] : '';
  }

  /** ゴミ箱の記録は書き出さない（1件でも、まとめてでも同じ） */
  function assertLive(rec) {
    if (rec && rec.deleted) throw new AppError('ゴミ箱（削除したもの）の記録は書き出せません。「削除したもの」から元に戻してからお試しください。', 'DELETED');
  }

  /** 保管先：書類／園／年度／書類の種類 */
  function folderPath(rec) {
    var fac = Db.get('facilities', rec.facilityId) || {};
    return ['書類', fac.name || rec.facilityId, U.fiscalYear(rec.date) + '年度', (DOC_TYPES[rec.docType] || {}).label || 'その他'];
  }
  function folderFor(rec) {
    return Folders.get(folderPath(rec));
  }
  function placeOf(rec) {
    return 'ドライブ：' + APP_NAME + 'のファイル › ' + folderPath(rec).join(' › ');
  }

  function cleanName(s, max) {
    s = U.str(s).replace(/[\\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max) : s;
  }

  /** 「2026-12-01_保育日誌_うさぎ組」の形（拡張子なし） */
  function baseName(rec) {
    var label = (DOC_TYPES[rec.docType] || {}).label || '書類';
    var parts = [rec.date || U.today(), label];
    var cls = Records.className(rec.classId);
    if (cls) parts.push(cls);
    else {
      var t = cleanName(U.str(rec.title).replace(/^\d{1,2}\/\d{1,2}\s*/, ''), 30);
      if (t && t !== label) parts.push(t);
    }
    return parts.map(function (p) { return cleanName(p, 40).replace(/ /g, '_'); }).filter(String).join('_');
  }

  function splitExt(name) {
    var dot = name.lastIndexOf('.');
    return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  }

  function nameTaken(folder, name) {
    var it = folder.getFilesByName(name);
    while (it.hasNext()) { if (!it.next().isTrashed()) return true; }
    return false;
  }

  /** 同じ名前があれば (2) (3)… を付ける（上書きしない） */
  function uniqueName(folder, name) {
    var se = splitExt(name);
    for (var n = 1; n < 100; n++) {
      var cand = n === 1 ? name : se[0] + '(' + n + ')' + se[1];
      if (!nameTaken(folder, cand)) return cand;
    }
    return se[0] + '_' + Utilities.getUuid().slice(0, 6) + se[1];
  }

  /** ZIPの中で名前がぶつからないように */
  function uniqueIn(used, name) {
    var se = splitExt(name), cand = name, n = 1;
    while (used[cand]) { n++; cand = se[0] + '(' + n + ')' + se[1]; }
    used[cand] = true;
    return cand;
  }

  /* ---------- ドキュメントに書く ---------- */

  function valueText(f, v) {
    if (f.type === 'date') return v ? U.dateJa(v) : '';
    if (f.type === 'datetime') return v ? U.dateJa(U.str(v).slice(0, 10)) + ' ' + U.str(v).slice(11, 16) : '';
    if (f.type === 'month') return v ? U.str(v).replace(/^(\d{4})-(\d{2})$/, function (a, y, m) { return y + '年' + Number(m) + '月'; }) : '';
    return U.str(v);
  }

  function isEmpty(v) {
    if (v === undefined || v === null || v === '') return true;
    if (Array.isArray(v)) return !v.some(function (r) { return Object.keys(r || {}).some(function (k) { return k !== 'row' && U.str(r[k]).trim(); }); });
    return !U.str(v).trim();
  }

  /** 本文への書き込み（作ったときの空の1段落目を使い回す） */
  function writer(body) {
    var used = false;
    function para(text) {
      text = U.str(text);
      if (!used) {
        used = true;
        var ps = body.getParagraphs();
        if (ps.length) { ps[0].setText(text); return ps[0]; }
      }
      return body.appendParagraph(text);
    }
    return {
      para: para,
      /** 複数行の文章は1行ずつ段落にする */
      lines: function (text) {
        var last = null;
        U.str(text).replace(/\r\n?/g, '\n').split('\n').forEach(function (l) { last = para(l); });
        return last;
      },
      table: function (cells) { used = true; return body.appendTable(cells); },
      pageBreak: function () { if (used) body.appendPageBreak(); },
      used: function () { return used; }
    };
  }

  function soft(p, size) {
    if (p && p.getText()) {
      var t = p.editAsText();
      t.setForegroundColor('#555555');
      if (size) t.setFontSize(size);
    }
    return p;
  }

  function appendField(w, f, v) {
    if (isEmpty(v)) return;
    w.para(f.label).setHeading(DocumentApp.ParagraphHeading.HEADING3);
    if (f.type === 'table' && Array.isArray(v)) {
      var cols = f.columns || [];
      var head = (f.rows ? [''] : []).concat(cols.map(function (c) { return U.str(c.label); }));
      var cells = [head].concat(v.map(function (r) {
        return (f.rows ? [U.str(r.row)] : []).concat(cols.map(function (c) { return U.str(r[c.key]); }));
      }));
      var t = w.table(cells);
      t.setBorderColor('#8A7A6A');
      var hr = t.getRow(0);
      hr.editAsText().setBold(true);
      for (var i = 0; i < hr.getNumCells(); i++) hr.getCell(i).setBackgroundColor('#F4ECDD');
    } else {
      w.lines(valueText(f, v));
    }
  }

  /** 1件の記録をドキュメントに書く（rec は Records.get の結果） */
  function writeRecord(w, rec) {
    var tpl = rec.template || { fields: [] };
    var fac = Db.get('facilities', rec.facilityId) || {};
    var style = (DOC_TYPES[rec.docType] || {}).printStyle;
    var c = rec.content || {};
    var H = DocumentApp.ParagraphHeading, A = DocumentApp.HorizontalAlignment;
    if (style === 'letter') {
      w.para(valueText({ type: 'date' }, c.date)).setAlignment(A.RIGHT);
      w.para(U.str(c.audience));
      w.para(fac.name || '').setAlignment(A.RIGHT);
      if (fac.director) w.para('園長　' + fac.director).setAlignment(A.RIGHT);
      w.para(U.str(c.subject) || rec.title).setHeading(H.HEADING1).setAlignment(A.CENTER);
      w.lines(c.body);
      if (c.deadline) w.para('締切・期日：' + c.deadline);
      if (c.contact) w.para('お問い合わせ：' + c.contact);
      tpl.fields.forEach(function (f) {
        if (['date', 'audience', 'subject', 'body', 'deadline', 'contact', 'kind'].indexOf(f.key) >= 0) return;
        appendField(w, f, c[f.key]);
      });
      return;
    }
    var title = w.para(rec.title).setHeading(style === 'newsletter' ? H.TITLE : H.HEADING1);
    if (style === 'newsletter') title.setAlignment(A.CENTER);
    var meta = [fac.name || '', rec.classId ? Records.className(rec.classId) : '', rec.createdByName ? '作成：' + rec.createdByName : '',
      (STATUS_DEFS[rec.status] || {}).label || ''].filter(String).join('　');
    if (meta) soft(w.para(meta), 10);
    var stamps = (rec.approvals || []).filter(function (a) { return a.type === 'approve'; });
    if (stamps.length) soft(w.para('確認：' + stamps.map(function (a) { return a.roleLabel + ' ' + a.name + '（' + U.str(a.at).slice(0, 10) + '）'; }).join('、')), 10);
    tpl.fields.forEach(function (f) {
      if (style === 'newsletter' && f.key === 'title') return;
      appendField(w, f, c[f.key]);
    });
  }

  /** 記録（1件または複数）を書いた Googleドキュメントを作る。複数のときは1件ごとに改ページ */
  function buildDoc(recs, name) {
    var doc = DocumentApp.create(name);
    var body = doc.getBody();
    body.setPageWidth(A4.w).setPageHeight(A4.h);
    body.setMarginTop(42).setMarginBottom(42).setMarginLeft(48).setMarginRight(48);
    var w = writer(body);
    recs.forEach(function (rec) {
      w.pageBreak();
      writeRecord(w, rec);
    });
    doc.saveAndClose();
    return doc;
  }

  /** 一時ドキュメントを作って fn に渡し、うまくいってもいかなくても必ずゴミ箱へ */
  function withTempDoc(recs, name, fn) {
    var id = '';
    try {
      var doc = buildDoc(recs, '一時_' + name);
      id = doc.getId();
      return fn(id);
    } finally {
      trash(id);
    }
  }

  /** ドライブの変換（Word・Excel）。Googleのファイルを指定の形式で取り出す */
  function exportAs(fileId, mime) {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '/export?mimeType=' + encodeURIComponent(mime), {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      throw new AppError('ファイルの形式を変えられませんでした（' + res.getResponseCode() + '）。少し待ってからもう一度お試しください。', 'EXPORT');
    }
    return res.getBlob();
  }

  function pdfBlob(docId, name) {
    return DriveApp.getFileById(docId).getAs(MIME.pdf).setName(name);
  }

  function docxBlob(docId, name) {
    return exportAs(docId, MIME.docx).setName(name);
  }

  /* ---------- 画面への渡し方 ---------- */

  function tempFolder() {
    var folder = Folders.get([TEMP_FOLDER]);
    // 古い一時ファイルを片づける（古いものだけをドライブで探す。1回に少しずつ）
    try {
      var limit = new Date(Date.now() - TEMP_DAYS * 86400000).toISOString().slice(0, 19);
      var it = folder.searchFiles("modifiedDate < '" + limit + "' and trashed = false"), n = 0;
      while (it.hasNext() && n < 40) {
        var f = it.next(); n++;
        trash(f.getId());
      }
    } catch (e) { console.error('一時ファイルの片づけ: ' + e); }
    return folder;
  }

  /** ドライブの一時置き場に置き、開いた人だけに閲覧で共有 */
  function saveTemp(blob, ctx) {
    var folder = tempFolder();
    blob.setName(uniqueName(folder, blob.getName()));
    var file = folder.createFile(blob);
    share(file.getId(), ctx.email, 'reader');
    return file;
  }

  /**
   * できたファイルを画面に渡す
   * delivery: download（画面でダウンロード）/ link（ドライブのリンク）/ both（両方。スマホ向け）
   * 大きいファイルは、download でもリンクで渡す
   */
  function deliver(blob, ctx, delivery) {
    var bytes = blob.getBytes();
    var out = { name: blob.getName(), mime: blob.getContentType(), size: bytes.length };
    var big = bytes.length > LIM.inline;
    if (delivery !== 'link' && !big) out.data = Utilities.base64Encode(bytes);
    if (delivery === 'link' || delivery === 'both' || big) {
      var file = saveTemp(blob, ctx);
      out.url = file.getUrl();
      out.name = file.getName();
      out.temp = true;
      out.keepDays = TEMP_DAYS;
      out.big = big;
    }
    return out;
  }

  function deliveryOf(p) {
    return ['download', 'link', 'both'].indexOf(p.delivery) >= 0 ? p.delivery : 'download';
  }

  /* ---------- 1件の記録 ---------- */

  /** Googleドキュメントで開く（編集できるコピーを作って、開いた人に編集で共有） */
  function toDoc(p, ctx) {
    var rec = Records.get({ id: p.id }, ctx);
    assertLive(rec);
    var folder = folderFor(rec);
    var doc = buildDoc([rec], uniqueName(folder, baseName(rec)));
    var file = DriveApp.getFileById(doc.getId());
    moveToFolder(file, folder);
    share(doc.getId(), ctx.email, 'writer');
    Db.update('records', rec.id, { docUrl: doc.getUrl() });
    Logs.op(ctx, 'ドキュメントに書き出し', rec.id, rec.title, rec.facilityId);
    return { url: doc.getUrl(), name: file.getName(), place: placeOf(rec) };
  }

  /**
   * PDFをドライブに保管（書類／園／年度／種類のフォルダ）
   * 保管した人には閲覧で共有。自動保管（確認済みになったとき）は、確認した人と作った人に共有します。
   * ほかの人は、記録の「保管したPDFを開く」（export.open）で、そのとき見る権限を確かめてから共有します。
   */
  function archive(rec, ctx, auto) {
    assertLive(rec);
    var folder = folderFor(rec);
    var name = uniqueName(folder, baseName(rec) + '.pdf');
    var blob = withTempDoc([rec], name, function (id) { return pdfBlob(id, name); });
    var file = folder.createFile(blob);
    share(file.getId(), ctx.email, 'reader');
    if (auto && rec.createdBy && rec.createdBy !== ctx.email) share(file.getId(), rec.createdBy, 'reader');
    Db.update('records', rec.id, { pdfUrl: file.getUrl() });
    Logs.op(ctx, auto ? 'PDFを自動で保管' : 'PDFで保管', rec.id, rec.title + '（' + file.getName() + '）', rec.facilityId);
    return { url: file.getUrl(), name: file.getName(), place: placeOf(rec) };
  }

  /** 画面からの「ドライブに保管」。自動保管の扱い（silent など）は画面からは選べない */
  function toPdf(p, ctx) {
    return archive(Records.get({ id: p.id }, ctx), ctx, false);
  }

  /**
   * 記録に保存してあるドキュメント・PDFを開く。見る権限を確かめてから、開く人に閲覧で共有してURLを返す
   * （ファイルは作った人にしか共有されていないので、ほかの人がURLを直接開くと「アクセス権が必要です」になるため）
   */
  function openSaved(p, ctx) {
    var r = Db.get('records', p.id);
    if (!r) throw new AppError('記録が見つかりませんでした。', 'NOT_FOUND');
    Auth.assert(Auth.canView(ctx, r), 'この記録を見る権限がありません。');
    var kind = p.kind === 'doc' ? 'doc' : 'pdf';
    var id = fileIdOf(kind === 'doc' ? r.docUrl : r.pdfUrl);
    if (!id) throw new AppError(kind === 'doc' ? 'この記録のドキュメントはまだ作られていません。' : 'この記録のPDFはまだ保管されていません。', 'NOT_FOUND');
    var file = null;
    try { file = DriveApp.getFileById(id); if (file.isTrashed()) file = null; } catch (e) { file = null; }
    if (!file) throw new AppError('ファイルが見つかりませんでした。ドライブで削除されたかもしれません。「印刷・保存」からもう一度作ってください。', 'NOT_FOUND');
    share(id, ctx.email, 'reader');
    Logs.op(ctx, kind === 'doc' ? '保存したドキュメントを開く' : '保管したPDFを開く', r.id, r.title + '（' + file.getName() + '）', r.facilityId);
    return { url: file.getUrl(), name: file.getName() };
  }

  /** 1件を PDF・Word・ドキュメント・ドライブ保管で */
  function record(p, ctx) {
    var format = p.format;
    if (format === 'gdoc') return toDoc(p, ctx);
    if (format === 'drive') return toPdf({ id: p.id }, ctx);
    if (format !== 'pdf' && format !== 'docx') throw new AppError('ファイルの形式が正しくありません。');
    var rec = Records.get({ id: p.id }, ctx);
    assertLive(rec);
    var name = baseName(rec) + (format === 'pdf' ? '.pdf' : '.docx');
    var blob = withTempDoc([rec], name, function (id) { return format === 'pdf' ? pdfBlob(id, name) : docxBlob(id, name); });
    Logs.op(ctx, (format === 'pdf' ? 'PDF' : 'Word') + 'でダウンロード', rec.id, rec.title, rec.facilityId);
    return deliver(blob, ctx, deliveryOf(p));
  }

  /* ---------- まとめて ---------- */

  function rangeOf(preset, date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(U.str(date))) date = U.today();
    if (preset.range === 'week') { var ws = U.weekStart(date); return { from: ws, to: U.addDays(ws, 6) }; }
    var from = date.slice(0, 7) + '-01';
    return { from: from, to: U.addDays(U.addDays(from, 32).slice(0, 7) + '-01', -1) };
  }

  /** まとめる記録を集める（見られる記録だけ） */
  function collect(p, ctx) {
    var rows, title = '', range = null;
    if (p.preset) {
      var ps = PRESETS[p.preset];
      if (!ps) throw new AppError('まとめ方が正しくありません。');
      if (p.facilityId) Auth.assertFacility(ctx, p.facilityId);
      range = rangeOf(ps, p.date);
      rows = Db.all('records').filter(function (r) {
        return !r.deleted && r.docType === ps.docType && Auth.canView(ctx, r) && r.date >= range.from && r.date <= range.to &&
          (!p.facilityId || r.facilityId === p.facilityId) && (!p.classId || r.classId === p.classId);
      });
      title = ps.label;
    } else {
      var ids = U.list(p.ids);
      if (!ids.length) throw new AppError('まとめる記録を選んでください。');
      if (ids.length > Math.max(LIM.bulk, LIM.zip) * 2) throw new AppError('選んだ記録が多すぎます。');
      var got = Db.getMany('records', ids);
      rows = [];
      ids.forEach(function (id) {
        var r = got[id];
        if (!r) throw new AppError('見つからない記録が含まれています。一覧を読み込み直してください。', 'NOT_FOUND');
        Auth.assert(Auth.canView(ctx, r), '見る権限のない記録が含まれています。');
        if (!r.deleted && rows.indexOf(r) < 0) rows.push(r);
      });
    }
    rows.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return U.str(Records.className(a.classId)) < U.str(Records.className(b.classId)) ? -1 : 1;
    });
    return { rows: rows, title: title, range: range };
  }

  function bulkName(rows, range) {
    var dates = rows.map(function (r) { return r.date; }).sort();
    var from = range ? range.from : dates[0], to = range ? range.to : dates[dates.length - 1];
    var span = from === to ? from : from + '〜' + (from.slice(0, 4) === to.slice(0, 4) ? to.slice(5) : to);
    if (range && range.from.slice(8) === '01' && range.to.slice(0, 7) === range.from.slice(0, 7) && U.addDays(range.to, 1).slice(8) === '01') span = range.from.slice(0, 7);
    var types = {}, classes = {}, facs = {};
    rows.forEach(function (r) { types[r.docType] = 1; classes[r.classId || ''] = 1; facs[r.facilityId] = 1; });
    var tk = Object.keys(types), ck = Object.keys(classes), fk = Object.keys(facs);
    var parts = [span, tk.length === 1 ? (DOC_TYPES[tk[0]] || {}).label : '書類のまとめ'];
    if (ck.length === 1 && ck[0]) parts.push(Records.className(ck[0]));
    else if (fk.length === 1) parts.push((Db.get('facilities', fk[0]) || {}).name || '');
    parts.push(rows.length + '件');
    return parts.map(function (s) { return cleanName(s, 40).replace(/ /g, '_'); }).filter(String).join('_');
  }

  function bulk(p, ctx) {
    var format = p.format;
    if (['pdf', 'docx', 'zip'].indexOf(format) < 0) throw new AppError('ファイルの形式が正しくありません。');
    var c = collect(p, ctx);
    if (!c.rows.length) throw new AppError((c.title ? c.title + 'は' : '') + 'まとめる記録がありませんでした。期間やクラスを変えてみてください。', 'EMPTY');
    var max = format === 'zip' ? LIM.zip : LIM.bulk;
    if (c.rows.length > max) throw new AppError(c.rows.length + '件あります。一度にまとめられるのは' + max + '件までです。期間やクラスをしぼってください。', 'TOO_MANY');
    var recs = c.rows.map(function (r) { return Records.get({ id: r.id }, ctx); });
    var base = bulkName(c.rows, c.range);
    var blob;
    if (format === 'zip') {
      var used = {};
      var blobs = recs.map(function (rec) {
        var name = uniqueIn(used, baseName(rec) + '.pdf');
        return withTempDoc([rec], name, function (id) { return pdfBlob(id, name); });
      });
      blob = Utilities.zip(blobs, base + '.zip');
    } else {
      var name = base + (format === 'pdf' ? '.pdf' : '.docx');
      blob = withTempDoc(recs, name, function (id) { return format === 'pdf' ? pdfBlob(id, name) : docxBlob(id, name); });
    }
    var facs = {};
    c.rows.forEach(function (r) { facs[r.facilityId] = 1; });
    Logs.op(ctx, 'まとめて書き出し', c.rows.length + '件', blob.getName() + '：' + c.rows.map(function (r) { return r.id; }).join(','), Object.keys(facs).length === 1 ? Object.keys(facs)[0] : '');
    var out = deliver(blob, ctx, deliveryOf(p));
    out.count = c.rows.length;
    return out;
  }

  /* ---------- 一覧（Excel・CSV） ---------- */

  function cellText(f, v) {
    if (Array.isArray(v)) {
      return v.map(function (r) {
        return (r.row ? r.row + '：' : '') + (f.columns || []).map(function (c) { return U.str(r[c.key]); }).filter(String).join(' / ');
      }).filter(function (s) { return s && !/：$/.test(s); }).join('\n');
    }
    return valueText(f, v);
  }

  /** 表計算ソフトで式として動かないように */
  function safeCell(v) {
    v = U.str(v);
    if (v.length > 30000) v = v.slice(0, 30000) + '…';
    return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  }

  function listRows(p, ctx) {
    var q = U.pick(p, ['q', 'docType', 'facilityId', 'classId', 'status', 'mine', 'from', 'to', 'deleted']);
    q.limit = LIM.list;
    var res = Records.list(q, ctx);
    var items = res.items;
    var head = ['日付', '書類の種類', 'タイトル', '園', 'クラス', '状態', '作成者', '提出日時', '確認した人', '更新日時', '概要', '記録ID'];
    var fields = [];
    if (p.docType && DOC_TYPES[p.docType]) {
      var dt = DOC_TYPES[p.docType];
      // 日付は一覧の列にあるので、日付だけの項目は入れない（時刻つきは入れる）
      fields = dt.fields.filter(function (f) { return !(f.key === dt.dateKey && f.type === 'date'); });
    }
    var bodies = fields.length ? Db.getMany('bodies', items.map(function (r) { return r.id; })) : {};
    var facNames = {};
    Db.all('facilities').forEach(function (f) { facNames[f.id] = f.name; });
    var rows = items.map(function (r) {
      var row = [r.date, (DOC_TYPES[r.docType] || {}).label || r.docType, r.title, facNames[r.facilityId] || r.facilityId, Records.className(r.classId),
        (STATUS_DEFS[r.status] || {}).label || r.status, r.createdByName, U.str(r.submittedAt).replace('T', ' '),
        (r.approvals || []).filter(function (a) { return a.type === 'approve'; }).map(function (a) { return a.roleLabel + ' ' + a.name; }).join('、'),
        U.str(r.updatedAt).replace('T', ' '), r.summary, r.id];
      if (fields.length) {
        var c = bodies[r.id] ? bodies[r.id].content || {} : {};
        fields.forEach(function (f) { row.push(cellText(f, c[f.key])); });
      }
      return row.map(safeCell);
    });
    return { head: head.concat(fields.map(function (f) { return f.label; })), rows: rows, total: res.total };
  }

  function csvText(table) {
    var esc = function (v) { v = U.str(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return '﻿' + [table.head].concat(table.rows).map(function (r) { return r.map(esc).join(','); }).join('\r\n') + '\r\n';
  }

  function list(p, ctx) {
    var format = p.format === 'csv' ? 'csv' : (p.format === 'xlsx' ? 'xlsx' : '');
    if (!format) throw new AppError('ファイルの形式が正しくありません。');
    var t = listRows(p, ctx);
    if (!t.rows.length) throw new AppError('書き出す記録がありませんでした。条件を変えてみてください。', 'EMPTY');
    var facPart = p.facilityId ? ((Db.get('facilities', p.facilityId) || {}).name || '') : (ctx.facilities.length > 1 ? '全園' : ((Db.get('facilities', ctx.facilities[0]) || {}).name || ''));
    var name = [U.today(), '記録の一覧', p.docType ? (DOC_TYPES[p.docType] || {}).label : '', facPart, t.rows.length + '件']
      .filter(String).map(function (s) { return cleanName(s, 40).replace(/ /g, '_'); }).join('_') + '.' + format;
    var blob;
    if (format === 'csv') {
      blob = Utilities.newBlob(csvText(t), MIME.csv, name);
    } else {
      var ss = SpreadsheetApp.create('一時_' + name);
      try {
        var sh = ss.getSheets()[0];
        var values = [t.head].concat(t.rows);
        var width = t.head.length;
        if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
        if (sh.getMaxRows() < values.length) sh.insertRowsAfter(sh.getMaxRows(), values.length - sh.getMaxRows());
        sh.getRange(1, 1, values.length, width).setNumberFormat('@').setValues(values);
        sh.getRange(1, 1, 1, width).setFontWeight('bold').setBackground('#F4ECDD');
        sh.setFrozenRows(1);
        SpreadsheetApp.flush();
        blob = exportAs(ss.getId(), MIME.xlsx).setName(name);
      } finally {
        trash(ss.getId());
      }
    }
    Logs.op(ctx, '一覧を書き出し', format, name + (t.total > t.rows.length ? '（全' + t.total + '件のうち' + t.rows.length + '件）' : ''), p.facilityId || '');
    var out = deliver(blob, ctx, deliveryOf(p));
    out.count = t.rows.length;
    out.total = t.total;
    return out;
  }

  /* ---------- 自動保管（確認済みになったとき）と、うまくいかなかったときの記録 ---------- */

  function issuesAll() {
    return U.parseJson(Props.get(ISSUES_KEY), []) || [];
  }

  function noteIssue(rec, err) {
    try {
      var list = issuesAll();
      list.unshift({ at: U.now(), id: rec.id, title: U.truncate(rec.title, 40), facilityId: rec.facilityId, message: U.truncate(U.str(err && err.message || err), 120) });
      Props.set(ISSUES_KEY, JSON.stringify(list.slice(0, 10)));
    } catch (e) { console.error('自動保管の失敗を記録できませんでした: ' + e); }
  }

  /** 確認済みになった記録を PDF で保管。失敗しても確認そのものは止めず、記録して管理者に見せる */
  function autoArchive(id, ctx) {
    var r = Db.get('records', id);
    if (!r) return null;
    try {
      var res = archive(Records.get({ id: id }, ctx), ctx, true);
      return { ok: true, url: res.url, name: res.name };
    } catch (e) {
      console.error('PDFの自動保管に失敗: ' + id + ' ' + (e && e.stack || e));
      noteIssue(r, e);
      Logs.op(ctx, 'PDFの自動保管に失敗', r.id, r.title + '：' + U.str(e && e.message || e), r.facilityId);
      return { ok: false, message: 'PDFの自動保管ができませんでした。管理者に知らせました。' };
    }
  }

  function issues(p, ctx) {
    Auth.assert(ctx.can.settings, '確認できるのは管理者です。');
    return issuesAll();
  }

  function clearIssues(p, ctx) {
    Auth.assert(ctx.can.settings, '確認できるのは管理者です。');
    Props.del(ISSUES_KEY);
    Logs.op(ctx, 'PDFの自動保管の失敗を確認', '設定', '');
    return [];
  }

  function issueCount(ctx) {
    return ctx && ctx.can && ctx.can.settings ? issuesAll().length : 0;
  }

  return {
    toDoc: toDoc, toPdf: toPdf, record: record, openSaved: openSaved, bulk: bulk, list: list, autoArchive: autoArchive,
    issues: issues, clearIssues: clearIssues, issueCount: issueCount,
    share: share, moveToFolder: moveToFolder, baseName: baseName, uniqueName: uniqueName, csvText: csvText,
    PRESETS: PRESETS, LIMITS: LIM
  };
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
