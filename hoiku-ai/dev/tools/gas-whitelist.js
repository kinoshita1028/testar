/**
 * 開発用：本物の Apps Script にあるメソッドの一覧（dev/gas-api.json）を
 * @types/google-apps-script の型定義から作り直す道具。
 * モック（dev/gas-mock.js）は、この一覧にないメソッドを呼ぶとエラーにします。
 *
 *   （作業用のフォルダで）npm install @types/google-apps-script
 *   node dev/tools/gas-whitelist.js <そのフォルダ>/node_modules/@types/google-apps-script
 */
'use strict';
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir || !fs.existsSync(path.join(dir, 'index.d.ts'))) {
  console.error('使い方: node dev/tools/gas-whitelist.js <@types/google-apps-script のフォルダ>');
  process.exit(1);
}

/** 型定義ファイルから interface ごとのメソッド名・プロパティ名を集める */
function parse(file) {
  const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const out = {};
  const re = /interface\s+(\w+)(?:\s+extends\s+([\w.,\s]+?))?\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    const ext = (m[2] || '').split(',').map(s => s.trim().split('.').pop()).filter(Boolean);
    let i = re.lastIndex, brace = 1, paren = 0, stmtStart = true;
    const methods = new Set(), props = new Set();
    while (i < src.length && brace > 0) {
      const c = src[i];
      if (c === '{') brace++;
      else if (c === '}') { brace--; if (brace === 1) stmtStart = true; }
      else if (c === '(') paren++;
      else if (c === ')') paren--;
      else if (brace === 1 && paren === 0 && c === ';') stmtStart = true;
      else if (brace === 1 && paren === 0 && stmtStart && /[A-Za-z_$]/.test(c)) {
        const id = /^[\w$]+/.exec(src.slice(i))[0];
        const rest = src.slice(i + id.length).replace(/^\s*\??\s*/, '');
        if (rest[0] === '(' || rest[0] === '<') methods.add(id);
        else if (rest[0] === ':') props.add(id);
        stmtStart = false;
        i += id.length;
        continue;
      }
      i++;
    }
    const prev = out[name];
    out[name] = {
      ext: ext.concat(prev ? prev.ext : []),
      methods: [...methods].concat(prev ? prev.methods : []),
      props: [...props].concat(prev ? prev.props : [])
    };
    re.lastIndex = i;
  }
  return out;
}

function resolve(table, name, seen) {
  seen = seen || new Set();
  const it = table[name];
  if (!it || seen.has(name)) return { methods: [], props: [] };
  seen.add(name);
  const methods = new Set(it.methods), props = new Set(it.props);
  it.ext.forEach(e => { const r = resolve(table, e, seen); r.methods.forEach(x => methods.add(x)); r.props.forEach(x => props.add(x)); });
  return { methods: [...methods].sort(), props: [...props].sort() };
}

function pick(file, names) {
  const t = parse(path.join(dir, file));
  const o = {};
  names.forEach(n => { if (!t[n]) throw new Error(n + ' が ' + file + ' にありません'); o[n] = resolve(t, n); });
  return o;
}

/** enum の値（DocumentApp.HorizontalAlignment.CENTER など） */
function enums(file, names) {
  const src = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const o = {};
  names.forEach(n => {
    const m = new RegExp('enum\\s+' + n + '\\s*\\{([^}]*)\\}').exec(src);
    if (!m) throw new Error('enum ' + n + ' が ' + file + ' にありません');
    o[n] = m[1].split(',').map(s => s.trim().split(/\s|=/)[0]).filter(Boolean);
  });
  return o;
}

const api = {
  _source: '@types/google-apps-script ' + JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version,
  DocumentEnums: enums('google-apps-script.document.d.ts', ['HorizontalAlignment', 'ParagraphHeading', 'VerticalAlignment', 'TextAlignment', 'ElementType']),
  DriveEnums: enums('google-apps-script.drive.d.ts', ['Access', 'Permission']),
  MimeType: parse(path.join(dir, 'google-apps-script.base.d.ts')).MimeType.props.sort(),
  Document: pick('google-apps-script.document.d.ts', ['DocumentApp', 'Document', 'Body', 'Paragraph', 'ListItem', 'Table', 'TableRow', 'TableCell', 'Text', 'HorizontalRule', 'PageBreak', 'HeaderSection', 'FooterSection']),
  Drive: pick('google-apps-script.drive.d.ts', ['DriveApp', 'File', 'Folder', 'FileIterator', 'FolderIterator']),
  Base: pick('google-apps-script.base.d.ts', ['Blob', 'Session', 'User', 'Ui', 'Menu', 'PromptResponse']),
  BaseEnums: enums('google-apps-script.base.d.ts', ['Button', 'ButtonSet']),
  Utilities: pick('google-apps-script.utilities.d.ts', ['Utilities']),
  // v6 の土台（spec 6.1）：ロック・メール・トリガー・キャッシュ・プロパティもモックを「きびしく」する
  Lock: pick('google-apps-script.lock.d.ts', ['LockService', 'Lock']),
  Mail: pick('google-apps-script.mail.d.ts', ['MailApp']),
  Cache: pick('google-apps-script.cache.d.ts', ['CacheService', 'Cache']),
  Script: pick('google-apps-script.script.d.ts', ['ScriptApp', 'Trigger', 'TriggerBuilder', 'ClockTriggerBuilder', 'Service', 'AuthorizationInfo']),
  ScriptEnums: enums('google-apps-script.script.d.ts', ['AuthMode', 'AuthorizationStatus', 'EventType', 'TriggerSource', 'InstallationSource']),
  Properties: pick('google-apps-script.properties.d.ts', ['PropertiesService', 'Properties']),
  // computeDigest・computeHmacSha256Signature の引数（Utilities.DigestAlgorithm.SHA_256・Utilities.Charset.UTF_8 など）
  UtilitiesEnums: enums('google-apps-script.utilities.d.ts', ['Charset', 'DigestAlgorithm', 'MacAlgorithm']),
  DriveV3: pick('apis/drive_v3.d.ts', ['FilesCollection', 'PermissionsCollection'])
};
const outFile = path.join(__dirname, '..', 'gas-api.json');
fs.writeFileSync(outFile, JSON.stringify(api) + '\n');
console.log('書き出しました:', outFile);
