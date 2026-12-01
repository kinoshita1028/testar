/**
 * アプリの版を上げる道具
 *   node dev/tools/bump-version.js 6.0.1             … src の Config.gs の APP_VERSION と、画面の部品の最後の行の版をそろえる
 *   node dev/tools/bump-version.js 6.0.1 --src <dir> … ほかのフォルダで（テスト用）
 *
 * 部品の最後の行は、目印と版が1行に入っています：
 *   (window.HOIKU_PARTS = window.HOIKU_PARTS || []).push('js_core'); (window.HOIKU_PV = window.HOIKU_PV || {}).js_core = '6.0.0';
 * 版がアプリとちがう部品があると、開いたときに管理者へ「同じ版にそろえて」と知らせます（Parts の確かめ）。
 * サーバーのファイル（.gs）の最後の行は、そのファイルの版です：
 *   var GS_V_Records = '6.0.0';
 * 版がそろっていない .gs があると、開く前に画面でそのファイルを名指しします（Code.gs の GS_FILES・missingGsFiles_）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

function partsOf(utilSrc) {
  const m = /var APP_PARTS = \[([\s\S]*?)\];/.exec(utilSrc);
  if (!m) throw new Error('Util.gs に APP_PARTS が見つかりません');
  const out = [];
  const re = /\{\s*name:\s*'([^']+)'([^}]*)\}/g;
  let x;
  while ((x = re.exec(m[1]))) if (/mark:\s*true/.test(x[2])) out.push(x[1]);
  return out;
}

/** → { from, to, files: [変えたファイル] } */
function bump(version, opts) {
  opts = opts || {};
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(String(version || ''))) throw new Error('版は 6.0.1 のように書いてください: ' + version);
  const src = opts.src || path.join(__dirname, '..', '..', 'src');
  const file = (n) => path.join(src, n);
  const config = fs.readFileSync(file('Config.gs'), 'utf8');
  const cur = /var APP_VERSION = '([^']+)';/.exec(config);
  if (!cur) throw new Error('Config.gs に APP_VERSION が見つかりません');
  const changed = [];
  const next = config.replace(/var APP_VERSION = '[^']+';/, "var APP_VERSION = '" + version + "';");
  if (next !== config) { fs.writeFileSync(file('Config.gs'), next); changed.push('Config.gs'); }
  partsOf(fs.readFileSync(file('Util.gs'), 'utf8')).forEach(name => {
    const p = file(name + '.html');
    const text = fs.readFileSync(p, 'utf8');
    const re = new RegExp("(\\(window\\.HOIKU_PARTS = window\\.HOIKU_PARTS \\|\\| \\[\\]\\)\\.push\\('" + name + "'\\);)(?: \\(window\\.HOIKU_PV = window\\.HOIKU_PV \\|\\| \\{\\}\\)\\." + name + " = '[^']*';)?[ \\t]*(\\r?\\n)", 'g');
    let n = 0;
    const out = text.replace(re, (all, mark, nl) => { n++; return mark + ' (window.HOIKU_PV = window.HOIKU_PV || {}).' + name + " = '" + version + "';" + nl; });
    if (n !== 1) throw new Error(name + '.html の最後の行の目印が ' + n + ' 個あります（1つにしてから版を上げてください）');
    if (out !== text) { fs.writeFileSync(p, out); changed.push(name + '.html'); }
  });
  // サーバーのファイル（.gs）の版の行
  fs.readdirSync(src).filter(f => /\.gs$/.test(f)).sort().forEach(f => {
    const name = f.replace(/\.gs$/, '');
    const p = file(f);
    const text = fs.readFileSync(p, 'utf8');
    const re = new RegExp("^var GS_V_" + name + " = '[^']*';", 'gm');
    let n = 0;
    const out = text.replace(re, () => { n++; return "var GS_V_" + name + " = '" + version + "';"; });
    if (n !== 1) throw new Error(f + ' の版の行（var GS_V_' + name + " = '…';）が " + n + ' 個あります（最後の行に1つだけにしてから版を上げてください）');
    if (out !== text) { fs.writeFileSync(p, out); if (changed.indexOf(f) < 0) changed.push(f); }
  });
  return { from: cur[1], to: String(version), files: changed };
}

module.exports = { bump };

if (require.main === module) {
  const args = process.argv.slice(2);
  const srcArg = args.indexOf('--src') >= 0 ? args[args.indexOf('--src') + 1] : null;
  const ver = args.filter((a, i) => a !== '--src' && args[i - 1] !== '--src')[0];
  try {
    const r = bump(ver, srcArg ? { src: path.resolve(srcArg) } : {});
    console.log('版を ' + r.from + ' から ' + r.to + ' にしました（' + r.files.length + ' ファイル：' + r.files.join(', ') + '）');
  } catch (e) {
    console.error('✗ ' + e.message);
    process.exitCode = 1;
  }
}
