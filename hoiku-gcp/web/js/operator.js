// 運営者画面（/operator）。法人の画面（main.js）とは別のファイル・別のセッション。
// ここから呼ぶのは /operator/api だけ（相談の本文・書類・資料を読む口は、サーバーにも無い）。
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const root = $('#op');
const S = { me: null, tab: 'orgs', orgs: [] };

class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
async function api(path, opts = {}) {
  const init = { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { 'x-hoiku': '1' }, credentials: 'same-origin' };
  if (opts.body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  let res; try { res = await fetch('/operator/api' + path, init); } catch { throw new ApiError(0, 'NETWORK', 'つながりませんでした。少し待ってから、もう一度ためしてください。'); }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && S.me) { S.me = null; loginView('時間がたったので、ログアウトしました。もう一度ログインしてください。'); }
    throw new ApiError(res.status, d.error?.code ?? 'ERROR', d.error?.message ?? 'うまくいきませんでした。');
  }
  return d;
}
let toastTimer = 0;
function toast(text, bad = false) { const t = $('#op-toast'); t.textContent = text; t.classList.toggle('bad', bad); t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000); }
const fail = (e) => { if (!(e instanceof ApiError && e.status === 401)) toast(e?.message || 'うまくいきませんでした。', true); };
const num = (v) => Number(v ?? 0).toLocaleString('ja-JP');
const money = (v, cur) => `${Number(v ?? 0).toLocaleString('ja-JP', { maximumFractionDigits: Number(v) !== 0 && Math.abs(Number(v)) < 1 ? 4 : 2 })}${cur ? ' ' + esc(cur) : ''}`;
const when = (ts) => { const d = new Date(ts); return isNaN(d) ? '' : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const day = (ts) => { const d = new Date(ts); return isNaN(d) ? '' : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };

/** 小さな窓（dialog）。中の「やめる」か外で閉じる */
function dialog(html) {
  const d = document.createElement('dialog'); d.className = 'op-dialog'; d.innerHTML = html; document.body.append(d);
  d.addEventListener('close', () => d.remove());
  $$('[data-close]', d).forEach((b) => { b.onclick = () => d.close(); });
  d.showModal(); return d;
}
/** 1 回だけ見せるパスワードの窓 */
function showSecret(title, loginId, pw, note) {
  dialog(`<h2>${esc(title)}</h2><p class="op-note">代表管理者のログインID：<b>${esc(loginId)}</b></p><p><span class="op-secret" id="pw">${esc(pw)}</span></p>
    <p class="op-note">${esc(note)}<br>この画面を閉じると、もう表示できません。安全な方法で法人の方へ伝えてください。</p><div class="btn-row end"><button class="btn btn-primary" data-close>控えたので閉じる</button></div>`);
}

/* ================= ログイン ================= */
const LOGIN_ERR = { denied: 'この Google アカウントは、運営者として登録されていません。', state: 'ログインの手続きが途中で切れました。もう一度ためしてください。', cancel: 'ログインをやめました。', failed: 'Google で確かめられませんでした。もう一度ためしてください。' };
async function loginView(message = '') {
  const o = await api('/login/options').catch(() => ({ google: false, dev: false }));
  const e = new URLSearchParams(location.search).get('e'); if (e) history.replaceState({}, '', '/operator' + location.hash);
  const err = message || LOGIN_ERR[e] || '';
  root.innerHTML = `<div class="op-panel op-login"><h1 style="font-size:20px;margin:0 0 10px">ほいくAI 運営者画面</h1>
    <p class="op-note">サービスを運営する人のための画面です。法人の方は、<a href="/">ふつうの入口</a>から入ってください。</p>
    ${err ? `<p class="op-err" role="alert">${esc(err)}</p>` : ''}
    ${o.google ? `<a class="btn btn-primary btn-block" href="/operator/api/login/start">Google でログイン</a>` : `<p class="op-note">Google でのログインは、まだ設定されていません（環境変数 OPERATOR_EMAILS と、ログイン用の鍵が要ります）。</p>`}
    ${o.dev ? `<form id="dev" style="margin-top:18px"><p class="op-note"><span class="op-badge warn">手元の確認用</span> 仮の入口です。本番では出ません。</p><div class="op-row"><div class="field"><label for="dev-mail">メールアドレス</label><input class="input" id="dev-mail" type="email" autocomplete="off" placeholder="空なら、登録されている最初のアドレス"></div><button class="btn">仮の入口から入る</button></div></form>` : ''}</div>`;
  const f = $('#dev'); if (f) f.onsubmit = async (ev) => { ev.preventDefault(); try { await api('/login/dev', { body: { email: $('#dev-mail').value.trim() } }); await boot(); } catch (er) { fail(er); } };
}

/* ================= 枠 ================= */
const TABS = [['orgs', '法人'], ['usage', '利用量と原価'], ['prices', '単価表'], ['models', 'モデルの設定'], ['log', '操作の記録']];
function shell() {
  root.innerHTML = `<header class="op-head"><h1>ほいくAI 運営者画面 ${S.me.dev ? '<span class="op-badge warn">手元の確認用</span>' : ''}</h1><span class="who">${esc(S.me.email)}</span><button class="btn btn-sm" id="logout">ログアウト</button></header>
    <nav class="tabs" aria-label="メニュー">${TABS.map(([k, l]) => `<button data-t="${k}">${l}</button>`).join('')}</nav><main id="view"></main>`;
  $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }).catch(() => {}); S.me = null; loginView('ログアウトしました。'); };
  $$('.tabs button').forEach((b) => { b.onclick = () => { location.hash = b.dataset.t; }; });
}
async function show() {
  if (!S.me) return;
  const t = location.hash.slice(1); S.tab = TABS.some(([k]) => k === t) ? t : 'orgs';
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === S.tab));
  const view = $('#view'); view.innerHTML = '<p class="op-note">よみこみ中…</p>';
  try { await ({ orgs: orgsView, usage: usageView, prices: pricesView, models: modelsView, log: logView })[S.tab](view); } catch (e) { view.innerHTML = `<p class="op-err">${esc(e?.message || 'うまくいきませんでした。')}</p>`; }
}
addEventListener('hashchange', show);
async function boot() {
  const o = await api('/login/options').catch(() => null);
  if (o && o.hasSession === false) { S.me = null; return loginView(); }   // まだ入っていないときは、/me を聞かない（401 の記録を出さない）
  try { S.me = await api('/me'); } catch { S.me = null; return loginView(); }
  shell(); await show();
}

