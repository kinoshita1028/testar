/**
 * ほいくAI 開発用：ドライブ・ドキュメント・Blob・Utilities の「きびしい」モック
 *
 * 本物の Apps Script にあるメソッドだけを使えるようにしています（一覧は dev/gas-api.json。
 * @types/google-apps-script から dev/tools/gas-whitelist.js で作ります）。
 * 本物にないメソッド（例：Paragraph.setForegroundColor）を呼ぶと、その場でエラーになります。
 * 中身も簡単に再現しているので、PDF・Word・ZIP の中身をテストで確かめられます。
 *
 * 共有（spec 6.1）
 *  - Drive.Permissions.create / list / get / remove / update。同じ人の共有のIDは、どのファイルでも同じ（本物と同じ）。
 *    list / get は fields で頼んだ項目だけを返す（頼まなければ kind・id・type・role だけ）。持ち主・フォルダから受けついだ共有も入る
 *  - expirationTime（期限つき共有）は未来・1年以内。期限が来ると自動で外れる。g.state.driveRefuseExpiry で「このドライブでは使えない」
 *  - File / Folder：addViewer・addEditor・removeViewer・removeEditor・getViewers・getEditors・getAccess・setSharing・getSharingAccess・
 *    setShareableByEditors・setDescription など（閲覧を足しても編集の人は下がらない。removeViewer は閲覧の人だけを外す）
 *  - Drive.Files.list（q：'ID' in parents・trashed・mimeType・name・'メール' in readers/writers・日時・かっこの中の or。fields・pageSize・pageToken）、
 *    Drive.Files.update（名前・説明・ゴミ箱・親）、Drive.Files.remove（完全に消す）と setTrashed（ゴミ箱。共有は残る）のちがい
 *  - 写真・PDF をドキュメントに変換すると OCR の文字（g.state.driveOcrText で変えられる。HEIC は変換できない）
 *  - Excel をスプレッドシートに変換：g.state.driveSheets（[{ name, rows }] か、(名前) → その形）があれば、そのシートを持つスプレッドシートになり、
 *    SpreadsheetApp.openById で開ける。CSV の書き出しは本物と同じく、はじめのシートだけ
 *  - g.state.driveLog：ドライブを呼んだ記録（ロックの中で呼んだかは inLock）。g.state.driveCallMs：1回にかかる時間（モックの時計）
 *  - g.state.driveRemoveFail：次の n 回の Drive.Permissions.remove をエラーにする（g.state.driveRemoveFailMsg がエラーの文）
 */
'use strict';
const crypto = require('crypto');
const API = require('./gas-api.json');

const DOC_MIME = 'application/vnd.google-apps.document';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const SLIDES_MIME = 'application/vnd.google-apps.presentation';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MIME_VALUES = {
  BMP: 'image/bmp', CSS: 'text/css', CSV: 'text/csv', FOLDER: FOLDER_MIME, GIF: 'image/gif', GOOGLE_APPS_SCRIPT: 'application/vnd.google-apps.script',
  GOOGLE_DOCS: DOC_MIME, GOOGLE_DRAWINGS: 'application/vnd.google-apps.drawing', GOOGLE_FORMS: 'application/vnd.google-apps.form',
  GOOGLE_SHEETS: SHEET_MIME, GOOGLE_SITES: 'application/vnd.google-apps.site', GOOGLE_SLIDES: SLIDES_MIME, HTML: 'text/html',
  JAVASCRIPT: 'application/javascript', JPEG: 'image/jpeg', MICROSOFT_EXCEL: XLSX_MIME, MICROSOFT_EXCEL_LEGACY: 'application/vnd.ms-excel',
  MICROSOFT_POWERPOINT: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', MICROSOFT_POWERPOINT_LEGACY: 'application/vnd.ms-powerpoint',
  MICROSOFT_WORD: DOCX_MIME, MICROSOFT_WORD_LEGACY: 'application/msword', OPENDOCUMENT_GRAPHICS: 'application/vnd.oasis.opendocument.graphics',
  OPENDOCUMENT_PRESENTATION: 'application/vnd.oasis.opendocument.presentation', OPENDOCUMENT_SPREADSHEET: 'application/vnd.oasis.opendocument.spreadsheet',
  OPENDOCUMENT_TEXT: 'application/vnd.oasis.opendocument.text', PDF: 'application/pdf', PLAIN_TEXT: 'text/plain', PNG: 'image/png', RTF: 'application/rtf',
  SHORTCUT: 'application/vnd.google-apps.shortcut', SVG: 'image/svg+xml', ZIP: 'application/zip'
};

const PASS = new Set(['then', 'toJSON', 'inspect', 'constructor', 'valueOf', 'toString']);

/** 本物にあるメソッドだけを通す Proxy */
function strict(kind, allowed, impl) {
  const allow = allowed instanceof Set ? allowed : new Set(allowed);
  return new Proxy(impl, {
    get(t, k) {
      if (typeof k === 'symbol' || PASS.has(k) || k.slice(0, 2) === '__') return t[k];
      if (!allow.has(k)) throw new TypeError(`${kind}.${k} は本物の Apps Script にありません（TypeError: ${k} is not a function）`);
      if (!(k in t)) throw new Error(`モック未対応: ${kind}.${k}（本物にはあります。dev/gas-mock-drive.js に足してください）`);
      return t[k];
    }
  });
}
function strictEnum(kind, values) {
  const o = {};
  values.forEach(v => { o[v] = { __enum: kind, name: v, toString: () => v }; });
  return strict(kind, values, o);
}
const methodsOf = (ns, name) => {
  const d = API[ns][name];
  return new Set(d.methods.concat(d.props));
};

