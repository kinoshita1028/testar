/**
 * ほいくAI — 印刷・保存（PDF・Word・Googleドキュメント・ZIP・Excel・CSV）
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
  // ファイルの共有は Shares.grant（Shares.gs）だけを通す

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

  /**
   * 保管先：書類／園／年度／書類の種類。その他の書類は、園の書式ごとに「その他の書類／<書式名>」（WS-E。spec 5.1。標準の書式はそのまま）
   */
  function folderPath(rec) {
    var fac = Db.get('facilities', rec.facilityId) || {};
    var path = ['書類', fac.name || rec.facilityId, U.fiscalYear(rec.date) + '年度', (DOC_TYPES[rec.docType] || {}).label || 'その他'];
    if (rec.docType === 'custom') {
      // 法人標準・標準の書式（「その他の書類（法人標準）」など）は分けない。園が作った書式だけ、書式の名前のフォルダに
      var name = cleanName(templateName(rec), 60);
      if (name && !/^その他の書類\s*([（(][^）)]*[）)])?$/.test(name)) path.push(name);
    }
    return path;
  }

  /** 記録の書式の名前（標準の書式は ''）。rec.template（Records.get の結果）がなければ書式を探す */
  function templateName(rec, ctx) {
    var t = rec.template || (DOC_TYPES[rec.docType] ? Templates.resolve(rec.docType, rec.facilityId, rec.templateId, ctx) : null);
    return t && !t.builtin ? U.str(t.name).trim() : '';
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

  /**
   * 表の行と列（見直し1）：見出しの決まった表は書式の行の順に見出しで合わせ、そのあとに今の書式にない行。
   * 今の書式にない列（書式から消した列の文）も「（今の書式にない列）担当」として出す → { rows, cols, n（書式の行の数） }
   */
  function tableParts(f, v, docType) {
    var rows = f.rows && f.rows.length ? RecordSave.alignRows(f, v) : (Array.isArray(v) ? v : []);
    var extra = RecordSave.orphanCols(f, rows, docType).map(function (c) { return { key: c.key, label: ORPHAN_COL + c.label }; });
    return { rows: rows, cols: (f.columns || []).concat(extra), n: RecordSave.fixedCount(f) };
  }
  var ORPHAN_COL = '（今の書式にない列）';
  var ORPHAN_ROW = '（今の書式にない行）';
  function rowLabelOf(f, r, i, n) {
    var l = U.str(r && r.row);
    return n && i >= n ? ORPHAN_ROW + l : l;
  }

  function appendField(w, f, v, docType) {
    if (isEmpty(v)) return;
    w.para(f.label).setHeading(DocumentApp.ParagraphHeading.HEADING3);
    if (f.type === 'table' && Array.isArray(v)) {
      var tp = tableParts(f, v, docType);
      var cols = tp.cols;
      var head = (f.rows ? [''] : []).concat(cols.map(function (c) { return U.str(c.label); }));
      var cells = [head].concat(tp.rows.map(function (r, i) {
        return (f.rows ? [rowLabelOf(f, r, i, tp.n)] : []).concat(cols.map(function (c) { return U.str(r[c.key]); }));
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

  /**
   * 1件の記録をドキュメントに書く（rec は Records.get か Records.version の結果）。
   * 確認印は Approval.stamps（rec.stamps）だけを使う（WS-A。spec 1.1-12）：
   *  園の中の書類：確認済み（final）なら「確認：…」と「版3・確認コード …」、まだなら上に【下書き】【確認前】と「まだ確認されていない書類です」
   *  保護者向け（連絡・園だより）：確認印・確認コードは書かない（確認前なら上に【確認前】）。編集用のコピー（opts.editCopy）は手紙の文だけ
   * 書式は rec.template（確認済みは確認したときの書式）。今の書式にない項目（rec.orphans）も落とさずに書く
   */
  function writeRecord(w, rec, opts) {
    opts = opts || {};
    var tpl = rec.template || { fields: [] };
    var fields = (tpl.fields || []).concat(rec.orphans || []);
    var fac = Records.facilityOf(rec.facilityId);   // 本部の書類は法人の名前（見直し1）
    var style = (DOC_TYPES[rec.docType] || {}).printStyle;
    var c = rec.content || {};
    var S = rec.stamps || {};
    var H = DocumentApp.ParagraphHeading, A = DocumentApp.HorizontalAlignment;
    if (S.watermark && !opts.editCopy) soft(w.para('【' + S.watermark + '】この書類はまだ確認されていません'), 10);
    // 版の知らせ（「版1（確認済み）・いまの版は訂正中」）は園の中の書類だけ（保護者向けの手紙・園だよりには書かない。見直し1）
    if (S.band && !opts.editCopy && !S.parents) soft(w.para(S.band), 10);
    if (style === 'letter') {
      w.para(valueText({ type: 'date' }, c.date)).setAlignment(A.RIGHT);
      w.para(U.str(c.audience));
      w.para(fac.name || '').setAlignment(A.RIGHT);
      if (fac.director) w.para('園長　' + fac.director).setAlignment(A.RIGHT);
      w.para(U.str(c.subject) || rec.title).setHeading(H.HEADING1).setAlignment(A.CENTER);
      w.lines(c.body);
      if (c.deadline) w.para('締切・期日：' + c.deadline);
      if (c.contact) w.para('お問い合わせ：' + c.contact);
      fields.forEach(function (f) {
        if (['date', 'audience', 'subject', 'body', 'deadline', 'contact', 'kind'].indexOf(f.key) >= 0) return;
        appendField(w, f, c[f.key], rec.docType);
      });
      if (!S.parents) stampLines(w, S, false, opts);
      return;
    }
    var title = w.para(rec.title).setHeading(style === 'newsletter' ? H.TITLE : H.HEADING1);
    if (style === 'newsletter') title.setAlignment(A.CENTER);
    var meta = [fac.name || '', rec.classId ? Records.className(rec.classId) : '', writerLine(rec),
      (STATUS_DEFS[rec.status] || {}).label || ''].filter(String).join('　');
    if (meta && !S.parents) soft(w.para(meta), 10);
    if (!S.parents && S.final && !opts.editCopy) {
      var names = (S.items || []).map(function (a) { return (a.label || a.name) + (a.edited ? '（修正して確認）' : '') + '（' + U.str(a.at).slice(0, 10) + '）'; });
      if (names.length) soft(w.para('確認：' + names.join('、')), 10);
    }
    fields.forEach(function (f) {
      if (style === 'newsletter' && f.key === 'title') return;
      appendField(w, f, c[f.key], rec.docType);
    });
    if (!S.parents) stampLines(w, S, true, opts);
  }

  /**
   * 下の「版3・確認コード 3F9A-21C7」／「まだ確認されていない書類です」と、確認した人のコメント。
   * 編集用のコピー（opts.editCopy）には、確認印・確認コードを書かない（書きかえられるドキュメントに、本物らしい確認コードを残さない）。
   * 本文には何も足さない（spec 1.4。編集用のコピーであることは、ファイルの名前「編集用_」と説明に書く：Exporter の editCopy）
   */
  function stampLines(w, S, noStampLine, opts) {
    if (opts && opts.editCopy) return;
    if (!noStampLine && S.final) {
      var names = (S.items || []).map(function (a) { return (a.label || a.name) + '（' + U.str(a.at).slice(0, 10) + '）'; });
      if (names.length) soft(w.para('確認：' + names.join('、')), 10);
    }
    (S.items || []).filter(function (a) { return a.comment; }).forEach(function (a) { soft(w.para((a.label || a.name) + 'より：' + a.comment), 10); });
    if (S.footer) soft(w.para(S.footer), 9);
  }

  /** ファイルの名前のうしろ：確認済み「_版3_確認済み」、まだ「_確認前」（spec 3.2・SEC-02） */
  function stampSuffix(rec) {
    var S = rec.stamps || {};
    return S.final ? '_版' + (Number(rec.version) || 1) + '_確認済み' : '_確認前';
  }

  /** 記録（1件または複数）を書いた Googleドキュメントを作る。複数のときは1件ごとに改ページ */
  function buildDoc(recs, name, opts) {
    var doc = DocumentApp.create(name);
    var body = doc.getBody();
    body.setPageWidth(A4.w).setPageHeight(A4.h);
    body.setMarginTop(42).setMarginBottom(42).setMarginLeft(48).setMarginRight(48);
    var w = writer(body);
    recs.forEach(function (rec) {
      w.pageBreak();
      writeRecord(w, rec, opts);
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
    Shares.grant(file.getId(), ctx.email, 'reader', { kind: 'temp', reason: 'ダウンロード用（一時）' });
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

  /**
   * 編集用のコピーの印（spec 1.4）：編集する人がほかの人に共有できないようにし、ファイルの説明に「もとにした記録の版」を書く。
   * 文書の本文には何も足さない（保護者へのおたよりなどを、このコピーから作るため）
   */
  function editCopy(file, rec) {
    // 確認済みかは確認印（Approval.stamps の final。WS-A）だけで決める
    var final = rec.stamps ? !!rec.stamps.final : rec.status === 'approved' && (!rec.approvedVersion || Number(rec.approvedVersion) === Number(rec.version));
    try { file.setShareableByEditors(false); } catch (e) { console.warn('編集用のコピーの再共有を止められませんでした: ' + e); }
    try {
      file.setDescription('ほいくAIの記録（版' + (Number(rec.version) || 1) + '・' + (final ? '確認済み' : '確認前') + '）をもとにした編集用のコピーです。正式な記録はアプリの中にあります。');
    } catch (e2) { /* 説明を書けなくてもコピーは使える */ }
    return file;
  }

  /** Googleドキュメントで開く（編集できるコピーを作って、開いた人に編集で共有。名前は「編集用_」から） */
  function toDoc(p, ctx) {
    var rec = Records.get({ id: p.id }, ctx);
    assertLive(rec);
    var folder = folderFor(rec);
    // 名前は「編集用_」から（spec 1.4）。本文は確認印・確認コードなしの手紙の文だけ（WS-A の editCopy）。再共有の止めと説明は editCopy()
    var doc = buildDoc([rec], uniqueName(folder, '編集用_' + baseName(rec)), { editCopy: true });
    var file = editCopy(DriveApp.getFileById(doc.getId()), rec);
    moveToFolder(file, folder);
    Shares.grant(doc.getId(), ctx.email, 'writer', { kind: 'doc', recordId: rec.id, facilityId: rec.facilityId, reason: 'ドキュメントに書き出し' });
    Records.mutate(rec.id, ctx, function (r, tx) { tx.saveRecord({ docUrl: doc.getUrl() }); });   // 記録に書くのは mutate だけ（WS-A）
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
    var name = uniqueName(folder, baseName(rec) + stampSuffix(rec) + '.pdf');
    var blob = withTempDoc([rec], name, function (id) { return pdfBlob(id, name); });
    var file = folder.createFile(blob);
    var meta = { kind: 'archive', recordId: rec.id, facilityId: rec.facilityId, reason: auto ? 'PDFを自動で保管' : 'PDFで保管' };
    Shares.grant(file.getId(), ctx.email, 'reader', meta);
    // 作った人にも共有するのは、作った人が今もこの記録を見られるときだけ（異動・利用の停止のあとに確認された書類を、
    // ドライブの「共有アイテム」に出さないように。統合のときの見直し）
    if (auto && rec.createdBy && U.str(rec.createdBy).toLowerCase() !== ctx.email && creatorCanView(rec)) Shares.grant(file.getId(), rec.createdBy, 'reader', meta);
    Records.mutate(rec.id, ctx, function (r, tx) { tx.saveRecord({ pdfUrl: file.getUrl() }); });   // 記録に書くのは mutate だけ（WS-A）
    Logs.op(ctx, auto ? 'PDFを自動で保管' : 'PDFで保管', rec.id, rec.title + '（' + file.getName() + '）', rec.facilityId);
    return { url: file.getUrl(), name: file.getName(), place: placeOf(rec) };
  }

  /** 作った人が、今この記録を見られるか（利用中で、Access の決まりで見られる） */
  function creatorCanView(rec) {
    try {
      var u = Db.get('users', U.str(rec.createdBy).toLowerCase()) || Db.get('users', rec.createdBy);
      if (!u || u.deleted || Auth.statusKey(u.status) !== 'active' || Auth.leftOver(u)) return false;
      return Access.canView(Auth.build(u), rec);
    } catch (e) { return false; }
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
    var r = Access.assertView(ctx, Db.get('records', p.id));
    // 削除した記録のファイルは開かない（削除したときに外した共有を、ここで付け直さないように。元に戻せば開ける）
    if (r.deleted) throw new AppError('削除した記録です。「削除したもの」から元に戻してから開いてください。', 'DELETED');
    var kind = p.kind === 'doc' ? 'doc' : 'pdf';
    var id = fileIdOf(kind === 'doc' ? r.docUrl : r.pdfUrl);
    if (!id) throw new AppError(kind === 'doc' ? 'この記録のドキュメントはまだ作られていません。' : 'この記録のPDFはまだ保管されていません。', 'NOT_FOUND');
    var file = null;
    try { file = DriveApp.getFileById(id); if (file.isTrashed()) file = null; } catch (e) { file = null; }
    if (!file) throw new AppError('ファイルが見つかりませんでした。ドライブで削除されたかもしれません。「印刷・保存」からもう一度作ってください。', 'NOT_FOUND');
    // 編集用のドキュメントは、そのコピーを作った人（台帳の doc の行）が今もこの記録を直せるなら、編集で共有し直す
    // （30日の共有が切れたあとも、保護者への手紙などの続きを書けるように）。ほかの人・PDF は閲覧で（統合のときの見直し）
    var maker = kind === 'doc' && Db.all('shares').some(function (x) { return x.fileId === id && U.str(x.email).toLowerCase() === ctx.email && x.kind === 'doc'; });
    if (maker && Access.canEdit(ctx, r)) Shares.grant(id, ctx.email, 'writer', { kind: 'doc', recordId: r.id, facilityId: r.facilityId, reason: '保存したドキュメントを開く（編集）' });
    else Shares.grant(id, ctx.email, 'reader', { kind: 'open', recordId: r.id, facilityId: r.facilityId, reason: kind === 'doc' ? '保存したドキュメントを開く' : '保管したPDFを開く' });
    Logs.op(ctx, kind === 'doc' ? '保存したドキュメントを開く' : '保管したPDFを開く', r.id, r.title + '（' + file.getName() + '）', r.facilityId);
    return { url: file.getUrl(), name: file.getName() };
  }

  /** 1件を PDF・Word・ドキュメント・ドライブ保管で */
  function record(p, ctx) {
    var format = p.format;
    // 確認した版を書き出す（{ version }：確認した版のシートの内容と確認印。WS-A）
    if (p.version && (format === 'pdf' || format === 'docx')) {
      var vr = Records.version({ id: p.id, version: p.version }, ctx).record;
      var vname = baseName(vr) + '_版' + vr.version + '_確認した版' + (format === 'pdf' ? '.pdf' : '.docx');
      var vblob = withTempDoc([vr], vname, function (id) { return format === 'pdf' ? pdfBlob(id, vname) : docxBlob(id, vname); });
      Logs.op(ctx, '確認した版を書き出し', vr.id, vr.title + '（版' + vr.version + '）', vr.facilityId);
      return deliver(vblob, ctx, deliveryOf(p));
    }
    if (format === 'gdoc') return toDoc(p, ctx);
    if (format === 'drive') return toPdf({ id: p.id }, ctx);
    if (format !== 'pdf' && format !== 'docx') throw new AppError('ファイルの形式が正しくありません。');
    var rec = Records.get({ id: p.id }, ctx);
    assertLive(rec);
    var name = baseName(rec) + stampSuffix(rec) + (format === 'pdf' ? '.pdf' : '.docx');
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
        return !r.deleted && r.docType === ps.docType && Access.canView(ctx, r) && r.date >= range.from && r.date <= range.to &&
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
        // 見られない記録は「見つからない」と同じに扱う（あるかどうかを探られないように）
        if (!r || !Access.canView(ctx, r)) throw new AppError('見つからない記録が含まれています。一覧を読み込み直してください。', 'NOT_FOUND');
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
        var name = uniqueIn(used, baseName(rec) + stampSuffix(rec) + '.pdf');   // 1件ずつの名前にも「_確認前」「_版3_確認済み」（WS-A）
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

  function cellText(f, v, docType) {
    if (Array.isArray(v)) {
      // 見出しの決まった表は書式の行の順に。今の書式にない行・列の文も落とさない（見直し1）
      var tp = f.type === 'table' ? tableParts(f, v, docType) : { rows: v, cols: f.columns || [], n: 0 };
      return tp.rows.map(function (r, i) {
        var l = rowLabelOf(f, r, i, tp.n);
        return (l ? l + '：' : '') + tp.cols.map(function (c) { var t = U.str(r && r[c.key]); return t && c.label.indexOf(ORPHAN_COL) === 0 ? c.label + ' ' + t : t; }).filter(String).join(' / ');
      }).filter(function (s) { return s && !/：$/.test(s); }).join('\n');
    }
    return valueText(f, v);
  }

  /**
   * 書いた人（WS-E。spec 5.1・H1）：共有の端末（クラスのiPadなど）では記入者。印刷の「記入：…」と同じ。
   * 書類の見出しは「記入：山田 花子」、一覧の「作成者」の列は「山田 花子（うさぎ組 iPad）」（どの端末で書いたかも残す）
   */
  function writerOf(rec) {
    return U.str(rec.writerName).trim() || U.str(rec.createdByName);
  }
  function writerLine(rec) {
    var w = writerOf(rec);
    var fx = fixersOf(rec);
    return w ? '記入：' + w + (fx ? '・直し：' + fx : '') : '';
  }
  /** 共有の端末で書いた記録を、あとで直した人（主任など）の名前「主任 美香」（RecordLife.fixersAfter の facets.fx） */
  function fixersOf(rec) {
    // 確認した版（records.version の record）は writerFix（確認したときの名前）。今の記録は記録の行の facets.fx
    var fx = !rec || !U.str(rec.writerName).trim() ? [] : Array.isArray(rec.writerFix) ? rec.writerFix : rec.facets && Array.isArray(rec.facets.fx) ? rec.facets.fx : [];
    return fx.filter(Boolean).slice(0, 3).join('・');
  }
  function writerCell(rec) {
    var w = U.str(rec.writerName).trim();
    var fx = fixersOf(rec);
    return w ? w + (rec.createdByName && rec.createdByName !== w ? '（' + rec.createdByName + '）' : '') + (fx ? '・直し：' + fx : '') : U.str(rec.createdByName);
  }

  /** 表計算ソフトで式として動かないように */
  function safeCell(v) {
    v = U.str(v);
    if (v.length > 30000) v = v.slice(0, 30000) + '…';
    return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  }

  /**
   * 一覧の表（Excel・CSV）。書類の種類を選んだときは、書類の項目も列にする（WS-E。spec 5.1）：
   * 列は、一覧に出る記録の書式（園ごと・その他の書類は書式ごと）の項目をあわせたもの（同じキーは1列。名前は先に出てきた書式のもの）と「書式」。
   * p.templateId で、その書式の記録だけにできる
   */
  function listRows(p, ctx) {
    var q = U.pick(p, ['q', 'docType', 'facilityId', 'classId', 'status', 'mine', 'from', 'to', 'deleted']);
    q.limit = LIM.list;
    var res = Records.list(q, ctx);
    var items = res.items;
    var only = U.str(p.templateId).trim();
    if (only) items = items.filter(function (r) { return U.str(r.templateId) === only || (only.indexOf('builtin-') === 0 && !r.templateId); });
    var head = ['日付', '書類の種類', 'タイトル', '園', 'クラス', '状態', '作成者', '提出日時', '確認した人', '更新日時', '概要', '記録ID'];
    var fields = [];
    var tplCache = {};
    var current = function (r) {
      var k = r.docType + '|' + r.facilityId + '|' + U.str(r.templateId);
      if (!tplCache[k]) tplCache[k] = Templates.resolve(r.docType, r.facilityId, r.templateId, ctx);
      return tplCache[k];
    };
    // 確認済み（final）の記録は、確認したときの書式で出す（WS-A。spec 1.1-12）。書式を確認のあとに変えていなければ今の書式と同じなので、
    // 確認した版の行を読むのは、書式が記録の最後の更新（確認）より新しいときだけ（一覧の速さ）
    var pinned = {};
    var tplOf = function (r) {
      var t = current(r);
      if (!(r.stamps && r.stamps.final) || t.builtin || !(U.str(t.updatedAt) > U.str(r.updatedAt))) return t;
      if (pinned[r.id] === undefined) {
        var row = null;
        try { row = Approval.snapshotFor(r.id, r.version); } catch (e) { row = null; }
        pinned[r.id] = row && row.template && row.template.fields ? Object.assign({}, t, { fields: row.template.fields }) : null;
      }
      return pinned[r.id] || t;
    };
    var byType = !!(p.docType && DOC_TYPES[p.docType]);
    var bodies = byType ? Db.getMany('bodies', items.map(function (r) { return r.id; })) : {};
    var contentOf = function (r) { return bodies[r.id] ? bodies[r.id].content || {} : {}; };
    if (byType) {
      var dt = DOC_TYPES[p.docType];
      var at = {};
      // 同じキーは1列（WS-E）。書式によって名前がちがうときは「子どもの姿／子どもの様子」のように両方の名前を出す
      var add = function (f) {
        if (at[f.key] === undefined) { at[f.key] = fields.length; fields.push(Object.assign({}, f)); return; }
        var g = fields[at[f.key]];
        if (U.str(g.label).split('／').indexOf(U.str(f.label)) < 0) g.label = g.label + '／' + f.label;
      };
      if (items.length) {
        items.forEach(function (r) { tplOf(r).fields.forEach(add); });
        // 今の書式にない項目（書式から消した項目の値）も落とさない（WS-A。「（今の書式にない項目）天気」）
        items.forEach(function (r) { Approval.orphanFields(tplOf(r), contentOf(r), r.docType).forEach(function (f) { if (at[f.key] === undefined) add(f); }); });
      } else dt.fields.forEach(add);
      // 日付は一覧の列にあるので、日付だけの項目は入れない（時刻つきは入れる）
      fields = fields.filter(function (f) { return !(f.key === dt.dateKey && f.type === 'date'); });
    }
    var facNames = {};
    Db.all('facilities').forEach(function (f) { facNames[f.id] = f.name; });
    var rows = items.map(function (r) {
      var row = [r.date, (DOC_TYPES[r.docType] || {}).label || r.docType, r.title, facNames[r.facilityId] || r.facilityId, Records.className(r.classId),
        (STATUS_DEFS[r.status] || {}).label || r.status, writerCell(r), U.str(r.submittedAt).replace('T', ' '),
        r.stamps && r.stamps.final ? U.str(r.stamps.by) : '',   // 確認した人：確認した版が今の版のときだけ。封印に入る確認の記録から（WS-A。Approval.listStamps）
        U.str(r.updatedAt).replace('T', ' '), r.summary, r.id];
      if (byType) {
        var t = tplOf(r);
        row.push(t.builtin ? '標準' : t.name);
        var c = contentOf(r);
        // 表は、その記録の書式の行・列で（書式によって行の見出しがちがう。今の書式にない行・列も、その記録の書式でわかる。見直し1）
        var own = {};
        (t.fields || []).forEach(function (x) { own[x.key] = x; });
        fields.forEach(function (f) { row.push(cellText(own[f.key] && own[f.key].type === f.type ? own[f.key] : f, c[f.key], r.docType)); });
      }
      return row.map(safeCell);
    });
    return { head: head.concat(byType ? ['書式'] : []).concat(fields.map(function (f) { return f.label; })), rows: rows, total: only ? items.length : res.total };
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

  /** 自動保管の失敗（記録のタイトルが入るので、記録を扱う範囲の園のものだけ。IT担当の管理者には出さない。WS-B） */
  function issuesFor(ctx) {
    var read = Access.readFacilities(ctx);
    return issuesAll().filter(function (x) { return read.indexOf(x.facilityId) >= 0; });
  }

  function issues(p, ctx) {
    Auth.assert(ctx.can.settings, '確認できるのは管理者です。');
    return issuesFor(ctx);
  }

  function clearIssues(p, ctx) {
    Auth.assert(ctx.can.settings, '確認できるのは管理者です。');
    Props.del(ISSUES_KEY);
    Logs.op(ctx, 'PDFの自動保管の失敗を確認', '設定', '');
    return [];
  }

  function issueCount(ctx) {
    return ctx && ctx.can && ctx.can.settings ? issuesFor(ctx).length : 0;
  }

  return {
    toDoc: toDoc, toPdf: toPdf, record: record, openSaved: openSaved, bulk: bulk, list: list, autoArchive: autoArchive,
    issues: issues, clearIssues: clearIssues, issueCount: issueCount,
    moveToFolder: moveToFolder, baseName: baseName, uniqueName: uniqueName, csvText: csvText,
    PRESETS: PRESETS, LIMITS: LIM, TEMP_FOLDER: TEMP_FOLDER, TEMP_DAYS: TEMP_DAYS
  };
})();

var GS_V_Export = '6.0.0';