/* ================= 法人 ================= */
async function orgsView(view) {
  S.orgs = (await api('/orgs')).orgs;
  view.innerHTML = `<p class="op-note">法人の一覧です。ここからは、相談の中身・書類・資料は見えません（見るための仕組みがありません）。</p>
    <div class="btn-row" style="margin-bottom:14px"><button class="btn btn-primary" id="new-org">法人を作る</button></div>
    ${S.orgs.length ? `<div class="op-orgs">${S.orgs.map((o, i) => `<section class="op-org ${o.stoppedAt ? 'stopped' : ''}">
      <h3>${esc(o.name)} ${o.stoppedAt ? '<span class="op-badge warn">停止中</span>' : ''}</h3><div class="code">法人コード：${esc(o.code)}／作った日：${day(o.createdAt)}</div>
      <dl><dt>園</dt><dd>${o.nurseries}</dd><dt>アカウント</dt><dd>${o.accounts}（うち上位モデル ${o.premiumAccounts}）</dd><dt>この 30 日</dt><dd>${num(o.calls30)} 回／原価 ${money(o.cost30, o.currency30)}</dd>
        <dt>標準モデル</dt><dd>${o.ai.chat ? esc(o.ai.chat) : '全体の設定のまま'}</dd><dt>上位モデル</dt><dd>${o.ai.premiumAllowed ? '使える' : '使えない'}</dd><dt>画像の月の上限</dt><dd>${o.ai.imageMonthlyLimit == null ? '上限なし' : o.ai.imageMonthlyLimit + ' 枚'}</dd><dt>原価を本部に</dt><dd>${o.ai.showCost ? '見せる' : '見せない（回数だけ）'}</dd></dl>
      <div class="btn-row"><button class="btn btn-sm" data-edit="${i}">設定</button><button class="btn btn-sm" data-stop="${i}">${o.stoppedAt ? '再開する' : '停止する'}</button><button class="btn btn-sm" data-reset="${i}">代表管理者のパスワードを出し直す</button></div></section>`).join('')}</div>`
      : '<p class="op-note">まだ法人がありません。「法人を作る」から始めてください。</p>'}`;
  $('#new-org').onclick = () => {
    const d = dialog(`<h2>法人を作る</h2><form id="f"><div class="field"><label for="o-name">法人の名前</label><input class="input" id="o-name" required maxlength="60"></div>
      <div class="field"><label for="o-code">法人コード <span class="hint">半角の英数字と -（3〜30 文字）。ログインのときに使います</span></label><input class="input" id="o-code" required pattern="[a-z0-9\\-]{3,30}" autocapitalize="off" placeholder="例：sakura-kai"></div>
      <div class="field"><label for="o-login">代表管理者のログインID</label><input class="input" id="o-login" value="rijicho" autocapitalize="off"></div>
      <div class="field"><label for="o-owner">代表管理者の名前 <span class="hint">あとで本人が直せます</span></label><input class="input" id="o-owner" maxlength="40" placeholder="代表管理者"></div>
      <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">作る</button></div></form>`);
    $('#f', d).onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const r = await api('/orgs', { body: { name: $('#o-name', d).value, code: $('#o-code', d).value, ownerLogin: $('#o-login', d).value, ownerName: $('#o-owner', d).value } });
        d.close(); await show(); showSecret(`「${r.org.name}」を作りました`, r.owner.loginId, r.owner.initialPassword, '上が初期パスワードです。最初のログインで、本人が新しいパスワードに変えます。');
      } catch (er) { fail(er); }
    };
  };
  $$('[data-edit]', view).forEach((b) => { b.onclick = () => editOrg(S.orgs[+b.dataset.edit]); });
  $$('[data-stop]', view).forEach((b) => {
    b.onclick = () => {
      const o = S.orgs[+b.dataset.stop]; const stop = !o.stoppedAt;
      const d = dialog(`<h2>「${esc(o.name)}」を${stop ? '停止' : '再開'}しますか</h2><p class="op-note">${stop ? '停止すると、この法人の人は全員ログインできなくなります（使っている人は、その場でログアウトになります）。データは消えません。あとで再開できます。' : '再開すると、この法人の人が また ログインできるようになります。'}</p>
        <div class="btn-row end"><button class="btn" data-close>やめる</button><button class="btn btn-primary" id="go">${stop ? '停止する' : '再開する'}</button></div>`);
      $('#go', d).onclick = async () => { try { await api(`/orgs/${o.id}`, { method: 'PUT', body: { stopped: stop } }); d.close(); toast(stop ? '停止しました' : '再開しました'); await show(); } catch (er) { fail(er); } };
    };
  });
  $$('[data-reset]', view).forEach((b) => {
    b.onclick = () => {
      const o = S.orgs[+b.dataset.reset];
      const d = dialog(`<h2>代表管理者のパスワードを出し直しますか</h2><p class="op-note">「${esc(o.name)}」の代表管理者（ログインID：${esc(o.ownerLogin ?? '')}）に、新しい初期パスワードを出します。いまのパスワードは使えなくなり、ログイン中の端末は切れます。法人の「相談履歴を読める権限」は全員から外れ、本部の人のホームに知らせが出ます。<b>新しいパスワードは、代表管理者 本人にだけ渡してください（運営者は、これで法人に入ってはいけません）。</b></p>
        <div class="btn-row end"><button class="btn" data-close>やめる</button><button class="btn btn-primary" id="go">出し直す</button></div>`);
      $('#go', d).onclick = async () => { try { const r = await api(`/orgs/${o.id}/owner-reset`, { method: 'POST' }); d.close(); showSecret('新しい初期パスワード', r.owner.loginId, r.owner.initialPassword, '次のログインで、本人が新しいパスワードに変えます。'); } catch (er) { fail(er); } };
    };
  });
}
function editOrg(o) {
  const d = dialog(`<h2>「${esc(o.name)}」の設定</h2><form id="f">
    <div class="field"><label for="e-name">法人の名前</label><input class="input" id="e-name" maxlength="60" value="${esc(o.name)}"></div>
    <div class="field"><label for="e-chat">標準モデル <span class="hint">空なら、全体の設定のまま。例：gemini:モデルの名前</span></label><input class="input" id="e-chat" maxlength="80" autocapitalize="off" value="${esc(o.ai.chat)}"></div>
    <label class="op-check"><input type="checkbox" id="e-prem" ${o.ai.premiumAllowed ? 'checked' : ''}><span>上位モデルを使えるようにする<br><span class="hint">使えるのは、本部が指定したアカウントだけです。外すと、指定があっても標準モデルになります。</span></span></label>
    <div class="field"><label for="e-img">画像生成の月の上限（枚） <span class="hint">空なら上限なし</span></label><input class="input" id="e-img" inputmode="numeric" value="${o.ai.imageMonthlyLimit ?? ''}"></div>
    <label class="op-check"><input type="checkbox" id="e-cost" ${o.ai.showCost ? 'checked' : ''}><span>本部の「利用のようす」に、原価の目安も出す<br><span class="hint">外しているときは、回数だけが出ます。</span></span></label>
    <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">保存する</button></div></form>`);
  $('#f', d).onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api(`/orgs/${o.id}`, { method: 'PUT', body: { name: $('#e-name', d).value, ai: { chat: $('#e-chat', d).value.trim(), premiumAllowed: $('#e-prem', d).checked, imageMonthlyLimit: $('#e-img', d).value.trim() === '' ? null : Number($('#e-img', d).value), showCost: $('#e-cost', d).checked } } });
      d.close(); toast('保存しました'); await show();
    } catch (er) { fail(er); }
  };
}