function createDriveDocs(state, opts) {
  opts = opts || {};
  const files = state.files;
  let seq = 0;
  const newId = (p) => p + '_' + (++seq) + '_' + crypto.randomBytes(3).toString('hex');

  /* ---------- Blob ---------- */
  const BLOB_M = methodsOf('Base', 'Blob');
  const toBuf = (data) => {
    if (Buffer.isBuffer(data)) return Buffer.from(data);
    if (typeof data === 'string') return Buffer.from(data, 'utf8');
    if (Array.isArray(data)) return Buffer.from(data.map(b => b & 255));
    throw new Error('Blob に渡せない値です: ' + typeof data);
  };
  function newBlob(data, type, name) {
    const b = {
      __bytes: toBuf(data === undefined ? '' : data), __type: type || null, __name: name || null,
      getBytes() { return Array.from(b.__bytes).map(x => (x > 127 ? x - 256 : x)); },
      setBytes(d) { b.__bytes = toBuf(d); return p; },
      getDataAsString() { return b.__bytes.toString('utf8'); },
      setDataFromString(s) { b.__bytes = Buffer.from(String(s), 'utf8'); return p; },
      getContentType() { return b.__type; },
      setContentType(t) { b.__type = t; return p; },
      setContentTypeFromExtension() { return p; },
      getName() { return b.__name; },
      setName(n) { b.__name = n; return p; },
      copyBlob() { return newBlob(b.__bytes, b.__type, b.__name); },
      getBlob() { return p; },
      getAllBlobs() { return [p]; },
      isGoogleType() { return false; },
      getAs(t) {
        if (t === b.__type) return newBlob(b.__bytes, t, b.__name);
        if (t === 'application/pdf' && /^(image\/|text\/)/.test(b.__type || '')) return newBlob(Buffer.concat([Buffer.from('%PDF-1.4\n% mock\n'), b.__bytes]), t, swapExt(b.__name, '.pdf'));
        throw new Error(`Converting from ${b.__type} to ${t} is not supported.`);
      }
    };
    const p = strict('Blob', BLOB_M, b);
    return p;
  }
  function swapExt(name, ext) { return name ? String(name).replace(/\.[^.]*$/, '') + ext : name; }
  const isBlob = (x) => x && typeof x.getBytes === 'function' && typeof x.getContentType === 'function';

  /* ---------- ドキュメントの中身 ---------- */
  const H = API.DocumentEnums;
  const DocumentEnums = {};
  Object.keys(H).forEach(k => { DocumentEnums[k] = strictEnum(k, H[k]); });
  const isEnum = (v, kind) => v && v.__enum === kind;
  const COLOR = /^#[0-9a-fA-F]{6}$/;

  function docText(doc) {
    return doc.body.children.map(el => {
      if (el.type === 'TABLE') return el.rows.map(r => r.map(c => c.text).join(' | ')).join('\n');
      if (el.type === 'PAGE_BREAK') return '\f';
      if (el.type === 'HORIZONTAL_RULE') return '----';
      return el.text;
    }).join('\n');
  }
  function assertOpen(doc) { if (doc.closed) throw new Error('Document is closed, its contents cannot be updated.'); }

  function textApi(doc, el, getText, setText) {
    const check = (args, n) => {
      if (args.length === n + 2) {
        const len = getText().length;
        if (!len || args[0] < 0 || args[1] >= len || args[0] > args[1]) throw new Error('Invalid offsets: ' + args[0] + '-' + args[1] + '（文字数 ' + len + '）');
      }
    };
    const t = {
      getText, setText(s) { assertOpen(doc); setText(String(s)); return p; },
      appendText(s) { assertOpen(doc); setText(getText() + String(s)); return p; },
      insertText(i, s) { assertOpen(doc); const x = getText(); setText(x.slice(0, i) + s + x.slice(i)); return p; },
      deleteText(a, b) { assertOpen(doc); const x = getText(); setText(x.slice(0, a) + x.slice(b + 1)); return p; },
      editAsText() { return p; },
      setForegroundColor(...a) { assertOpen(doc); check(a, 1); const c = a[a.length - 1]; if (c !== null && !COLOR.test(c)) throw new Error('Invalid color: ' + c); el.attrs.color = c; return p; },
      setBackgroundColor(...a) { assertOpen(doc); check(a, 1); el.attrs.bg = a[a.length - 1]; return p; },
      setBold(...a) { assertOpen(doc); check(a, 1); el.attrs.bold = !!a[a.length - 1]; return p; },
      setItalic(...a) { assertOpen(doc); check(a, 1); el.attrs.italic = !!a[a.length - 1]; return p; },
      setUnderline(...a) { assertOpen(doc); check(a, 1); el.attrs.underline = !!a[a.length - 1]; return p; },
      setFontSize(...a) { assertOpen(doc); check(a, 1); const n = a[a.length - 1]; if (typeof n !== 'number' || n <= 0) throw new Error('Invalid font size: ' + n); el.attrs.size = n; return p; },
      setFontFamily(...a) { assertOpen(doc); check(a, 1); el.attrs.font = a[a.length - 1]; return p; },
      setLinkUrl(...a) { assertOpen(doc); el.attrs.link = a[a.length - 1]; return p; },
      isBold() { return !!el.attrs.bold; }, getForegroundColor() { return el.attrs.color || null; }, getFontSize() { return el.attrs.size || null; },
      getType() { return DocumentEnums.ElementType.TEXT; }
    };
    const p = strict('Text', methodsOf('Document', 'Text'), t);
    return p;
  }

  function paragraphApi(doc, el, kind) {
    const parent = () => el.parent;
    const o = {
      getText() { return el.text; },
      setText(s) { assertOpen(doc); el.text = String(s); return p; },
      appendText(s) { assertOpen(doc); el.text += String(s); return textApi(doc, el, () => el.text, v => { el.text = v; }); },
      editAsText() { return textApi(doc, el, () => el.text, v => { el.text = v; }); },
      setHeading(h) { assertOpen(doc); if (!isEnum(h, 'ParagraphHeading')) throw new Error('Invalid argument: heading'); el.heading = h.name; return p; },
      getHeading() { return DocumentEnums.ParagraphHeading[el.heading || 'NORMAL']; },
      setAlignment(a) { assertOpen(doc); if (!isEnum(a, 'HorizontalAlignment')) throw new Error('Invalid argument: alignment'); el.align = a.name; return p; },
      getAlignment() { return el.align ? DocumentEnums.HorizontalAlignment[el.align] : null; },
      setSpacingAfter(n) { assertOpen(doc); el.attrs.after = n; return p; },
      setSpacingBefore(n) { assertOpen(doc); el.attrs.before = n; return p; },
      setLineSpacing(n) { assertOpen(doc); el.attrs.line = n; return p; },
      setIndentStart(n) { assertOpen(doc); el.attrs.indent = n; return p; },
      setAttributes(a) { assertOpen(doc); Object.assign(el.attrs, a); return p; },
      getAttributes() { return Object.assign({}, el.attrs); },
      getType() { return DocumentEnums.ElementType[kind === 'ListItem' ? 'LIST_ITEM' : 'PARAGRAPH']; },
      getParent() { return parent(); },
      removeFromParent() {
        assertOpen(doc);
        const list = doc.body.children;
        if (list.filter(x => x.type === 'PARAGRAPH' || x.type === 'LIST_ITEM').length <= 1 && list.indexOf(el) >= 0 && list.length === 1) throw new Error("Can't remove the last paragraph in a document section.");
        const i = list.indexOf(el); if (i >= 0) list.splice(i, 1);
        return p;
      },
      setGlyphType() { return p; }, setNestingLevel(n) { el.attrs.level = n; return p; }
    };
    const p = strict(kind, methodsOf('Document', kind), o);
    return p;
  }

  function tableApi(doc, el) {
    const cellApi = (r, c) => {
      const cell = el.rows[r][c];
      const o = {
        getText() { return cell.text; },
        setText(s) { assertOpen(doc); cell.text = String(s); return p; },
        editAsText() { return textApi(doc, cell, () => cell.text, v => { cell.text = v; }); },
        setBackgroundColor(col) { assertOpen(doc); if (!COLOR.test(col)) throw new Error('Invalid color: ' + col); cell.attrs.bg = col; return p; },
        getBackgroundColor() { return cell.attrs.bg || null; },
        setWidth(w) { cell.attrs.width = w; return p; },
        setPaddingTop() { return p; }, setPaddingBottom() { return p; }, setPaddingLeft() { return p; }, setPaddingRight() { return p; },
        setVerticalAlignment(a) { if (!isEnum(a, 'VerticalAlignment')) throw new Error('Invalid argument: alignment'); return p; },
        getType() { return DocumentEnums.ElementType.TABLE_CELL; }
      };
      const p = strict('TableCell', methodsOf('Document', 'TableCell'), o);
      return p;
    };
    const rowApi = (r) => {
      if (r < 0 || r >= el.rows.length) throw new Error('Child index (' + r + ') must be less than the number of child elements (' + el.rows.length + ').');
      const row = el.rows[r];
      const rowAttrs = { attrs: {} };
      const o = {
        getCell(c) { if (c < 0 || c >= row.length) throw new Error('Child index (' + c + ') must be less than the number of child elements (' + row.length + ').'); return cellApi(r, c); },
        getNumCells() { return row.length; },
        getText() { return row.map(c => c.text).join('\n'); },
        editAsText() {
          return textApi(doc, { set attrs(v) { /* なし */ }, get attrs() { return proxyAttrs(row); } }, () => row.map(c => c.text).join('\n'), () => { throw new Error('mock: 行の文字は置き換えられません'); });
        },
        setMinimumHeight(h) { rowAttrs.attrs.minH = h; return p; },
        getType() { return DocumentEnums.ElementType.TABLE_ROW; }
      };
      const p = strict('TableRow', methodsOf('Document', 'TableRow'), o);
      return p;
    };
    const o = {
      getRow: rowApi,
      getNumRows() { return el.rows.length; },
      getCell(r, c) { return rowApi(r).getCell(c); },
      getText() { return el.rows.map(r => r.map(c => c.text).join('\t')).join('\n'); },
      setBorderColor(c) { assertOpen(doc); if (!COLOR.test(c)) throw new Error('Invalid color: ' + c); el.attrs.border = c; return p; },
      setBorderWidth(w) { assertOpen(doc); el.attrs.borderW = w; return p; },
      setColumnWidth(i, w) { assertOpen(doc); el.attrs['col' + i] = w; return p; },
      editAsText() { return textApi(doc, el, () => o.getText(), () => { throw new Error('mock: 表の文字は置き換えられません'); }); },
      getType() { return DocumentEnums.ElementType.TABLE; }
    };
    const p = strict('Table', methodsOf('Document', 'Table'), o);
    return p;
  }
  /** 行全体への書式（太字など）を、行の各セルに配る */
  function proxyAttrs(row) {
    return new Proxy({}, { set(t, k, v) { row.forEach(c => { c.attrs[k] = v; }); return true; }, get(t, k) { return row[0] && row[0].attrs[k]; } });
  }

  function bodyApi(doc) {
    const body = doc.body;
    const mkPara = (text, type) => ({ type: type || 'PARAGRAPH', text: String(text), attrs: {}, heading: 'NORMAL', align: null });
    const wrap = (el) => {
      if (el.type === 'TABLE') return tableApi(doc, el);
      if (el.type === 'LIST_ITEM') return paragraphApi(doc, el, 'ListItem');
      if (el.type === 'PAGE_BREAK') return strict('PageBreak', methodsOf('Document', 'PageBreak'), { getType: () => DocumentEnums.ElementType.PAGE_BREAK });
      if (el.type === 'HORIZONTAL_RULE') return strict('HorizontalRule', methodsOf('Document', 'HorizontalRule'), { getType: () => DocumentEnums.ElementType.HORIZONTAL_RULE });
      return paragraphApi(doc, el, 'Paragraph');
    };
    const add = (el) => { assertOpen(doc); body.children.push(el); return wrap(el); };
    const o = {
      appendParagraph(x) {
        if (typeof x !== 'string') throw new Error('mock: appendParagraph は文字で呼んでください');
        return add(mkPara(x));
      },
      appendListItem(x) { if (typeof x !== 'string') throw new Error('mock: appendListItem は文字で呼んでください'); return add(mkPara(x, 'LIST_ITEM')); },
      appendTable(cells) {
        if (cells === undefined) return add({ type: 'TABLE', rows: [], attrs: {} });
        if (!Array.isArray(cells) || !cells.length || !cells.every(Array.isArray)) throw new Error('Invalid argument: cells');
        const w = cells[0].length;
        cells.forEach(r => {
          if (r.length !== w) throw new Error('mock: 表の各行のセルの数がそろっていません（本物では表がくずれます）');
          r.forEach(c => { if (typeof c !== 'string') throw new Error('Invalid argument: cells（文字以外が入っています: ' + typeof c + '）'); });
        });
        return add({ type: 'TABLE', rows: cells.map(r => r.map(c => ({ text: c, attrs: {} }))), attrs: {} });
      },
      appendPageBreak() { return add({ type: 'PAGE_BREAK' }); },
      appendHorizontalRule() { return add({ type: 'HORIZONTAL_RULE' }); },
      getParagraphs() { return body.children.filter(e => e.type === 'PARAGRAPH' || e.type === 'LIST_ITEM').map(wrap); },
      getTables() { return body.children.filter(e => e.type === 'TABLE').map(wrap); },
      getNumChildren() { return body.children.length; },
      getChild(i) { if (i < 0 || i >= body.children.length) throw new Error('Child index (' + i + ') must be less than the number of child elements (' + body.children.length + ').'); return wrap(body.children[i]); },
      getText() { return docText(doc); },
      editAsText() { return textApi(doc, { attrs: body.attrs }, () => docText(doc), () => { throw new Error('mock: 本文全体の置き換えは未対応'); }); },
      clear() { assertOpen(doc); body.children = [mkPara('')]; return p; },
      setMarginTop(n) { assertOpen(doc); body.attrs.mt = n; return p; },
      setMarginBottom(n) { assertOpen(doc); body.attrs.mb = n; return p; },
      setMarginLeft(n) { assertOpen(doc); body.attrs.ml = n; return p; },
      setMarginRight(n) { assertOpen(doc); body.attrs.mr = n; return p; },
      setPageWidth(n) { assertOpen(doc); body.attrs.pw = n; return p; },
      setPageHeight(n) { assertOpen(doc); body.attrs.ph = n; return p; },
      getPageWidth() { return body.attrs.pw || 612; }, getPageHeight() { return body.attrs.ph || 792; },
      setAttributes(a) { Object.assign(body.attrs, a); return p; },
      getType() { return DocumentEnums.ElementType.BODY_SECTION; }
    };
    const p = strict('Body', methodsOf('Document', 'Body'), o);
    return p;
  }

  function documentApi(f) {
    const doc = f.doc;
    const o = {
      getId() { return f.id; },
      getName() { return f.name; },
      setName(n) { f.name = n; return p; },
      getUrl() { return 'https://docs.google.com/open?id=' + f.id; },
      getBody() { return bodyApi(doc); },
      saveAndClose() { doc.closed = true; },
      getAs(t) { return fileApi(f).getAs(t); },
      getBlob() { return fileApi(f).getBlob(); },
      addEditor(e) { log('addEditor', f.id); shareAdd(f, emailOf(e), 'writer'); return p; },
      addViewer(e) { log('addViewer', f.id); shareAdd(f, emailOf(e), 'reader'); return p; }
    };
    const p = strict('Document', methodsOf('Document', 'Document'), o);
    return p;
  }

  /* ---------- ドライブ ---------- */
  const ROOT = 'root_folder';
  const now = () => (opts.now ? opts.now() : Date.now());
  state.driveLog = state.driveLog || [];
  /** ドライブを呼んだ記録（ロックの中で呼んだかも）。state.driveCallMs で1回にかかる時間（モックの時計）を決められる */
  function log(op, id, extra) {
    state.driveLog.push(Object.assign({ op, id: id || '', inLock: !!(opts.inLock && opts.inLock()), at: now() }, extra || {}));
    if (state.driveCallMs) state.clock = (state.clock || 0) + state.driveCallMs;
  }
  /** Apps Script の高度なサービスが投げるエラーの形（GoogleJsonResponseException） */
  function apiError(method, code, message) {
    const e = new Error('API call to drive.' + method + ' failed with error: ' + message);
    e.name = 'GoogleJsonResponseException';
    e.details = { code, message };
    return e;
  }
  function mkRecord(name, mime, parentId, extra) {
    const id = newId(mime === FOLDER_MIME ? 'folder' : 'file');
    const at = new Date(now());
    const f = Object.assign({
      id, name: String(name), mime, parents: [parentId || ROOT], trashed: false, created: at, updated: at, shares: [], blob: null,
      owner: state.effectiveUser || state.owner || '', description: '', sharing: { access: 'PRIVATE', permission: 'NONE' }, shareableByEditors: true
    }, extra || {});
    files[f.id] = f;
    return f;
  }
  files[ROOT] = { id: ROOT, name: 'マイドライブ', mime: FOLDER_MIME, parents: [], trashed: false, created: new Date(now()), shares: [], owner: state.owner || '', sharing: { access: 'PRIVATE', permission: 'NONE' } };

  function exportBytes(f, mime) {
    if (f.mime === DOC_MIME) {
      const text = f.doc ? docText(f.doc) : (f.ocrText || '');
      if (mime === 'application/pdf') return Buffer.from('%PDF-1.4\n% mock\n' + text, 'utf8');
      if (mime === DOCX_MIME) return Buffer.from('PK\u0003\u0004word/document.xml\n' + text, 'utf8');
      if (mime === 'text/plain' || mime === 'text/markdown') return Buffer.from(text, 'utf8');
    }
    if (f.mime === SHEET_MIME && f.ss) {
      const csv = f.ss.sheets[0].data.map(r => (r || []).map(v => String(v === undefined || v === null ? '' : v)).join(',')).join('\n');
      if (mime === XLSX_MIME) return Buffer.from('PK\u0003\u0004xl/worksheets/sheet1.xml\n' + csv, 'utf8');
      if (mime === 'text/csv') return Buffer.from(csv, 'utf8');
      if (mime === 'application/pdf') return Buffer.from('%PDF-1.4\n% mock\n' + csv, 'utf8');
    }
    if (f.mime === SHEET_MIME && mime === 'text/csv') return Buffer.from(f.ocrText || '', 'utf8');
    if (f.mime === SLIDES_MIME && mime === 'text/plain') return Buffer.from(f.ocrText || '', 'utf8');
    return null;
  }

  function iterator(kind, list) {
    let i = 0;
    return strict(kind, methodsOf('Drive', kind), {
      hasNext() { return i < list.length; },
      next() { if (i >= list.length) throw new Error('Cannot retrieve the next object: iterator has reached the end.'); return list[i++]; },
      getContinuationToken() { return 'tok_' + i; }
    });
  }
  const childrenOf = (id) => Object.values(files).filter(x => x.parents.indexOf(id) >= 0);

  /* ---------- 共有（直接の共有・フォルダから受けつぐ共有・リンクの共有） ---------- */
  const RANK = { owner: 6, organizer: 5, fileOrganizer: 4, writer: 3, commenter: 2, reader: 1 };
  const lower = (e) => String(e || '').trim().toLowerCase();
  /** 同じ人の共有のIDは、どのファイルでも同じ（本物の Drive と同じ） */
  const permId = (email) => 'perm_' + crypto.createHash('sha1').update(lower(email)).digest('hex').slice(0, 12);
  const emailOf = (u) => (u && typeof u.getEmail === 'function' ? u.getEmail() : String(u || ''));
  /** 期限の切れた共有は、本物と同じく自動で外れる */
  function purgeExpired(f) {
    if (!f || !f.shares) return;
    const t = now();
    f.shares = f.shares.filter(s => !s.expirationTime || Date.parse(s.expirationTime) > t);
  }
  /** 上のフォルダ（root まで。複数の親もたどる） */
  function ancestors(f) {
    const out = [], seen = {};
    const q = (f.parents || []).slice();
    while (q.length) {
      const id = q.shift();
      if (seen[id] || id === ROOT) continue;
      seen[id] = true;
      const p = files[id];
      if (!p) continue;
      out.push(p);
      (p.parents || []).forEach(x => q.push(x));
    }
    return out;
  }
  /** その人ごとの実際の権限 [{ email, role, direct, inherited: [{ from, role }] }]（持ち主はのぞく） */
  function effective(f) {
    purgeExpired(f);
    const map = {};
    const add = (s, from) => {
      if (!s.email) return;
      const k = lower(s.email);
      const e = map[k] = map[k] || { email: s.email, role: '', direct: null, inherited: [] };
      if (from) e.inherited.push({ from, role: s.role }); else e.direct = s;
      if (!e.role || RANK[s.role] > RANK[e.role]) e.role = s.role;
    };
    (f.shares || []).forEach(s => add(s, null));
    ancestors(f).forEach(a => { purgeExpired(a); (a.shares || []).forEach(s => add(s, a.id)); });
    return Object.keys(map).map(k => map[k]).filter(e => lower(e.email) !== lower(f.owner));
  }
  function shareAdd(f, email, role) {
    email = String(email || '').trim();
    if (!email || lower(email) === lower(f.owner)) return;
    const had = f.shares.find(s => lower(s.email) === lower(email));
    if (had) { if (RANK[role] > RANK[had.role]) had.role = role; return; }
    f.shares.push({ id: permId(email), type: 'user', email, role, notified: true });
  }
  const ACCESS = API.DriveEnums.Access, PERMISSION = API.DriveEnums.Permission;
  const roleToPermission = (r) => ({ owner: 'OWNER', writer: 'EDIT', fileOrganizer: 'FILE_ORGANIZER', organizer: 'ORGANIZER', commenter: 'COMMENT', reader: 'VIEW' }[r] || 'NONE');
  const permissionToRole = (p) => ({ EDIT: 'writer', COMMENT: 'commenter', VIEW: 'reader', OWNER: 'owner', ORGANIZER: 'organizer', FILE_ORGANIZER: 'fileOrganizer' }[p] || '');
  const driveUser = (email) => ({ getEmail: () => email, getName: () => String(email).split('@')[0], getDomain: () => String(email).split('@')[1] || '', getPhotoUrl: () => '' });
  /** File と Folder に共通の、共有・説明のメソッド（self() は Proxy を返す） */
  function sharingMethods(f, self) {
    const viewers = () => effective(f).filter(e => e.role === 'reader' || e.role === 'commenter');
    const editors = () => effective(f).filter(e => RANK[e.role] >= RANK.writer);
    return {
      addEditor(u) { log('addEditor', f.id); shareAdd(f, emailOf(u), 'writer'); return self(); },
      addEditors(list) { log('addEditors', f.id); list.forEach(u => shareAdd(f, emailOf(u), 'writer')); return self(); },
      addViewer(u) { log('addViewer', f.id); shareAdd(f, emailOf(u), 'reader'); return self(); },
      addViewers(list) { log('addViewers', f.id); list.forEach(u => shareAdd(f, emailOf(u), 'reader')); return self(); },
      addCommenter(u) { log('addCommenter', f.id); shareAdd(f, emailOf(u), 'commenter'); return self(); },
      addCommenters(list) { log('addCommenters', f.id); list.forEach(u => shareAdd(f, emailOf(u), 'commenter')); return self(); },
      /** 閲覧・コメントの人だけを外す（編集の人・フォルダから受けついだ人はそのまま。本物と同じ） */
      removeViewer(u) { log('removeViewer', f.id); const e = lower(emailOf(u)); f.shares = f.shares.filter(s => !(lower(s.email) === e && (s.role === 'reader' || s.role === 'commenter'))); return self(); },
      removeCommenter(u) { log('removeCommenter', f.id); const e = lower(emailOf(u)); f.shares = f.shares.filter(s => !(lower(s.email) === e && s.role === 'commenter')); return self(); },
      /** 編集の人だけを外す */
      removeEditor(u) { log('removeEditor', f.id); const e = lower(emailOf(u)); f.shares = f.shares.filter(s => !(lower(s.email) === e && RANK[s.role] >= RANK.writer)); return self(); },
      revokePermissions(u) { log('revokePermissions', f.id); const e = lower(emailOf(u)); f.shares = f.shares.filter(s => lower(s.email) !== e); return self(); },
      getViewers() { log('getViewers', f.id); return viewers().map(e => driveUser(e.email)); },
      getEditors() { log('getEditors', f.id); return editors().map(e => driveUser(e.email)); },
      getOwner() { return f.owner ? driveUser(f.owner) : null; },
      getAccess(u) {
        const e = lower(emailOf(u));
        if (e && e === lower(f.owner)) return DriveApp.Permission.OWNER;
        const hit = effective(f).find(x => lower(x.email) === e);
        let r = hit ? hit.role : '';
        if (f.sharing && f.sharing.access !== 'PRIVATE') { const lr = permissionToRole(f.sharing.permission); if (lr && (!r || RANK[lr] > RANK[r])) r = lr; }
        return DriveApp.Permission[roleToPermission(r)];
      },
      getSharingAccess() { return DriveApp.Access[f.sharing.access]; },
      getSharingPermission() { return DriveApp.Permission[f.sharing.permission]; },
      setSharing(access, permission) {
        log('setSharing', f.id);
        if (!access || access.__enum !== 'Access') throw new Error('Invalid argument: accessType（DriveApp.Access.〜 を渡してください）');
        if (!permission || permission.__enum !== 'Permission') throw new Error('Invalid argument: permissionType（DriveApp.Permission.〜 を渡してください）');
        f.sharing = { access: access.name, permission: access.name === 'PRIVATE' ? 'NONE' : permission.name };
        return self();
      },
      setShareableByEditors(b) { log('setShareableByEditors', f.id); f.shareableByEditors = !!b; return self(); },
      isShareableByEditors() { return f.shareableByEditors !== false; },
      setDescription(d) { log('setDescription', f.id); f.description = d === null || d === undefined ? '' : String(d); f.updated = new Date(now()); return self(); },
      getDescription() { return f.description || null; },
      isTrashed() { return f.trashed; },
      setTrashed(b) { log(b ? 'trash' : 'untrash', f.id); f.trashed = !!b; f.updated = new Date(now()); return self(); },
      getDateCreated() { return new Date(f.created.getTime()); },
      getLastUpdated() { return new Date((f.updated || f.created).getTime()); }
    };
  }

  function fileApi(f) {
    const url = () => (f.mime === DOC_MIME ? 'https://docs.google.com/document/d/' + f.id + '/edit' :
      f.mime === SHEET_MIME ? 'https://docs.google.com/spreadsheets/d/' + f.id + '/edit' : 'https://drive.google.com/file/d/' + f.id + '/view');
    const o = Object.assign(sharingMethods(f, () => p), {
      getId() { return f.id; },
      getName() { return f.name; },
      setName(n) { f.name = String(n); f.updated = new Date(now()); return p; },
      getUrl: url,
      getMimeType() { return f.mime; },
      getSize() { return f.blob ? f.blob.__bytes.length : 0; },
      getParents() { return iterator('FolderIterator', f.parents.map(id => folderApi(files[id]))); },
      moveTo(folder) { log('moveTo', f.id); f.parents = [folder.getId()]; return p; },
      makeCopy(name, folder) {
        log('makeCopy', f.id);
        const c = mkRecord(name || f.name, f.mime, folder ? folder.getId() : f.parents[0], { blob: f.blob, doc: f.doc });
        return fileApi(c);
      },
      getBlob() {
        if (f.mime === DOC_MIME || f.mime === SHEET_MIME) return o.getAs('application/pdf');
        if (!f.blob) return newBlob('', 'application/octet-stream', f.name);
        return newBlob(f.blob.__bytes, f.blob.__type, f.name);
      },
      getAs(t) {
        if (f.mime === DOC_MIME || f.mime === SHEET_MIME || f.mime === SLIDES_MIME) {
          // 本物の getAs で変換できるのは PDF（ドキュメントは Markdown も）だけ。Word・Excel はドライブの書き出しを使う
          if (t !== 'application/pdf' && !(t === 'text/markdown' && f.mime === DOC_MIME)) throw new Error(`Converting from ${f.mime} to ${t} is not supported.`);
          return newBlob(exportBytes(f, t), t, f.name + (t === 'application/pdf' ? '.pdf' : '.md'));
        }
        return o.getBlob().getAs(t);
      },
      getDownloadUrl() { return 'https://drive.google.com/uc?id=' + f.id + '&export=download'; }
    });
    const p = strict('File', methodsOf('Drive', 'File'), o);
    return p;
  }

  function folderApi(f) {
    if (!f || f.mime !== FOLDER_MIME) throw new Error('No item with the given ID could be found, or you do not have permission to access it.');
    const o = Object.assign(sharingMethods(f, () => p), {
      getId() { return f.id; },
      getName() { return f.name; },
      getUrl() { return 'https://drive.google.com/drive/folders/' + f.id; },
      setName(n) { f.name = String(n); return p; },
      createFolder(n) { log('createFolder', f.id); return folderApi(mkRecord(n, FOLDER_MIME, f.id)); },
      getFoldersByName(n) { return iterator('FolderIterator', childrenOf(f.id).filter(x => x.mime === FOLDER_MIME && x.name === n).map(folderApi)); },
      getFolders() { return iterator('FolderIterator', childrenOf(f.id).filter(x => x.mime === FOLDER_MIME).map(folderApi)); },
      getFilesByName(n) { return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME && x.name === n).map(fileApi)); },
      getFiles() { return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME).map(fileApi)); },
      /** 検索（Drive API v2 の書き方。ここでは modifiedDate < "…" と trashed = false だけ読む） */
      searchFiles(q) {
        log('searchFiles', f.id);
        const m = /modifiedDate\s*<\s*["']([^"']+)["']/.exec(q);
        const before = m ? Date.parse(/Z|[+-]\d\d:\d\d$/.test(m[1]) ? m[1] : m[1] + 'Z') : Infinity;
        if (m && isNaN(before)) throw new Error('Invalid argument: q');
        const notTrashed = /trashed\s*=\s*false/.test(q);
        return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME && x.created.getTime() < before && (!notTrashed || !x.trashed)).map(fileApi));
      },
      createFile(a, content, mime) {
        log('createFile', f.id);
        if (isBlob(a)) {
          if (!a.getName()) throw new Error('Blob に名前がありません（本物では "Untitled" になります）');
          return fileApi(mkRecord(a.getName(), a.getContentType() || 'application/octet-stream', f.id, { blob: newBlob(a.getBytes(), a.getContentType(), a.getName()) }));
        }
        return fileApi(mkRecord(a, mime || 'text/plain', f.id, { blob: newBlob(String(content || ''), mime || 'text/plain', a) }));
      },
      addFile(file) { log('addFile', f.id); const r = files[file.getId()]; if (r.parents.indexOf(f.id) < 0) r.parents.push(f.id); return p; },
      removeFile(file) { log('removeFile', f.id); const r = files[file.getId()]; r.parents = r.parents.filter(x => x !== f.id); return p; },
      moveTo(folder) { log('moveTo', f.id); f.parents = [folder.getId()]; return p; },
      getParents() { return iterator('FolderIterator', f.parents.map(id => folderApi(files[id]))); }
    });
    const p = strict('Folder', methodsOf('Drive', 'Folder'), o);
    return p;
  }

  const missing = () => new Error('No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.');
  const DriveApp = strict('DriveApp', methodsOf('Drive', 'DriveApp'), {
    getRootFolder: () => folderApi(files[ROOT]),
    createFolder: (n) => { log('createFolder', ROOT); return folderApi(mkRecord(n, FOLDER_MIME, ROOT)); },
    createFile: (a, c, m) => folderApi(files[ROOT]).createFile(a, c, m),
    getFileById: (id) => { log('getFileById', id); const f = files[id]; if (!f || f.mime === FOLDER_MIME) throw missing(); return fileApi(f); },
    getFolderById: (id) => { log('getFolderById', id); const f = files[id]; if (!f || f.mime !== FOLDER_MIME) throw missing(); return folderApi(f); },
    getFilesByName: (n) => iterator('FileIterator', Object.values(files).filter(x => x.mime !== FOLDER_MIME && x.name === n).map(fileApi)),
    getFoldersByName: (n) => iterator('FolderIterator', Object.values(files).filter(x => x.mime === FOLDER_MIME && x.name === n && x.id !== ROOT).map(folderApi)),
    Access: strictEnum('Access', ACCESS),
    Permission: strictEnum('Permission', PERMISSION)
  });

  const DocumentApp = strict('DocumentApp', methodsOf('Document', 'DocumentApp'), Object.assign({
    create(name) {
      if (!name) throw new Error('Invalid argument: name');
      const f = mkRecord(name, DOC_MIME, ROOT, { doc: { closed: false, body: { children: [{ type: 'PARAGRAPH', text: '', attrs: {}, heading: 'NORMAL', align: null }], attrs: {} } } });
      f.doc.file = f;
      return documentApi(f);
    },
    openById(id) { const f = files[id]; if (!f || f.mime !== DOC_MIME || !f.doc) throw missing(); f.doc.closed = false; return documentApi(f); },
    FontFamily: {}, GlyphType: {}, PositionedLayout: {}, Attribute: {}
  }, DocumentEnums));

  /* ---------- 高度なサービス（Drive API v3） ---------- */
  const ROLES = ['owner', 'organizer', 'fileOrganizer', 'writer', 'commenter', 'reader'];
  /** fields の指定（'nextPageToken, files(id,name,permissions(id,role))'）を木にする。'*' はすべて */
  function parseFields(s) {
    if (!s) return null;
    let i = 0;
    const src = String(s).replace(/\s+/g, '');
    function list() {
      const o = {};
      while (i < src.length && src[i] !== ')') {
        let name = '';
        while (i < src.length && /[A-Za-z0-9_*/]/.test(src[i])) name += src[i++];
        if (!name) throw apiError('files.list', 400, 'Invalid field selection ' + s);
        let sub = true;
        if (src[i] === '(') { i++; sub = list(); if (src[i] !== ')') throw apiError('files.list', 400, 'Invalid field selection ' + s); i++; }
        // a/b の書き方は a(b) と同じ
        const parts = name.split('/');
        let cur = o;
        parts.forEach((pt, j) => { if (j === parts.length - 1) cur[pt] = sub; else { cur[pt] = cur[pt] && cur[pt] !== true ? cur[pt] : {}; cur = cur[pt]; } });
        if (src[i] === ',') i++;
      }
      return o;
    }
    return list();
  }
  /** 本物と同じく、fields で頼んだ項目だけを返す（頼まなければ決まった少しの項目だけ） */
  function pick(obj, tree, defaults) {
    if (tree === true || (tree && tree['*'])) return obj;
    const keys = tree ? Object.keys(tree) : defaults;
    const o = {};
    keys.forEach(k => {
      if (!(k in obj)) return;
      const sub = tree ? tree[k] : true;
      if (sub === true || !obj[k] || typeof obj[k] !== 'object') o[k] = obj[k];
      else if (Array.isArray(obj[k])) o[k] = obj[k].map(x => pick(x, sub, []));
      else o[k] = pick(obj[k], sub, []);
    });
    return o;
  }
  const PERM_DEFAULT = ['kind', 'id', 'type', 'role'];
  const FILE_DEFAULT = ['kind', 'id', 'name', 'mimeType'];
  /** Drive API の形の共有の一覧（持ち主・直接・受けつぎ・リンク） */
  function permissionsOf(f) {
    const out = [];
    if (f.owner) out.push({ kind: 'drive#permission', id: permId(f.owner), type: 'user', role: 'owner', emailAddress: f.owner, displayName: f.owner.split('@')[0], deleted: false });
    effective(f).forEach(e => {
      const r = { kind: 'drive#permission', id: permId(e.email), type: (e.direct && e.direct.type) || 'user', role: e.role, emailAddress: e.email, displayName: e.email.split('@')[0], deleted: false };
      if (e.direct && e.direct.expirationTime) r.expirationTime = e.direct.expirationTime;
      r.permissionDetails = (e.direct ? [{ permissionType: 'file', role: e.direct.role, inherited: false }] : [])
        .concat(e.inherited.map(x => ({ permissionType: 'file', role: x.role, inherited: true, inheritedFrom: x.from })));
      out.push(r);
    });
    if (f.sharing && f.sharing.access !== 'PRIVATE') {
      const anyone = /^ANYONE/.test(f.sharing.access);
      out.push({ kind: 'drive#permission', id: anyone ? (f.sharing.access === 'ANYONE' ? 'anyone' : 'anyoneWithLink') : 'domain_' + (f.sharing.domain || 'example-hoiku.jp'),
        type: anyone ? 'anyone' : 'domain', role: permissionToRole(f.sharing.permission) || 'reader', allowFileDiscovery: !/WITH_LINK/.test(f.sharing.access),
        domain: anyone ? undefined : (f.sharing.domain || 'example-hoiku.jp'), deleted: false });
    }
    return out;
  }
  function fileResource(f) {
    return {
      kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mime, parents: f.parents.slice(), trashed: f.trashed, description: f.description || '',
      createdTime: f.created.toISOString(), modifiedTime: (f.updated || f.created).toISOString(), owners: f.owner ? [{ emailAddress: f.owner }] : [],
      permissions: permissionsOf(f), size: f.blob ? String(f.blob.__bytes.length) : undefined,
      webViewLink: fileApi(f).getUrl(), writersCanShare: f.shareableByEditors !== false, copyRequiresWriterPermission: !!f.copyRequiresWriterPermission
    };
  }
  function checkExpiry(method, t) {
    if (t === undefined || t === null || t === '') return;
    if (state.driveRefuseExpiry) throw apiError(method, 403, 'Expiration dates cannot be set on this item.');
    const ms = Date.parse(t);
    if (isNaN(ms)) throw apiError(method, 400, 'Invalid value for expirationTime: ' + t);
    if (ms <= now()) throw apiError(method, 400, 'The expiration time must be in the future.');
    if (ms > now() + 366 * 86400000) throw apiError(method, 400, 'The expiration time cannot be more than a year in the future.');
  }
  function findPerm(f, id) {
    purgeExpired(f);
    return permissionsOf(f).find(x => x.id === id) || null;
  }
  /** files.list の q（よく使う書き方だけ。読めない書き方は本物と同じくエラー） */
  function matcher(q) {
    if (!q) return () => true;
    const tests = String(q).split(/\s+and\s+/i).map(c => {
      c = c.trim().replace(/^\((.*)\)$/, '$1');
      // かっこの中の or（例：('メール' in readers or 'メール' in writers)）。どれかに当たればよい
      if (/\s+or\s+/i.test(c)) {
        const any = c.split(/\s+or\s+/i).map(x => clause(x.trim()));
        return f => any.some(t => t(f));
      }
      return clause(c);
    });
    return f => tests.every(t => t(f));
  }
  function clause(c) {
    {
      let m;
      if ((m = /^'([^']+)'\s+in\s+parents$/i.exec(c))) return f => f.parents.indexOf(m[1]) >= 0;
      if ((m = /^trashed\s*=\s*(true|false)$/i.exec(c))) return f => f.trashed === (m[1].toLowerCase() === 'true');
      if ((m = /^mimeType\s*(=|!=)\s*'([^']+)'$/i.exec(c))) return f => (m[1] === '=') === (f.mime === m[2]);
      if ((m = /^name\s*=\s*'([^']*)'$/i.exec(c))) return f => f.name === m[1];
      if ((m = /^name\s+contains\s+'([^']*)'$/i.exec(c))) return f => f.name.indexOf(m[1]) >= 0;
      if ((m = /^'([^']+)'\s+in\s+owners$/i.exec(c))) return f => lower(f.owner) === lower(m[1] === 'me' ? (state.effectiveUser || state.owner) : m[1]);
      if ((m = /^'([^']+)'\s+in\s+(readers|writers)$/i.exec(c))) {
        return f => effective(f).some(e => lower(e.email) === lower(m[1]) && (m[2] === 'writers' ? RANK[e.role] >= RANK.writer : true));
      }
      if ((m = /^(modifiedTime|createdTime)\s*(<=|>=|<|>|=)\s*'([^']+)'$/i.exec(c))) {
        const t = Date.parse(m[3]);
        if (isNaN(t)) throw apiError('files.list', 400, 'Invalid Value');
        return f => { const v = (m[1] === 'createdTime' ? f.created : (f.updated || f.created)).getTime(); return m[2] === '<' ? v < t : m[2] === '<=' ? v <= t : m[2] === '>' ? v > t : m[2] === '>=' ? v >= t : v === t; };
      }
      throw apiError('files.list', 400, 'Invalid Value（モックが読めない q：' + c + '）');
    }
  }
  /** ドライブの OCR（写真・PDF をドキュメントに変換したときの文字）。state.driveOcrText で変えられる（関数なら (名前, 種類) → 文字） */
  const DEFAULT_OCR = '（テスト）ドライブで変換した文字です。年間行事予定：4月 入園式、7月 夏祭り、10月 運動会';
  function ocrText(name, mime) {
    const o = state.driveOcrText;
    if (typeof o === 'function') return String(o(name, mime));
    if (typeof o === 'string') return o;
    return DEFAULT_OCR;
  }
  function removeFile(id) { delete files[id]; state.removedFiles = (state.removedFiles || 0) + 1; }
  const Drive = {
    Files: strict('Drive.Files', methodsOf('DriveV3', 'FilesCollection'), {
      create(res, blob, o) {
        log('files.create', (res.parents || [])[0] || ROOT);
        const parent = (res.parents || [])[0] || ROOT;
        if (!files[parent]) throw missing();
        const target = res.mimeType || (blob ? blob.getContentType() : 'application/octet-stream');
        const src = blob ? String(blob.getContentType() || '') : '';
        // 写真・PDF → ドキュメントは OCR。本物の OCR が読めるのは JPEG・PNG・GIF・PDF だけ（HEIC は変換できない）
        if (blob && target === DOC_MIME && /^image\/(heic|heif)$/i.test(src)) throw apiError('files.create', 400, 'Conversion of the uploaded content to the requested output type is not supported.');
        const sheetsOf = state.driveSheets;
        if (blob && target === SHEET_MIME && sheetsOf && opts.newSpreadsheet) {
          const list = typeof sheetsOf === 'function' ? sheetsOf(res.name) : sheetsOf;
          const ss = opts.newSpreadsheet(res.name || 'Untitled');
          ss.sheets = [];
          (list || []).forEach(x => { const sh = ss.insertSheet(String(x.name)); sh.data = (x.rows || []).map(r => r.slice()); sh.maxRows = Math.max(1000, sh.data.length); });
          if (!ss.sheets.length) ss.insertSheet('シート1');
          const sf = files[ss.id];
          sf.parents = [parent];
          sf.blob = newBlob(blob.getBytes(), blob.getContentType(), res.name);
          return pick(fileResource(sf), null, ['kind', 'id', 'name', 'mimeType']);
        }
        const f = mkRecord(res.name || 'Untitled', target, parent, { blob: blob ? newBlob(blob.getBytes(), blob.getContentType(), res.name) : null, description: res.description || '' });
        if (/google-apps/.test(f.mime) && blob) {
          f.ocr = target === DOC_MIME && /^(image\/|application\/pdf)/.test(src);
          f.ocrLanguage = (o || {}).ocrLanguage || '';
          f.ocrText = f.ocr ? ocrText(res.name, src) : DEFAULT_OCR;
        }
        return pick(fileResource(f), null, ['kind', 'id', 'name', 'mimeType']);
      },
      get(id, o) {
        log('files.get', id);
        const f = files[id];
        if (!f) throw apiError('files.get', 404, 'File not found: ' + id + '.');
        const tree = parseFields((o || {}).fields);
        return tree ? pick(fileResource(f), tree, FILE_DEFAULT) : { kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mime, trashed: f.trashed };
      },
      /** 一覧：q（親のフォルダ・ゴミ箱・種類・名前・共有の相手・日時）、fields、pageSize、pageToken */
      list(o) {
        o = o || {};
        log('files.list', '', { q: o.q || '' });
        const tree = parseFields(o.fields);
        const all = Object.values(files).filter(f => f.id !== ROOT).filter(matcher(o.q))
          .sort((a, b) => (a.created.getTime() - b.created.getTime()) || (a.id < b.id ? -1 : 1));
        const size = Math.min(Number(o.pageSize) || 100, 1000);
        const start = o.pageToken ? Number(String(o.pageToken).replace(/^p/, '')) || 0 : 0;
        const page = all.slice(start, start + size);
        const out = { kind: 'drive#fileList', files: page.map(f => pick(fileResource(f), tree ? tree.files || {} : null, FILE_DEFAULT)) };
        if (start + size < all.length) out.nextPageToken = 'p' + (start + size);
        if (tree && !tree.nextPageToken && !tree['*']) delete out.nextPageToken;
        return out;
      },
      /** 名前・説明・ゴミ箱・親のフォルダを変える（trashed: true はゴミ箱。消すのは remove） */
      update(res, id, media, o) {
        log('files.update', id);
        const f = files[id];
        if (!f) throw apiError('files.update', 404, 'File not found: ' + id + '.');
        res = res || {};
        if (res.name !== undefined) f.name = String(res.name);
        if (res.description !== undefined) f.description = String(res.description);
        if (res.copyRequiresWriterPermission !== undefined) f.copyRequiresWriterPermission = !!res.copyRequiresWriterPermission;
        if (res.trashed !== undefined) { log(res.trashed ? 'trash' : 'untrash', id); f.trashed = !!res.trashed; }
        o = o || {};
        if (o.addParents) String(o.addParents).split(',').forEach(x => { if (f.parents.indexOf(x) < 0) f.parents.push(x); });
        if (o.removeParents) f.parents = f.parents.filter(x => String(o.removeParents).split(',').indexOf(x) < 0);
        f.updated = new Date(now());
        return pick(fileResource(f), parseFields(o.fields), FILE_DEFAULT);
      },
      /** 完全に消す（ゴミ箱に入れない。共有も消える） */
      remove(id) { log('remove', id); const f = files[id]; if (!f) throw missing(); removeFile(id); },
      /** ゴミ箱を空にする（持ち主のファイルだけ） */
      emptyTrash() { log('emptyTrash', ''); Object.keys(files).forEach(id => { if (files[id].trashed) removeFile(id); }); }
    }),
    Permissions: strict('Drive.Permissions', methodsOf('DriveV3', 'PermissionsCollection'), {
      /**
       * 共有を作る。同じ人への2回目は役割を置きかえる（編集→閲覧に下がることもある。本物の Drive と同じ）。
       * expirationTime は未来・1年以内。state.driveRefuseExpiry なら期限つき共有を断る（Workspace の設定で使えないドライブ）
       */
      create(res, fileId, o) {
        log('permissions.create', fileId, { email: res && res.emailAddress, role: res && res.role });
        const f = files[fileId];
        if (!f) throw apiError('permissions.create', 404, 'File not found: ' + fileId + '.');
        if (ROLES.indexOf(res.role) < 0) throw new Error('Invalid permission role: ' + res.role);
        if (['user', 'group', 'domain', 'anyone'].indexOf(res.type) < 0) throw new Error('Invalid permission type: ' + res.type);
        o = o || {};
        if (res.type === 'anyone' || res.type === 'domain') {
          if (res.expirationTime) throw apiError('permissions.create', 400, 'Expiration dates can only be set on user and group permissions.');
          const access = (res.type === 'anyone' ? 'ANYONE' : 'DOMAIN') + (res.allowFileDiscovery ? '' : '_WITH_LINK');
          f.sharing = { access, permission: roleToPermission(res.role), domain: res.domain || '' };
          return pick(permissionsOf(f).slice(-1)[0], parseFields(o.fields), PERM_DEFAULT);
        }
        if (!res.emailAddress) throw apiError('permissions.create', 400, 'The permission emailAddress field is required.');
        if (res.role === 'owner') {
          if (!o.transferOwnership) throw apiError('permissions.create', 403, "The transferOwnership parameter must be enabled when the permission role is 'owner'.");
          f.owner = res.emailAddress;
          return pick(permissionsOf(f)[0], parseFields(o.fields), PERM_DEFAULT);
        }
        checkExpiry('permissions.create', res.expirationTime);
        const had = f.shares.find(x => lower(x.email) === lower(res.emailAddress));
        if (had) {
          had.role = res.role;
          if (res.expirationTime) had.expirationTime = res.expirationTime; else delete had.expirationTime;
        } else {
          const s = { id: permId(res.emailAddress), type: res.type, email: res.emailAddress, role: res.role, notified: o.sendNotificationEmail !== false };
          if (res.expirationTime) s.expirationTime = res.expirationTime;
          f.shares.push(s);
        }
        return pick(findPerm(f, permId(res.emailAddress)), parseFields(o.fields), PERM_DEFAULT);
      },
      list(fileId, o) {
        log('permissions.list', fileId);
        const f = files[fileId];
        if (!f) throw apiError('permissions.list', 404, 'File not found: ' + fileId + '.');
        o = o || {};
        const tree = parseFields(o.fields);
        const all = permissionsOf(f);
        const size = Math.min(Number(o.pageSize) || 100, 100);
        const start = o.pageToken ? Number(String(o.pageToken).replace(/^p/, '')) || 0 : 0;
        const out = { kind: 'drive#permissionList', permissions: all.slice(start, start + size).map(x => pick(x, tree ? tree.permissions || {} : null, PERM_DEFAULT)) };
        if (start + size < all.length) out.nextPageToken = 'p' + (start + size);
        return out;
      },
      get(fileId, permissionId, o) {
        log('permissions.get', fileId);
        const f = files[fileId];
        if (!f) throw apiError('permissions.get', 404, 'File not found: ' + fileId + '.');
        const x = findPerm(f, permissionId);
        if (!x) throw apiError('permissions.get', 404, 'Permission not found: ' + permissionId + '.');
        return pick(x, parseFields((o || {}).fields), PERM_DEFAULT);
      },
      /** 共有を外す。持ち主は外せない。フォルダから受けついだだけの共有は、そのファイルでは外せない */
      remove(fileId, permissionId) {
        log('permissions.remove', fileId, { permissionId });
        // e2e：次の n 回をエラーにする（state.driveRemoveFail。文は state.driveRemoveFailMsg。なければ一時的な Internal Error）
        if (state.driveRemoveFail > 0) { state.driveRemoveFail--; throw apiError('permissions.delete', 500, state.driveRemoveFailMsg || 'Internal Error'); }
        const f = files[fileId];
        if (!f) throw apiError('permissions.delete', 404, 'File not found: ' + fileId + '.');
        const x = findPerm(f, permissionId);
        if (!x) throw apiError('permissions.delete', 404, 'Permission not found: ' + permissionId + '.');
        if (x.role === 'owner' && lower(x.emailAddress) === lower(f.owner)) throw apiError('permissions.delete', 403, 'The owner of a file cannot be removed.');
        if (x.type === 'anyone' || x.type === 'domain') { f.sharing = { access: 'PRIVATE', permission: 'NONE' }; return; }
        const direct = f.shares.filter(s => permId(s.email) === permissionId);
        if (!direct.length) throw apiError('permissions.delete', 403, 'The permission is inherited from a parent folder and cannot be removed from this item.');
        f.shares = f.shares.filter(s => permId(s.email) !== permissionId);
      },
      /** 役割・期限を変える（removeExpiration: true で期限を外す） */
      update(res, fileId, permissionId, o) {
        log('permissions.update', fileId, { permissionId });
        const f = files[fileId];
        if (!f) throw apiError('permissions.update', 404, 'File not found: ' + fileId + '.');
        o = o || {};
        const s = f.shares.find(x => permId(x.email) === permissionId);
        if (!s) throw apiError('permissions.update', 404, 'Permission not found: ' + permissionId + '.');
        res = res || {};
        if (res.role !== undefined) { if (ROLES.indexOf(res.role) < 0 || res.role === 'owner') throw new Error('Invalid permission role: ' + res.role); s.role = res.role; }
        if (res.expirationTime) { checkExpiry('permissions.update', res.expirationTime); s.expirationTime = res.expirationTime; }
        if (o.removeExpiration) delete s.expirationTime;
        return pick(findPerm(f, permissionId), parseFields(o.fields), PERM_DEFAULT);
      }
    })
  };

  /* ---------- Utilities ---------- */
  const pad = n => String(n).padStart(2, '0');
  // 本物の DigestAlgorithm（dev/gas-api.json）→ Node の名前（MD2 は Node にないので、使うとエラー）
  const DIGEST_NODE = { MD5: 'md5', SHA_1: 'sha1', SHA_256: 'sha256', SHA_384: 'sha384', SHA_512: 'sha512' };
  const signed = buf => Array.from(buf).map(x => (x > 127 ? x - 256 : x));
  /** 文字（文字コードを指定できる）か、バイトの配列を Buffer に */
  const bytesOf = (v, charset) => {
    if (typeof v === 'string') return Buffer.from(v, charset && String(charset) === 'US_ASCII' ? 'latin1' : 'utf8');
    if (Array.isArray(v)) return Buffer.from(v.map(x => (x < 0 ? x + 256 : x)));
    if (Buffer.isBuffer(v)) return v;
    throw new Error('Invalid argument: value');
  };
  const Utilities = strict('Utilities', methodsOf('Utilities', 'Utilities'), {
    formatDate(d, tz, fmt) {
      const t = new Date(d.getTime() + 9 * 3600 * 1000);
      const map = { yyyy: t.getUTCFullYear(), yy: String(t.getUTCFullYear()).slice(2), MM: pad(t.getUTCMonth() + 1), dd: pad(t.getUTCDate()), HH: pad(t.getUTCHours()), mm: pad(t.getUTCMinutes()), ss: pad(t.getUTCSeconds()) };
      return fmt.replace(/'([^']*)'|yyyy|yy|MM|dd|HH|mm|ss/g, (m, lit) => lit !== undefined ? lit : map[m]);
    },
    getUuid: () => crypto.randomUUID(),
    base64Decode: s => Array.from(Buffer.from(s, 'base64')).map(x => (x > 127 ? x - 256 : x)),
    base64Encode: b => toBuf(b).toString('base64'),
    base64EncodeWebSafe: b => toBuf(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    newBlob: (data, type, name) => newBlob(data, type, name),
    sleep: (ms) => { state.slept = (state.slept || 0) + (ms || 0); state.clock = (state.clock || 0) + (ms || 0); },
    jsonStringify: o => JSON.stringify(o),
    jsonParse: s => JSON.parse(s),
    zip(blobs, name) {
      if (!Array.isArray(blobs) || !blobs.every(isBlob)) throw new Error('Invalid argument: blobs');
      const names = {};
      const entries = blobs.map(b => {
        const n = b.getName();
        if (!n) throw new Error('ZIP に入れるファイルに名前がありません');
        if (names[n]) throw new Error('ZIP の中で名前がぶつかっています: ' + n);
        names[n] = 1;
        return { name: n, type: b.getContentType(), data: toBuf(b.getBytes()).toString('base64') };
      });
      return newBlob(Buffer.from('PK\u0003\u0004' + JSON.stringify(entries), 'utf8'), 'application/zip', name || 'archive.zip');
    },
    unzip(blob) {
      const s = toBuf(blob.getBytes()).toString('utf8');
      if (s.slice(0, 4) !== 'PK\u0003\u0004') throw new Error('ZIP ではありません');
      return JSON.parse(s.slice(4)).map(e => newBlob(Buffer.from(e.data, 'base64'), e.type, e.name));
    },
    parseCsv(s) { return String(s).split(/\r?\n/).filter(Boolean).map(l => l.split(',')); },
    /** 本物と同じく、Java の符号つきバイト（-128〜127）の配列を返す */
    computeDigest(alg, value, charset) {
      const name = DIGEST_NODE[alg && alg.__enum === 'DigestAlgorithm' ? alg.name : ''];
      if (!name) throw new Error('Invalid argument: algorithm（Utilities.DigestAlgorithm.〜 を渡してください）');
      return signed(crypto.createHash(name).update(bytesOf(value, charset)).digest());
    },
    computeHmacSha256Signature(value, key, charset) {
      if (value === undefined || key === undefined) throw new Error('Invalid argument');
      return signed(crypto.createHmac('sha256', bytesOf(key, charset)).update(bytesOf(value, charset)).digest());
    },
    Charset: strictEnum('Charset', API.UtilitiesEnums.Charset),
    DigestAlgorithm: strictEnum('DigestAlgorithm', API.UtilitiesEnums.DigestAlgorithm),
    MacAlgorithm: strictEnum('MacAlgorithm', API.UtilitiesEnums.MacAlgorithm), RsaAlgorithm: {}
  });

  const MimeType = strict('MimeType', API.MimeType, Object.assign({}, ...API.MimeType.map(k => ({ [k]: MIME_VALUES[k] || 'application/x-mock-' + k.toLowerCase() }))));

  /** UrlFetchApp から呼ぶ：ドライブ API の書き出し（Word・Excel・文字） */
  function driveExport(url, opts) {
    const m = /drive\/v3\/files\/([^/?]+)\/export\?mimeType=([^&]+)/.exec(url);
    if (!m) return null;
    const auth = ((opts || {}).headers || {}).Authorization || '';
    if (!/^Bearer \S+/.test(auth)) return { code: 401, body: Buffer.from(JSON.stringify({ error: { message: 'Login Required' } })) };
    const f = files[decodeURIComponent(m[1])];
    if (!f) return { code: 404, body: Buffer.from(JSON.stringify({ error: { message: 'File not found' } })) };
    const mime = decodeURIComponent(m[2]);
    const bytes = exportBytes(f, mime);
    if (!bytes) return { code: 400, body: Buffer.from(JSON.stringify({ error: { message: 'Export only supports Docs Editors files.' } })) };
    return { code: 200, body: bytes, type: mime };
  }

  /** スプレッドシートもドライブのファイルとして見えるように */
  function registerSpreadsheet(ss) {
    const f = mkRecord(ss.name, SHEET_MIME, ROOT, { ss, id: ss.id });
    return f.id;
  }

  return {
    DriveApp, DocumentApp, Drive, Utilities, MimeType, newBlob, driveExport, registerSpreadsheet, docText,
    /** テスト用：ファイルの中身を見る（期限の切れた共有は外れたあと） */
    peek(id) { purgeExpired(files[id]); return files[id]; },
    find(pred) { return Object.values(files).filter(pred); },
    /**
     * テスト用：そのファイルを見られる人の一覧 [{ id, email, role, expirationTime, inherited, direct, type }]。
     * 持ち主・フォルダから受けついだ共有・リンクの共有（type: anyone / domain）も入る
     */
    shares(id) {
      const f = files[id];
      if (!f) return null;
      return permissionsOf(f).map(x => ({
        id: x.id, email: x.emailAddress || '', role: x.role, type: x.type, expirationTime: x.expirationTime || '',
        direct: x.role === 'owner' || x.type !== 'user' || !x.permissionDetails || x.permissionDetails.some(d => !d.inherited),
        inherited: !!(x.permissionDetails && x.permissionDetails.some(d => d.inherited))
      }));
    },
    /** テスト用：ドライブの全部を写す・戻す（g.snapshot / g.restore から使う） */
    snapshot() { const o = {}; Object.keys(files).forEach(id => { o[id] = cloneFile(files[id], newBlob); }); return o; },
    restore(snap) {
      Object.keys(files).forEach(id => { delete files[id]; });
      Object.keys(snap).forEach(id => { files[id] = cloneFile(snap[id], newBlob); });
    },
    permId
  };
}

/** ファイルの記録を深くコピー（Blob は作り直し、ドキュメントの中身もコピー） */
function cloneFile(f, newBlob) {
  const c = Object.assign({}, f);
  c.parents = (f.parents || []).slice();
  c.shares = (f.shares || []).map(s => Object.assign({}, s));
  if (f.sharing) c.sharing = Object.assign({}, f.sharing);
  if (f.blob) c.blob = newBlob(Buffer.from(f.blob.__bytes), f.blob.__type, f.blob.__name);
  if (f.doc) {
    const rest = Object.assign({}, f.doc);
    delete rest.file;
    c.doc = JSON.parse(JSON.stringify(rest));
    c.doc.file = c;
  }
  return c;
}

module.exports = { createDriveDocs, strict, MIME: { DOC_MIME, SHEET_MIME, DOCX_MIME, XLSX_MIME, FOLDER_MIME } };
