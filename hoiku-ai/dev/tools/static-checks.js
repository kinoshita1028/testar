/**
 * 静的な確かめ（npm test のはじめに動きます）
 *   node dev/tools/static-checks.js            … src を確かめる（問題があれば終了コード 1）
 *   node dev/tools/static-checks.js --list     … 決まった場所の一覧（GUARDS の allow）に入れる「今の場所」を表示する
 *   node dev/tools/static-checks.js --src <dir> … ほかのフォルダを確かめる（テスト用）
 *
 * 確かめること
 *  1. 書き方：?. ・ ?? ・正規表現の後読み（(?<= / (?<!）・catch のカッコなし・クラスのフィールド を使っていない（.gs と画面の部品）
 *  2. 画面の部品（include_ で読みこむ html）に「<」と「?」が続く文字がない（Apps Script のひな形として読まれてしまう）
 *  3. 部品の最後の行の目印と版（Config.gs の APP_VERSION）・index.html の読みこみの順番・README と Code.gs の一覧
 *  4. 決まった場所だけで行う処理（GUARDS）：記録の行を読む場所（records・bodies）、Exporter.share を使わない、など。
 *     まだ使わないもの（enabled: false）は、その流れ（WS-A・WS-C）を取りこんだときに true にします
 *  5. サーバーのファイル（.gs）の最後の行が、そのファイルの版（var GS_V_<ファイル名> = '<APP_VERSION>';）。Code.gs の GS_FILES がそれを見る
 *  6. 読みこむ順番：Apps Script は .gs を一覧の順に読みこみ、手で貼り付けると順番が変わる。そこで
 *     ・どの .gs も1つだけで読みこめる（関数の外で、ほかのファイルの名前を使っていない。Apps Script のサービスはまねたものを置く）
 *     ・同じ名前を2つ以上のファイルで作っていない（あとから読んだほうが勝ち、順番で動きが変わる）
 *     ・すべてを、ふつうの順番でも逆の順番でも読みこめる
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * 決まった場所だけで行う処理。allow は「ファイル名:関数名」（関数の外は「ファイル名:(top)」）。
 * allow は「今ある場所とぴったり同じ」でないとエラー（増えても減っても知らせる。減ったときは一覧から消す）
 */
