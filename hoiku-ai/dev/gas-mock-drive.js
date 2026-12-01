/**
 * ほいくAI 開発用：ドライブ・ドキュメント・Blob・Utilities の「きびしい」モック
 *
 * 本物の Apps Script にあるメソッドだけを使えるようにしています（一覧は dev/gas-api.json。
 * @types/google-apps-script から dev/tools/gas-whitelist.js で作ります）。
 * 本物にないメソッド（例：Paragraph.setForegroundColor）を呼ぶと、その場でエラーになります。
 * 中身も簡単に再現しているので、PDF・Word・ZIP の中身をテストで確かめられます。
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

function createDriveDocs(state) {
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
      addEditor(e) { f.shares.push({ email: e, role: 'writer' }); return p; },
      addViewer(e) { f.shares.push({ email: e, role: 'reader' }); return p; }
    };
    const p = strict('Document', methodsOf('Document', 'Document'), o);
    return p;
  }

  /* ---------- ドライブ ---------- */
  const ROOT = 'root_folder';
  function mkRecord(name, mime, parentId, extra) {
    const id = newId(mime === FOLDER_MIME ? 'folder' : 'file');
    const f = Object.assign({ id, name: String(name), mime, parents: [parentId || ROOT], trashed: false, created: new Date(), shares: [], blob: null }, extra || {});
    files[f.id] = f;
    return f;
  }
  files[ROOT] = { id: ROOT, name: 'マイドライブ', mime: FOLDER_MIME, parents: [], trashed: false, created: new Date(), shares: [] };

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

  function fileApi(f) {
    const url = () => (f.mime === DOC_MIME ? 'https://docs.google.com/document/d/' + f.id + '/edit' :
      f.mime === SHEET_MIME ? 'https://docs.google.com/spreadsheets/d/' + f.id + '/edit' : 'https://drive.google.com/file/d/' + f.id + '/view');
    const o = {
      getId() { return f.id; },
      getName() { return f.name; },
      setName(n) { f.name = String(n); return p; },
      getUrl: url,
      getMimeType() { return f.mime; },
      getSize() { return f.blob ? f.blob.__bytes.length : 0; },
      getDateCreated() { return new Date(f.created.getTime()); },
      getLastUpdated() { return new Date(f.created.getTime()); },
      isTrashed() { return f.trashed; },
      setTrashed(b) { f.trashed = !!b; return p; },
      addEditor(e) { f.shares.push({ email: e, role: 'writer' }); return p; },
      addViewer(e) { f.shares.push({ email: e, role: 'reader' }); return p; },
      getEditors() { return f.shares.filter(x => x.role === 'writer').map(x => ({ getEmail() { return x.email; } })); },
      getParents() { return iterator('FolderIterator', f.parents.map(id => folderApi(files[id]))); },
      moveTo(folder) { f.parents = [folder.getId()]; return p; },
      makeCopy(name, folder) { const c = mkRecord(name || f.name, f.mime, folder ? folder.getId() : f.parents[0], { blob: f.blob, doc: f.doc }); return fileApi(c); },
      setDescription() { return p; },
      setSharing() { return p; },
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
    };
    const p = strict('File', methodsOf('Drive', 'File'), o);
    return p;
  }

  function folderApi(f) {
    if (!f || f.mime !== FOLDER_MIME) throw new Error('No item with the given ID could be found, or you do not have permission to access it.');
    const o = {
      getId() { return f.id; },
      getName() { return f.name; },
      getUrl() { return 'https://drive.google.com/drive/folders/' + f.id; },
      setName(n) { f.name = String(n); return p; },
      isTrashed() { return f.trashed; },
      setTrashed(b) { f.trashed = !!b; return p; },
      getDateCreated() { return new Date(f.created.getTime()); },
      createFolder(n) { return folderApi(mkRecord(n, FOLDER_MIME, f.id)); },
      getFoldersByName(n) { return iterator('FolderIterator', childrenOf(f.id).filter(x => x.mime === FOLDER_MIME && x.name === n).map(folderApi)); },
      getFolders() { return iterator('FolderIterator', childrenOf(f.id).filter(x => x.mime === FOLDER_MIME).map(folderApi)); },
      getFilesByName(n) { return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME && x.name === n).map(fileApi)); },
      getFiles() { return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME).map(fileApi)); },
      /** 検索（Drive API v2 の書き方。ここでは modifiedDate < "…" と trashed = false だけ読む） */
      searchFiles(q) {
        const m = /modifiedDate\s*<\s*["']([^"']+)["']/.exec(q);
        const before = m ? Date.parse(/Z|[+-]\d\d:\d\d$/.test(m[1]) ? m[1] : m[1] + 'Z') : Infinity;
        if (m && isNaN(before)) throw new Error('Invalid argument: q');
        const notTrashed = /trashed\s*=\s*false/.test(q);
        return iterator('FileIterator', childrenOf(f.id).filter(x => x.mime !== FOLDER_MIME && x.created.getTime() < before && (!notTrashed || !x.trashed)).map(fileApi));
      },
      createFile(a, content, mime) {
        if (isBlob(a)) {
          if (!a.getName()) throw new Error('Blob に名前がありません（本物では "Untitled" になります）');
          return fileApi(mkRecord(a.getName(), a.getContentType() || 'application/octet-stream', f.id, { blob: newBlob(a.getBytes(), a.getContentType(), a.getName()) }));
        }
        return fileApi(mkRecord(a, mime || 'text/plain', f.id, { blob: newBlob(String(content || ''), mime || 'text/plain', a) }));
      },
      addFile(file) { const r = files[file.getId()]; if (r.parents.indexOf(f.id) < 0) r.parents.push(f.id); return p; },
      removeFile(file) { const r = files[file.getId()]; r.parents = r.parents.filter(x => x !== f.id); return p; },
      moveTo(folder) { f.parents = [folder.getId()]; return p; },
      getParents() { return iterator('FolderIterator', f.parents.map(id => folderApi(files[id]))); },
      addEditor(e) { f.shares.push({ email: e, role: 'writer' }); return p; },
      addViewer(e) { f.shares.push({ email: e, role: 'reader' }); return p; }
    };
    const p = strict('Folder', methodsOf('Drive', 'Folder'), o);
    return p;
  }

  const missing = () => new Error('No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.');
  const DriveApp = strict('DriveApp', methodsOf('Drive', 'DriveApp'), {
    getRootFolder: () => folderApi(files[ROOT]),
    createFolder: (n) => folderApi(mkRecord(n, FOLDER_MIME, ROOT)),
    createFile: (a, c, m) => folderApi(files[ROOT]).createFile(a, c, m),
    getFileById: (id) => { const f = files[id]; if (!f || f.mime === FOLDER_MIME) throw missing(); return fileApi(f); },
    getFolderById: (id) => { const f = files[id]; if (!f || f.mime !== FOLDER_MIME) throw missing(); return folderApi(f); },
    getFilesByName: (n) => iterator('FileIterator', Object.values(files).filter(x => x.mime !== FOLDER_MIME && x.name === n).map(fileApi)),
    getFoldersByName: (n) => iterator('FolderIterator', Object.values(files).filter(x => x.mime === FOLDER_MIME && x.name === n && x.id !== ROOT).map(folderApi)),
    Access: strictEnum('Access', API.DriveEnums.Access),
    Permission: strictEnum('Permission', API.DriveEnums.Permission)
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
  const Drive = {
    Files: strict('Drive.Files', methodsOf('DriveV3', 'FilesCollection'), {
      create(res, blob) {
        const parent = (res.parents || [])[0] || ROOT;
        if (!files[parent]) throw missing();
        const f = mkRecord(res.name || 'Untitled', res.mimeType || (blob ? blob.getContentType() : 'application/octet-stream'), parent, { blob: blob ? newBlob(blob.getBytes(), blob.getContentType(), res.name) : null });
        if (/google-apps/.test(f.mime)) f.ocrText = '（テスト）ドライブで変換した文字です。年間行事予定：4月 入園式、7月 夏祭り、10月 運動会';
        return { id: f.id, name: f.name, mimeType: f.mime };
      },
      get(id) { const f = files[id]; if (!f) throw missing(); return { id: f.id, name: f.name, mimeType: f.mime, trashed: f.trashed }; },
      /** 完全に消す（ゴミ箱に入れない） */
      remove(id) { const f = files[id]; if (!f) throw missing(); delete files[id]; state.removedFiles = (state.removedFiles || 0) + 1; }
    }),
    Permissions: strict('Drive.Permissions', methodsOf('DriveV3', 'PermissionsCollection'), {
      create(res, fileId) {
        const f = files[fileId];
        if (!f) throw missing();
        if (ROLES.indexOf(res.role) < 0) throw new Error('Invalid permission role: ' + res.role);
        if (['user', 'group', 'domain', 'anyone'].indexOf(res.type) < 0) throw new Error('Invalid permission type: ' + res.type);
        // 本物の Drive と同じく、同じ人への2回目の共有は役割を置きかえる（編集→閲覧に下がることもある）
        const had = f.shares.filter(x => String(x.email).toLowerCase() === String(res.emailAddress).toLowerCase())[0];
        if (had) had.role = res.role; else f.shares.push({ email: res.emailAddress, role: res.role });
        return { id: 'perm_' + f.shares.length, role: res.role, type: res.type };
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
    /** テスト用：ファイルの中身を見る */
    peek(id) { return files[id]; },
    find(pred) { return Object.values(files).filter(pred); }
  };
}

module.exports = { createDriveDocs, strict, MIME: { DOC_MIME, SHEET_MIME, DOCX_MIME, XLSX_MIME, FOLDER_MIME } };