/* ================= 利用量と原価 ================= */
const GROUPS = [['org', '法人ごと'], ['nursery', '園ごと'], ['user', 'アカウントごと'], ['feature', '機能ごと'], ['model', 'モデルごと'], ['day', '日ごと']];
const FEATURE = { consult: '相談', consult_terms: '相談（資料さがしの言葉づくり）', docs_draft: '書類の下書き', docs_ask: '書類（足りない項目の確かめ）', docs_layout: '書類（書式の案づくり）', materials: '資料の読み取り', materials_sync: '資料の読み取り（取り込み）', setup: 'はじめの設定（AI の確かめ）', shift_draft: 'シフトの案づくり', image: '画像' };
const usageState = { from: '', to: '', group: 'org', orgId: '' };
/** 日ごとの棒グラフ（1 つの図に 1 つの数。回数と原価は目盛りがちがうので、図を分ける） */
function barChart(title, days, pick, fmt, cls) {
  const W = 520, H = 170, L = 46, R = 8, T = 10, B = 24; const max = Math.max(...days.map(pick), 0);
  if (!days.length || max <= 0) return `<div class="op-chart"><h3>${esc(title)}</h3><p class="op-note">この期間の記録は ありません。</p></div>`;
  const nice = (v) => { const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
  const top = nice(max); const iw = W - L - R, ih = H - T - B; const step = iw / days.length; const bw = Math.max(1, Math.min(24, step - 2));
  const y = (v) => T + ih - (v / top) * ih;
  const ticks = [0, top / 2, top];
  const lab = (d) => `${+d.key.slice(5, 7)}/${+d.key.slice(8, 10)}`;
  const every = Math.ceil(days.length / 7);
  return `<div class="op-chart"><h3>${esc(title)}</h3><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}（下の表で「日ごと」を選ぶと、数字で見られます）">
    ${ticks.map((v) => `<line class="${v ? 'grid' : 'axis'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`).join('')}
    ${days.map((d, i) => { const v = pick(d); const x = L + i * step + (step - bw) / 2; const h = Math.max(v > 0 ? 1.5 : 0, T + ih - y(v)); const r = Math.min(4, bw / 2, h);
      return `<rect class="hit" x="${L + i * step}" y="${T}" width="${step}" height="${ih}" data-tip="${esc(`${lab(d)}：${fmt(v)}`)}"/><path class="bar ${cls}" d="M${x},${T + ih} v${-(h - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${h - r} z"/>${i % every === 0 ? `<text class="tick" x="${L + i * step + step / 2}" y="${H - 6}" text-anchor="middle">${lab(d)}</text>` : ''}`; }).join('')}
  </svg></div>`;
}
/** 期間の日を うめる（記録のない日は 0） */
function fillDays(from, to, daily) {
  const map = new Map(daily.map((d) => [d.key, d])); const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z') && out.length < 400; t += 86400000) { const k = new Date(t).toISOString().slice(0, 10); out.push(map.get(k) ?? { key: k, calls: 0, cost: 0 }); }
  return out;
}
async function usageView(view) {
  if (!S.orgs.length) S.orgs = (await api('/orgs')).orgs;
  const qs = () => new URLSearchParams(Object.entries(usageState).filter(([, v]) => v)).toString();
  const d = await api('/usage?' + qs()); Object.assign(usageState, { from: d.from, to: d.to, group: d.group });
  const t = d.total; const mixed = t.currencies > 1;
  const label = (r) => (d.group === 'feature' ? FEATURE[r.label] ?? r.label : r.label);
  const sub = (r) => (d.group === 'model' ? (r.sub === 'premium' ? '上位' : '標準') : r.sub);
  const row = (r, total = false) => `<tr class="${total ? 'total' : ''}"><td>${esc(total ? '合計' : label(r))}${!total && sub(r) ? `<span class="sub">${esc(sub(r))}</span>` : ''}</td><td class="num">${num(r.calls)}</td><td class="num">${num(r.errors)}</td><td class="num">${num(r.tokensIn)}</td><td class="num">${num(r.tokensOut)}</td><td class="num">${num(r.images)}</td><td class="num">${(r.avgMs / 1000).toFixed(1)} 秒</td><td class="num">${money(r.cost, r.currencies > 1 ? '' : r.currency)}${r.unpriced ? `<span class="sub">単価なし ${num(r.unpriced)} 回</span>` : ''}</td></tr>`;
  const days = fillDays(d.from, d.to, d.daily);
  view.innerHTML = `<div class="op-panel"><form id="uf" class="op-row">
      <div class="field narrow"><label for="u-from">いつから</label><input class="input" type="date" id="u-from" value="${d.from}"></div>
      <div class="field narrow"><label for="u-to">いつまで</label><input class="input" type="date" id="u-to" value="${d.to}"></div>
      <div class="field"><label for="u-org">法人</label><select class="input" id="u-org"><option value="">すべての法人</option>${S.orgs.map((o) => `<option value="${o.id}" ${o.id === usageState.orgId ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="u-group">まとめ方</label><select class="input" id="u-group">${GROUPS.map(([k, l]) => `<option value="${k}" ${k === d.group ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <button class="btn btn-primary">見る</button><a class="btn" id="csv" href="/operator/api/usage.csv?${esc(qs())}">CSV で保存</a></form></div>
    <div class="op-tiles"><div class="op-tile"><div class="k">回数</div><div class="v">${num(t.calls)}</div></div><div class="op-tile"><div class="k">エラー</div><div class="v">${num(t.errors)}</div></div>
      <div class="op-tile"><div class="k">入力トークン</div><div class="v">${num(t.tokensIn)}</div></div><div class="op-tile"><div class="k">出力トークン</div><div class="v">${num(t.tokensOut)}</div></div>
      <div class="op-tile"><div class="k">平均の時間</div><div class="v">${(t.avgMs / 1000).toFixed(1)} <small>秒</small></div></div><div class="op-tile"><div class="k">原価</div><div class="v">${money(t.cost, mixed ? '' : t.currency)}</div></div></div>
    ${mixed ? '<p class="op-err">通貨のちがう単価が混ざっています。原価の合計は目安になりません（単価表の通貨をそろえてください）。</p>' : ''}
    ${t.unpriced ? `<p class="op-note"><span class="op-badge warn">単価なし ${num(t.unpriced)} 回</span> 単価表に無いモデルの記録は、原価に入っていません。「単価表」で単価を足してから、<button class="linklike" id="recost">単価なしの記録に単価を当てる</button>と入ります。</p>` : ''}
    ${t.estimated ? `<p class="op-note"><span class="op-badge ok">概算 ${num(t.estimated)} 回</span> 提供元がトークン数を返さなかった回は、文字数からの概算です。</p>` : ''}
    <div class="op-panel"><h2>日ごとの推移</h2><div class="op-charts">${barChart('回数', days, (x) => x.calls, (v) => num(Math.round(v * 100) / 100), '')}${barChart(`原価${mixed || !t.currency ? '' : `（${t.currency}）`}`, days, (x) => x.cost, (v) => money(v, ''), 'cost')}</div></div>
    <div class="op-panel"><h2>${esc(GROUPS.find(([k]) => k === d.group)[1])}</h2>${d.rows.length ? `<div class="table-wrap"><table class="tbl"><tr><th>${esc(GROUPS.find(([k]) => k === d.group)[1].replace('ごと', ''))}</th><th class="num">回数</th><th class="num">エラー</th><th class="num">入力</th><th class="num">出力</th><th class="num">画像</th><th class="num">平均</th><th class="num">原価</th></tr>${d.rows.map((r) => row(r)).join('')}${row(t, true)}</table></div>` : '<p class="op-note">この期間の記録は ありません。</p>'}</div>`;
  $('#uf').onsubmit = (ev) => { ev.preventDefault(); Object.assign(usageState, { from: $('#u-from').value, to: $('#u-to').value, group: $('#u-group').value, orgId: $('#u-org').value }); show(); };
  const rc = $('#recost'); if (rc) rc.onclick = async () => { try { const r = await api('/usage/recost', { method: 'POST' }); toast(`${num(r.updated)} 回分に単価を当てました`); await show(); } catch (er) { fail(er); } };
  // グラフの上に指やマウスを置くと、その日の数字が出る
  $$('.op-chart', view).forEach((box) => {
    let tip = null;
    const hide = () => { tip?.remove(); tip = null; };
    box.addEventListener('pointermove', (ev) => {
      const hit = ev.target.closest?.('.hit'); if (!hit) return hide();
      if (!tip) { tip = document.createElement('div'); tip.className = 'op-tip'; box.append(tip); }
      const b = box.getBoundingClientRect(); tip.textContent = hit.dataset.tip; tip.style.left = `${Math.max(50, Math.min(b.width - 50, ev.clientX - b.left))}px`; tip.style.top = `${ev.clientY - b.top}px`;
    });
    box.addEventListener('pointerleave', hide);
  });
}

/* ================= 単価表 ================= */
async function pricesView(view) {
  const d = await api('/prices');
  const missing = d.models.filter((m) => !d.prices.some((p) => p.provider === m.provider && p.model === m.model));
  view.innerHTML = `<p class="op-note">モデルごとの単価を入れると、AI を使うたびに その時点の単価で原価を出して残します。単価が変わったときは、直さずに、新しい適用開始日で足してください（前の単価で出した原価は変わりません）。</p>
    ${missing.length ? `<p class="op-note"><span class="op-badge warn">単価がまだ無いモデル</span> ${missing.map((m) => `<button class="linklike" data-fill="${esc(m.provider)}|${esc(m.model)}">${esc(m.provider)} / ${esc(m.model)}（${num(m.calls)} 回）</button>`).join('、')}</p>` : ''}
    <div class="op-panel"><h2>単価を足す</h2><form id="pf"><div class="op-form-grid">
      <div class="field"><label for="p-provider">提供元</label><input class="input" id="p-provider" required list="p-providers" autocapitalize="off" placeholder="openai か gemini（Vertex AI は vertex）"><datalist id="p-providers"><option value="openai"><option value="gemini"><option value="vertex"></datalist></div>
      <div class="field"><label for="p-model">モデルの名前</label><input class="input" id="p-model" required maxlength="80" autocapitalize="off"></div>
      <div class="field"><label for="p-in">入力（100 万トークンあたり）</label><input class="input" id="p-in" inputmode="decimal" required></div>
      <div class="field"><label for="p-out">出力（100 万トークンあたり）</label><input class="input" id="p-out" inputmode="decimal" required></div>
      <div class="field"><label for="p-img">画像 1 枚</label><input class="input" id="p-img" inputmode="decimal" placeholder="0"></div>
      <div class="field"><label for="p-cur">通貨</label><input class="input" id="p-cur" maxlength="3" value="USD" autocapitalize="characters"></div>
      <div class="field"><label for="p-from">適用開始日</label><input class="input" id="p-from" type="date" required value="${d.today}"></div></div>
      <div class="btn-row end"><button class="btn btn-primary">足す</button></div></form></div>
    <div class="op-panel"><h2>いまの単価表</h2>${d.prices.length ? `<div class="table-wrap"><table class="tbl"><tr><th>提供元 / モデル</th><th>適用開始日</th><th class="num">入力</th><th class="num">出力</th><th class="num">画像</th><th>通貨</th><th></th></tr>
      ${d.prices.map((p) => `<tr><td>${esc(p.provider)} / ${esc(p.model)}</td><td>${esc(p.effectiveFrom)}</td><td class="num">${money(p.inPerM, '')}</td><td class="num">${money(p.outPerM, '')}</td><td class="num">${money(p.perImage, '')}</td><td>${esc(p.currency)}</td><td><button class="linklike" data-del="${p.id}">消す</button></td></tr>`).join('')}</table></div>` : '<p class="op-note">まだ単価がありません。単価が無いあいだも、回数とトークン数は記録されます。</p>'}</div>`;
  $$('[data-fill]', view).forEach((b) => { b.onclick = () => { const [pv, m] = b.dataset.fill.split('|'); $('#p-provider').value = pv; $('#p-model').value = m; $('#p-in').focus(); }; });
  $('#pf').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await api('/prices', { body: { provider: $('#p-provider').value.trim(), model: $('#p-model').value.trim(), inPerM: $('#p-in').value, outPerM: $('#p-out').value, perImage: $('#p-img').value, currency: $('#p-cur').value, effectiveFrom: $('#p-from').value } }); toast('単価を足しました'); await show(); } catch (er) { fail(er); }
  };
  $$('[data-del]', view).forEach((b) => { b.onclick = async () => { try { await api(`/prices/${b.dataset.del}`, { method: 'DELETE' }); toast('消しました'); await show(); } catch (er) { fail(er); } }; });
}

/* ================= モデルの設定 ================= */
async function modelsView(view) {
  const d = await api('/settings'); const n = d.now;
  const keyLine = n ? Object.keys(n.providers).map((p) => `${esc(p)}：${p === 'vertex' ? '鍵なしで使う（Google Cloud のサービスアカウント）' : n.providers[p] ? '鍵あり' : '鍵なし'}`).join('／') : '';
  view.innerHTML = `<p class="op-note">全部の法人で使うモデルを決めます。空の欄は、環境変数の設定のままです。名前の頭に「gemini:」「openai:」を付けると、提供元を指定できます（付けなければ、既定の提供元）。Gemini を Vertex AI 経由で使う設定のときは、「gemini:」と書いたものも Vertex AI で動き、利用の記録と単価は「vertex」になります。新しいモデルは、ここに名前を入れるだけで使えます。</p>
    <p class="op-note">${d.aiSample ? '<span class="op-badge warn">見本の返事</span> いまは AI の鍵が無いので、見本の返事で動いています。ここの設定は、鍵を入れたあとに効きます。' : !d.aiReal ? '<span class="op-badge warn">鍵なし</span> AI の鍵が入っていません。AI を使うとエラーになります。' : `いまの提供元：${keyLine}（既定：${esc(n.defaultProvider)}）。鍵は環境変数で入れます（この画面には出ません）。`}</p>
    <div class="op-panel"><form id="mf"><div class="op-form-grid">
      <div class="field"><label for="m-chat">標準モデル（相談）</label><input class="input" id="m-chat" maxlength="80" autocapitalize="off" value="${esc(d.ai.chat)}" placeholder="${esc(n?.envModels.chat ?? '')}"></div>
      <div class="field"><label for="m-fast">下書き用のモデル <span class="hint">空なら標準と同じ</span></label><input class="input" id="m-fast" maxlength="80" autocapitalize="off" value="${esc(d.ai.fast)}" placeholder="${esc(n?.envModels.fast ?? '')}"></div>
      <div class="field"><label for="m-prem">上位モデル <span class="hint">本部が指定したアカウントだけ</span></label><input class="input" id="m-prem" maxlength="80" autocapitalize="off" value="${esc(d.ai.premium)}" placeholder="${esc(n?.envModels.premium ?? '')}"></div></div>
      <div class="btn-row end"><button class="btn btn-primary">保存する</button></div></form>
      ${n ? `<h3>いま使われる指定</h3><p class="op-note">標準：${esc(n.models.chat || '（未設定）')}／下書き：${esc(n.models.fast || n.models.chat || '（未設定）')}／上位：${esc(n.models.premium || n.models.chat || '（未設定）')}</p>` : ''}
      <p class="op-note">法人ごとに標準モデルを変えるときや、上位モデルを止めるときは、「法人」の「設定」から。モデルを変えたら、「単価表」に そのモデルの単価も足してください。</p></div>`;
  $('#mf').onsubmit = async (ev) => { ev.preventDefault(); try { await api('/settings', { method: 'PUT', body: { ai: { chat: $('#m-chat').value.trim(), fast: $('#m-fast').value.trim(), premium: $('#m-prem').value.trim() } } }); toast('保存しました'); await show(); } catch (er) { fail(er); } };
}

/* ================= 操作の記録 ================= */
const ACTION = { login: 'ログイン', login_denied: 'ログインを断った', org_create: '法人を作った', org_update: '法人の設定を変えた', owner_reset: '代表管理者のパスワードを出し直した', ai_settings: 'モデルの設定を変えた', price_add: '単価を足した', price_delete: '単価を消した', usage_csv: '利用量の CSV を保存した', usage_recost: '単価なしの記録に単価を当てた' };
async function logView(view) {
  const d = await api('/log');
  const detail = (l) => { const x = l.detail ?? {}; const parts = []; if (l.orgName) parts.push(l.orgName); if (x.stopped === true) parts.push('停止'); if (x.stopped === false) parts.push('再開'); if (x.via) parts.push(x.via === 'dev' ? '仮の入口' : 'Google'); if (x.provider) parts.push(`${x.provider} / ${x.model}`); if (x.from) parts.push(`${x.from}〜${x.to}`); if (x.rows != null) parts.push(`${x.rows} 回分`); if (x.code) parts.push(x.code); return parts.join('・'); };
  view.innerHTML = `<p class="op-note">運営者がした操作の記録です（新しい順に 200 件）。</p>${d.log.length ? `<div class="table-wrap"><table class="tbl"><tr><th>いつ</th><th>だれが</th><th>何を</th><th>補足</th></tr>${d.log.map((l) => `<tr><td>${when(l.at)}</td><td>${esc(l.email)}</td><td>${esc(ACTION[l.action] ?? l.action)}</td><td>${esc(detail(l))}</td></tr>`).join('')}</table></div>` : '<p class="op-note">まだ記録がありません。</p>'}`;
}

boot();