const GUARDS = {
  /** 記録の行を読むのはここだけ（見られる範囲の確かめ Access.* を通すため。spec 6.4.6） */
  recordsRead: {
    enabled: true,
    label: '記録（records・bodies）の行を読む場所',
    files: /\.gs$/,
    re: /\bDb\.(all|get|getMany|search|whereEquals)\(\s*['"](records|bodies)['"]/g,
    // WS-B が足したもの：Access.gs:original（別保存の元を見る判定）・Access.gs:preview（この人に見える範囲。Access.filter で数える）、
    // RecordRead.gs:handover・handoverCount（今日の引き継ぎ：引き継ぎの文は同じ園の人に見せ、記録のIDは Access.canView のときだけ。spec V2）、
    // Oversight.gs:measures（試行のようす：Access.filter で見られる記録だけを数える。spec V8）、
    // Shares.gs:unjustified・fileRecords・revokeForRecord（ドライブの共有を残してよいかを Access の決まりで確かめる・消した記録のファイルの共有を外す。
    // 画面には記録を出さない。spec 1.4）
    allow: [
      'Access.gs:original', 'Access.gs:preview',
      // WS-E：保存の中だけで使う（画面に返すのは、元の記録が見られるときだけ。Access.canView を通す。spec 5.6）。
      // findRows（書類の枠・clientKey・saveId を TextFinder で探す）・storedContent（書式にない項目を残す）・create・
      // copyState（別保存の元の記録の枠と、削除されたか）・sameContent（同じ saveId の保存で作った記録の内容と同じか）
      'RecordSave.gs:copyState', 'RecordSave.gs:create', 'RecordSave.gs:findRows', 'RecordSave.gs:sameContent', 'RecordSave.gs:storedContent',
      'Export.gs:autoArchive', 'Export.gs:collect', 'Export.gs:listRows', 'Export.gs:openSaved',
      'Oversight.gs:incidentRows', 'Oversight.gs:measures', 'Oversight.gs:overview',
      // Oversight.trash：Records.list（Access.filter を通る）が返した削除済みの記録の、削除した人と理由だけを行から読む（WS-A）
      'Oversight.gs:trash',
      // RecordLife：mutate（ロックの中で読み直す）・body（その中の記録の内容）・review（Access.filter を通す）・
      // integrityBanner（「アプリの外で変わった」書類の数だけを数えて管理者のお知らせの印に。記録は返さない）。
      // 提出のときの別保存の確かめは WS-E の RecordSave.assertNotCopy（copyState）だけになったので、submit は直接読まない
      'RecordLife.gs:body', 'RecordLife.gs:integrityBanner', 'RecordLife.gs:mutate', 'RecordLife.gs:review',
      // records.find（WS-D）：書類の枠・日付の列を TextFinder で探し、当たった行だけを Access.canView で絞る
      'RecordFind.gs:find',
      // RecordRead.maskCopy：別保存の元の記録が見られるか（Access.canView）だけを見て、見られなければ元の記録の ID を渡さない
      'RecordRead.gs:asText', 'RecordRead.gs:countRows', 'RecordRead.gs:get', 'RecordRead.gs:handover', 'RecordRead.gs:handoverCount',
      'RecordRead.gs:list', 'RecordRead.gs:maskCopy', 'RecordRead.gs:suggestRefs',
      'Shares.gs:fileRecords', 'Shares.gs:revokeForRecord', 'Shares.gs:unjustified',
      // Setup.corpRecords：v6の更新を元に戻す前の確かめに、本部の書類（園ID ALL）の数だけを出す（メニュー。記録は返さない。見直し1・G4）
      'Setup.gs:corpRecords'
    ],
    hint: '記録を読むときは RecordRead / RecordLife の関数（Access.* を通る）を使ってください。どうしても足すときは、このファイルの allow に足します'
  },
  /** 記録の行に書くのはここだけ（WS-A：RecordLife.mutate・RecordSave.insertNew・RecordSave.backfill・Setup.unmigrateV6。spec 6.4.2） */
  recordsWrite: {
    enabled: true,
    label: '記録（records・bodies）の行に書く場所',
    files: /\.gs$/,
    re: /\bDb\.(insert|update|upsert)\(\s*['"](records|bodies)['"]/g,
    // RecordLife.mutate の中の tx.saveRecord・tx.saveBody と、新しい記録を作る RecordSave.insertNew だけ。
    // v6への更新（RecordSave.backfill・Setup.unmigrateV6）は Setup.rowStep が書く（Db.writeRows）ので、ここには出てこない
    allow: ['RecordLife.gs:saveBody', 'RecordLife.gs:saveRecord', 'RecordSave.gs:insertNew'],
    hint: '記録に書くときは RecordLife.mutate を通してください'
  },
  /** AI に送るときは、何を送るか（send:）を必ず書く（WS-C。spec 6.4.7） */
  sendDeclared: {
    enabled: true,    // WS-C：すべての呼び出しが send: を書く（Ai.gs の中は除く）
    label: 'Ai.chat・Ai.transcribe の send: の書き忘れ',
    files: /\.gs$/,
    calls: /\bAi\.(chat|transcribe)\(/g,
    exceptFiles: ['Ai.gs'],
    needs: /\bsend\s*:/,
    hint: 'Ai.chat(messages, { feature, send: … }) のように、送るもの（send）を書いてください'
  },
  /** 名前の置き換え（と戻し）は Ai.gs の中だけで行う（WS-C。spec 6.4.7。呼ぶ側は Mask.build で作って send.mask に渡すだけ） */
  maskOutsideAi: {
    enabled: true,
    label: 'Ai.gs の外の Mask.apply( / Mask.restore(',
    files: /\.gs$/,
    re: /\bMask\.(apply|restore|restoreDeep)\(/g,
    allow: [],
    exceptFiles: ['Ai.gs'],
    hint: '名前の置き換えは Ai.chat の中（Ai.gs）でだけ行います'
  },
  /** 画面には確認の生のデータ（approvals）を渡さない（WS-A。確認印は stamps で渡す） */
  rawApprovals: {
    enabled: true,    // WS-A：画面・印刷には確認の記録（メールアドレスつき）を送らない。確認印は rec.stamps（Approval.stamps）
    label: '画面の部品・印刷画面での .approvals',
    files: /\.html$/,
    re: /\.approvals\b/g,
    allow: [],
    hint: '確認印は Approval.stamps の結果（rec.stamps）を使ってください'
  },
  /** ドライブの共有はすべて Shares.grant を通す（spec 1.4） */
  exporterShare: {
    enabled: true,
    label: 'Exporter.share（共有は Shares.grant だけ）',
    files: /\.(gs|html)$/,
    re: /\bExporter\.share\b/g,
    allow: [],
    hint: '共有は Shares.grant(fileId, email, role, meta) を使ってください'
  }
};

/* ---------- JavaScript をざっくり読む（文字列・コメント・正規表現・テンプレートを見分ける） ---------- */
const KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', 'kw']);

/** → { code（文字列・コメント・正規表現の中身を空白にしたもの。長さと改行はそのまま）, regexes, strings } */
function lex(src) {
  const n = src.length;
  const code = src.split('');
  const regexes = [], strings = [];
  const blank = (a, b) => { for (let k = a; k < b; k++) if (code[k] !== '\n') code[k] = ' '; };
  const stack = [];
  let depth = 0, prev = '', i = 0;
  /** テンプレート文字列を読む（i は ` か、${…} を閉じる }）。→ 次の位置 */
  function template(at) {
    let j = at + 1;
    const start = j;
    while (j < n) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') { strings.push({ at: start, text: src.slice(start, j) }); blank(start, j); prev = 'str'; return j + 1; }
      if (src[j] === '$' && src[j + 1] === '{') {
        strings.push({ at: start, text: src.slice(start, j) });
        blank(start, j);
        stack.push(depth);
        depth++;
        prev = '{';
        return j + 2;
      }
      j++;
    }
    blank(start, n);
    return n;
  }
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? n : e; blank(i, end); i = end; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; blank(i, end); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
      strings.push({ at: i + 1, text: src.slice(i + 1, j) });
      blank(i + 1, j);
      i = j + 1; prev = 'str';
      continue;
    }
    if (c === '`') { i = template(i); continue; }
    if (c === '}') {
      depth--;
      if (stack.length && depth === stack[stack.length - 1]) { stack.pop(); i = template(i); continue; }
      prev = '}'; i++;
      continue;
    }
    if (c === '{') { depth++; prev = '{'; i++; continue; }
    if (c === '/') {
      if (REGEX_AFTER.has(prev)) {
        let j = i + 1, inClass = false;
        while (j < n && src[j] !== '\n') {
          const ch = src[j];
          if (ch === '\\') { j += 2; continue; }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) break;
          j++;
        }
        regexes.push({ at: i + 1, text: src.slice(i + 1, j) });
        blank(i + 1, j);
        let k = j + 1;
        while (k < n && /[a-z]/i.test(src[k])) k++;
        i = k; prev = 'regex';
        continue;
      }
      prev = '/'; i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      prev = KEYWORDS.has(src.slice(i, j)) ? 'kw' : 'word';
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) { let j = i; while (j < n && /[\w.]/.test(src[j])) j++; prev = 'num'; i = j; continue; }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { code: code.join(''), regexes, strings };
}

const lineAt = (text, pos) => text.slice(0, pos).split('\n').length;

/** 名前のある関数の範囲（function 名前( / 名前: function( / 名前 = function( ） */
function functionSpans(code) {
  const spans = [];
  const re = /\bfunction\b\s*([\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    let name = m[1];
    if (!name) {
      const mm = /([\w$]+)\s*[:=]\s*$/.exec(code.slice(Math.max(0, m.index - 80), m.index));
      if (mm) name = mm[1];
    }
    let i = re.lastIndex - 1, pd = 0;
    for (; i < code.length; i++) { if (code[i] === '(') pd++; else if (code[i] === ')') { pd--; if (pd === 0) break; } }
    const open = code.indexOf('{', i);
    if (open < 0) continue;
    let bd = 0, j = open;
    for (; j < code.length; j++) { if (code[j] === '{') bd++; else if (code[j] === '}') { bd--; if (bd === 0) break; } }
    spans.push({ name, start: open, end: j });
  }
  return spans;
}
function functionAt(spans, pos) {
  let best = null;
  spans.forEach(s => { if (s.name && s.start <= pos && pos <= s.end && (!best || s.start > best.start)) best = s; });
  return best ? best.name : '(top)';
}

/** クラスの本体で、メソッドでない「名前 =」「名前;」（クラスのフィールド） */
function classFields(code) {
  const out = [];
  const re = /\bclass\s+[\w$]+(?:\s+extends\s+[\w$.]+)?\s*\{/g;
  let m;
  while ((m = re.exec(code))) {
    let d = 0, atStart = true;
    for (let i = re.lastIndex - 1; i < code.length; i++) {
      const c = code[i];
      if (c === '{') { d++; atStart = d === 1; continue; }
      if (c === '}') { d--; if (d === 0) break; atStart = d === 1; continue; }
      if (d !== 1) continue;
      if (c === ';') { atStart = true; continue; }
      if (/\s/.test(c)) continue;
      if (atStart && /[A-Za-z_$#]/.test(c)) {
        const rest = code.slice(i, i + 120);
        const mm = /^(?:(?:static|get|set|async)\s+)*[#\w$]+\s*([=;(])/.exec(rest);
        if (mm && mm[1] !== '(' && !/^[#\w$]+\s*==/.test(rest.replace(/^(?:(?:static|get|set|async)\s+)*/, ''))) out.push(i);
      }
      atStart = false;
    }
  }
  return out;
}

/** 書き方の確かめ（1つのコードのかたまり。offset はファイルの中の位置） */
function syntaxProblems(file, whole, chunk, offset) {
  const out = [];
  const { code, regexes, strings } = lex(chunk);
  const at = (pos) => file + ':' + lineAt(whole, offset + pos);
  const each = (re, msg) => { let m; re.lastIndex = 0; while ((m = re.exec(code))) out.push(at(m.index) + ' ' + msg); };
  each(/\?\.(?!\d)/g, '「?.」（オプショナルチェーン）は使えません。古い iPad・Apps Script のひな形で動かないことがあります');
  each(/\?\?/g, '「??」は使えません（|| や三項演算子で書きます）');
  each(/\bcatch\s*\{/g, '「catch {」は使えません（catch (e) { と書きます）');
  each(/#[A-Za-z_$]/g, '「#名前」（クラスの非公開のフィールド）は使えません');
  classFields(code).forEach(p => out.push(at(p) + ' クラスのフィールド（メソッドの外の「名前 = …」）は使えません。constructor の中で this.名前 に入れます'));
  regexes.concat(strings).forEach(r => { if (/\(\?<[=!]/.test(r.text)) out.push(at(r.at) + ' 正規表現の後読み（(?<= / (?<!）は使えません（古い Safari で動きません）'); });
  return out;
}

/* ---------- 読みこむ順番（6） ---------- */
/** Apps Script のサービスの名前（関数の外で使ってよい。読みこむときは、何をしても自分を返す「まねたもの」を置く） */
const GAS_GLOBALS = ['SpreadsheetApp', 'PropertiesService', 'LockService', 'Session', 'Utilities', 'UrlFetchApp', 'DriveApp', 'DocumentApp',
  'Drive', 'MailApp', 'GmailApp', 'ScriptApp', 'HtmlService', 'ContentService', 'MimeType', 'CacheService', 'Logger', 'XmlService',
  'Charts', 'CalendarApp', 'FormApp', 'SlidesApp', 'Browser'];
function gasStub() {
  const p = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : p), apply: () => p, construct: () => p });
  return p;
}
function gasSandbox() {
  const quiet = () => {};
  const sb = { console: { log: quiet, info: quiet, warn: quiet, error: quiet } };
  GAS_GLOBALS.forEach(n => { sb[n] = gasStub(); });
  return sb;
}
/** エラーの行番号（その .gs の中の行） */
function errLine(e, f) {
  const m = new RegExp(f.replace(/\./g, '\\.') + ':(\\d+)').exec(String(e && e.stack || ''));
  return m ? ':' + m[1] : '';
}
function loadOrderProblems(read, gsFiles) {
  const out = [];
  const owners = {};
  const runIn = (ctx, f) => vm.runInContext(read(f), ctx, { filename: f, timeout: 5000 });
  gsFiles.forEach(f => {
    const sb = gasSandbox();
    const before = new Set(Object.keys(sb));
    try { runIn(vm.createContext(sb), f); } catch (e) {
      const m = e && e.name === 'ReferenceError' ? /^([\w$]+) is not defined/.exec(String(e.message)) : null;
      if (m) {
        out.push(f + errLine(e, f) + ' 関数の外で、ほかのファイルの名前「' + m[1] + '」を使っています。Apps Script は貼り付けた順にファイルを読みこむので、' +
          '順番によっては「' + m[1] + ' is not defined」で止まります。関数の中（呼ばれたとき）で使ってください');
      } else out.push(f + errLine(e, f) + ' このファイルだけで読みこむとエラーになります（' + String(e && e.message || e) + '）');
      return;
    }
    Object.keys(sb).filter(k => !before.has(k)).forEach(k => { (owners[k] = owners[k] || []).push(f); });
  });
  Object.keys(owners).sort().forEach(k => {
    if (owners[k].length > 1) out.push('同じ名前「' + k + '」を、2つ以上のファイル（' + owners[k].join('・') + '）で作っています。あとから読みこんだほうで上書きされ、貼り付けの順番で動きが変わります');
  });
  // すべてを1か所に、ふつうの順番と逆の順番で読みこむ（let・const の名前の重なりも、ここで見つかる）
  [['ふつうの順番', gsFiles], ['逆の順番', gsFiles.slice().reverse()]].forEach(([label, order]) => {
    const ctx = vm.createContext(gasSandbox());
    for (const f of order) {
      try { runIn(ctx, f); } catch (e) {
        out.push(f + errLine(e, f) + ' すべての .gs を' + label + 'で読みこむと、ここでエラーになります（' + String(e && e.message || e) + '）');
        break;
      }
    }
  });
  return out;
}

/* ---------- 部品・版・一覧 ---------- */
function readParts(utilSrc) {
  const m = /var APP_PARTS = \[([\s\S]*?)\];/.exec(utilSrc);
  if (!m) return null;
  const parts = [];
  const re = /\{\s*name:\s*'([^']+)'([^}]*)\}/g;
  let x;
  while ((x = re.exec(m[1]))) {
    const tags = (/tags:\s*\[([^\]]*)\]/.exec(x[2]) || [])[1] || '';
    parts.push({ name: x[1], tags: tags.split(',').map(s => s.trim().replace(/'/g, '')).filter(Boolean), mark: /mark:\s*true/.test(x[2]) });
  }
  return parts;
}

function run(opts) {
  opts = opts || {};
  const root = opts.root || path.join(__dirname, '..', '..');
  const src = opts.src || path.join(root, 'src');
  const readme = opts.readme || path.join(root, 'README.md');
  const read = f => fs.readFileSync(path.join(src, f), 'utf8');
  const files = fs.readdirSync(src).filter(f => /\.(gs|html)$/.test(f)).sort();
  const problems = [];
  const found = {};

  // 1. 書き方
  files.forEach(f => {
    const text = read(f);
    if (/\.gs$/.test(f)) { syntaxProblems(f, text, text, 0).forEach(p => problems.push(p)); return; }
    // html：<script> の中だけ（ひな形のタグ <?…?> は同じ長さの空白にしてから）
    const plain = text.replace(/<\?[\s\S]*?\?>/g, s => s.replace(/[^\n]/g, ' '));
    const re = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
    let m;
    while ((m = re.exec(plain))) syntaxProblems(f, text, m[1], m.index + m[0].indexOf(m[1])).forEach(p => problems.push(p));
  });

  // 2・3. 部品・版・一覧
  const util = read('Util.gs');
  const parts = readParts(util);
  const ver = (/var APP_VERSION = '([^']+)';/.exec(read('Config.gs')) || [])[1];
  if (!ver) problems.push('Config.gs: APP_VERSION が見つかりません');
  if (!parts) problems.push('Util.gs: APP_PARTS が見つかりません');
  const readmeText = fs.existsSync(readme) ? fs.readFileSync(readme, 'utf8') : '';
  (parts || []).forEach(p => {
    const f = p.name + '.html';
    if (files.indexOf(f) < 0) { problems.push(f + ': APP_PARTS にあるのにファイルがありません'); return; }
    const text = read(f);
    let i = text.indexOf('<?');
    if (i >= 0) problems.push(f + ':' + lineAt(text, i) + ' 「<」のすぐあとに「?」があります（Apps Script がひな形のタグとして読み、画面がこわれます。"<" + "?" のように分けて書きます）');
    const body = text.replace(/\s+$/, '');
    if (p.mark) {
      const marker = "(window.HOIKU_PARTS = window.HOIKU_PARTS || []).push('" + p.name + "'); (window.HOIKU_PV = window.HOIKU_PV || {})." + p.name + " = '" + ver + "';";
      if (!/<\/script>$/.test(body)) problems.push(f + ': 最後の行が </script> ではありません');
      const lines = body.split('\n');
      if (lines[lines.length - 2] !== marker) problems.push(f + ': 最後の </script> の前の行が、目印と版（' + ver + '）の行ではありません。\n    いまの行：' + lines[lines.length - 2] + '\n    ほしい行：' + marker);
      const count = text.split("push('" + p.name + "')").length - 1;
      if (count !== 1) problems.push(f + ': 目印（push(\'' + p.name + '\')）が ' + count + ' 個あります（1つだけにします）');
    } else {
      const tag = p.tags[p.tags.length - 1];
      if (tag && !new RegExp('</' + tag + '>$').test(body)) problems.push(f + ': 最後が </' + tag + '> ではありません');
    }
    if (readmeText && readmeText.indexOf(f) < 0) problems.push('README.md: 画面の部品 ' + f + ' がファイルの一覧にありません');
  });
  const index = read('index.html');
  const inc = [];
  index.replace(/include_\('([^']+)'\)/g, (s, n) => { inc.push(n); return s; });
  if (parts && JSON.stringify(inc) !== JSON.stringify(parts.map(p => p.name))) problems.push('index.html: 部品の読みこみ（' + inc.join(', ') + '）が APP_PARTS の順番と同じではありません');
  const codeGs = read('Code.gs');
  const listed = [];
  codeGs.replace(/\{\s*file:\s*'([^']+)'/g, (s, n) => { listed.push(n); return s; });
  const gsFiles = files.filter(f => /\.gs$/.test(f));
  gsFiles.forEach(f => {
    const n = f.replace(/\.gs$/, '');
    if (listed.indexOf(n) < 0) problems.push('Code.gs: ' + f + ' がファイルの点検の一覧（GS_FILES）にありません');
    if (readmeText && readmeText.indexOf(f) < 0) problems.push('README.md: ' + f + ' がファイルの一覧にありません');
    // 5. 最後の行は、そのファイルの版
    const text = read(f);
    const want = "var GS_V_" + n + " = '" + ver + "';";
    const lines = text.replace(/\s+$/, '').split('\n');
    if (lines[lines.length - 1] !== want) {
      problems.push(f + ': 最後の行が、このファイルの版の行ではありません。\n    いまの行：' + lines[lines.length - 1] + '\n    ほしい行：' + want);
    }
    const decl = (text.match(/\bvar GS_V_[\w$]+/g) || []);
    if (decl.length !== 1) problems.push(f + ': 版の行（var GS_V_…）が ' + decl.length + ' 個あります（最後の行に1つだけ）');
  });
  // GS_FILES の v は、そのファイルの版の名前を見ているか（写しまちがいを見つける）
  codeGs.split('\n').forEach(line => {
    const m = /^\s*\{\s*file:\s*'([^']+)'/.exec(line);
    if (m && line.indexOf('typeof GS_V_' + m[1] + " === 'undefined' ? '' : GS_V_" + m[1] + ';') < 0) {
      problems.push('Code.gs: GS_FILES の ' + m[1] + ' の v が、GS_V_' + m[1] + ' を返していません');
    }
  });
  listed.forEach(n => { if (gsFiles.indexOf(n + '.gs') < 0) problems.push('Code.gs: GS_FILES にある ' + n + '.gs が、ありません'); });

  // 6. 読みこむ順番
  loadOrderProblems(read, gsFiles).forEach(p => problems.push(p));

  // 4. 決まった場所だけで行う処理
  Object.keys(GUARDS).forEach(key => {
    const gd = GUARDS[key];
    const hits = {};
    files.filter(f => gd.files.test(f) && (gd.exceptFiles || []).indexOf(f) < 0).forEach(f => {
      const text = read(f);
      // code：コメント・文字列の中を空白にしたもの（コメントの中の Mask.apply( などは数えない）。探すのは元の文字で、コードの位置だけ
      const code = /\.html$/.test(f)
        ? text.replace(/<\?[\s\S]*?\?>/g, s => s.replace(/[^\n]/g, ' ')).replace(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi, (all, js) => all.replace(js, lex(js).code))
        : lex(text).code;
      const isCode = (pos) => code[pos] === text[pos] && code[pos] !== ' ';
      const spans = functionSpans(code);
      if (gd.calls) {
        let m;
        gd.calls.lastIndex = 0;
        while ((m = gd.calls.exec(code))) {
          let i = gd.calls.lastIndex - 1, pd = 0;
          for (; i < code.length; i++) { if (code[i] === '(') pd++; else if (code[i] === ')') { pd--; if (pd === 0) break; } }
          if (!gd.needs.test(text.slice(gd.calls.lastIndex, i))) {
            const k = f + ':' + functionAt(spans, m.index);
            (hits[k] = hits[k] || []).push(lineAt(text, m.index));
          }
        }
        return;
      }
      let m;
      gd.re.lastIndex = 0;
      while ((m = gd.re.exec(text))) {
        if (!isCode(m.index)) continue;
        const k = f + ':' + functionAt(spans, m.index);
        (hits[k] = hits[k] || []).push(lineAt(text, m.index));
      }
    });
    found[key] = Object.keys(hits).sort();
    if (!gd.enabled) return;
    const allow = gd.allow || [];
    Object.keys(hits).sort().forEach(k => {
      if (allow.indexOf(k) < 0) problems.push(gd.label + '：決まった場所の外です → ' + k + '（' + hits[k].join(', ') + '行目）\n    ' + gd.hint);
    });
    allow.forEach(k => { if (!hits[k]) problems.push(gd.label + '：一覧（dev/tools/static-checks.js の GUARDS.' + key + '.allow）にある ' + k + ' が、もうありません。一覧から消してください'); });
  });

  return { ok: problems.length === 0, problems, found, files: files.length };
}

module.exports = { run, lex, functionSpans, functionAt, loadOrderProblems, GUARDS };

if (require.main === module) {
  const args = process.argv.slice(2);
  const srcArg = args.indexOf('--src') >= 0 ? args[args.indexOf('--src') + 1] : null;
  const r = run(srcArg ? { src: path.resolve(srcArg) } : {});
  if (args.indexOf('--list') >= 0) {
    Object.keys(r.found).forEach(k => console.log(k + (GUARDS[k].enabled ? '' : '（まだ使っていない）') + ':\n  ' + JSON.stringify(r.found[k])));
  }
  if (r.ok) console.log('静的な確かめ：問題なし（' + r.files + ' ファイル）');
  else {
    console.log('静的な確かめ：' + r.problems.length + ' 件の問題');
    r.problems.forEach(p => console.log('✗ ' + p));
    process.exitCode = 1;
  }
}
