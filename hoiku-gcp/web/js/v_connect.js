// ドライブ・OneDrive との連携の画面（本部・園長・主任）。
// つなぐ → フォルダをえらぶ → 取り込む、の 3 つを、上から順に見えるようにする。
import { S, $, $$, esc, api, go, UI, isHq, fmtWhen, icon } from './core.js';
import { storageSection } from './v_storage.js';

const AUD = { all: 'みんな（保育士も）', leaders: '園長・主任まで', hq: '本部だけ' };
const PROVIDER_COLOR = { google: 'var(--cr-green)', microsoft: 'var(--cr-blue)' };
const BACK_MSG = {
  state: 'つなぐ手続きが、とちゅうで切れました。もう一度「つなぐ」を押してください。',
  denied: 'つなぐのを やめました。つなぐときは、保存先の画面で「許可」を選んでください。',
  config: 'この連携は、まだ使えるようになっていません。',
  norefresh: '保存先から、続けて使うための許可がもらえませんでした。もう一度「つなぐ」を押して、すべての項目を許可してください。',
  failed: 'うまく つなげませんでした。少し待ってから、もう一度ためしてください。',
};
const RESULT = {
  added: { label: '新しく取り込みました', mark: '✅', cls: 'ok' },
  updated: { label: '新しい中身に入れかえました', mark: '🔄', cls: 'ok' },
  unchanged: { label: '変わりなし', mark: '・', cls: '' },
  skipped: { label: 'とばしました', mark: '➖', cls: 'skip' },
  failed: { label: '取り込めませんでした', mark: '⚠️', cls: 'bad' },
  missing: { label: '保存先から なくなりました', mark: '❓', cls: 'warn' },
};
const ORDER = ['added', 'updated', 'failed', 'missing', 'skipped', 'unchanged'];

/** 取り込みの結果を、読める一覧にする */
function resultHtml(s) {
  if (!s) return '';
  if (s.error) return `<div class="notice danger small">${icon('alert')}<div><b>取り込めませんでした。</b><br>${esc(s.error)}</div></div>`;
  const c = s.counts ?? {}; const total = ORDER.reduce((n, k) => n + (c[k] ?? 0), 0);
  if (!total) return `<p class="cn-quiet">フォルダの中に、ファイルが ありませんでした。</p>`;
  const chips = ORDER.filter((k) => c[k]).map((k) => `<span class="cn-count ${RESULT[k].cls}">${RESULT[k].label} <b>${c[k]}</b></span>`).join('');
  const rows = (s.items ?? []).filter((i) => i.result !== 'unchanged').sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result))
    .map((i) => `<li class="${RESULT[i.result]?.cls ?? ''}"><span class="cn-mark" aria-hidden="true">${RESULT[i.result]?.mark ?? ''}</span><span class="cn-what"><b>${esc(i.name)}</b><small>${esc(RESULT[i.result]?.label ?? '')}${i.reason ? '：' + esc(i.reason) : ''}</small></span>${i.materialId && (i.result === 'added' || i.result === 'updated') ? `<button class="linklike" data-mat="${esc(i.materialId)}">見る</button>` : ''}</li>`).join('');
  return `<div class="cn-counts">${chips}</div>${s.partial ? `<p class="cn-quiet">${icon('bulb')}時間がかかるので、とちゅうで止めました。もう一度「いま取り込む」を押すと、続きを取り込みます。</p>` : ''}${rows ? `<ul class="plain cn-items">${rows}</ul>` : ''}`;
}
const rulesNow = (c) => `${c.kind || '種類は自動'}・${c.fiscalYear ? c.fiscalYear + '年度' : '年度なし'}${c.ownerNurseryId ? '' : '・' + (c.nursery || '法人全体')}・${AUD[c.audience].replace(/（.*/, '')}`;
const lastLine = (c) => (c.lastSyncAt ? `さいごの取り込み：${fmtWhen(c.lastSyncAt)}${c.lastSync?.by === 'auto' ? '（自動）' : ''}` : 'まだ取り込んでいません');

export async function connectView(_p, view) {
  // 保存先の同意画面から戻ってきたときの結果（?ok=… / ?e=…）。読んだら、住所からは消しておく
  const back = new URLSearchParams(location.search); const okId = back.get('ok'); const err = back.get('e');
  if (okId || err) history.replaceState({}, '', '/connect');
  let d;
  try { d = await api('/connect'); }
  catch (e) {
    if (e.status !== 404) throw e;
    view.innerHTML = `<div class="card"><h2>${icon('link')}ドライブ連携</h2><p>この機能は、いま準備中です。それまでは、資料の画面の「フォルダごと（ZIP）」で、フォルダをまとめて取り込めます。</p><div class="btn-row"><button class="btn btn-primary" id="cn-mat">${icon('folder')}資料の画面へ</button></div></div>`;
    $('#cn-mat', view).onclick = () => go('/materials'); return;
  }
  const years = [S.fiscalYear + 1, S.fiscalYear, S.fiscalYear - 1];
  const linked = S.storage?.kind === 'gdrive' || S.storage?.kind === 'onedrive';   // 法人の保存先が つながっている（取り込みは使わない）

  const connCard = (c) => {
    const hqScope = !c.ownerNurseryId;
    const who = c.mine ? 'あなたが つなぎました' : c.by ? `${esc(c.by)} さんが つなぎました` : '';
    const folder = c.folderId
      ? `<div class="cn-folder">${icon('folder')}<div><small>取り込むフォルダ</small><b>${esc(c.folderName || 'フォルダ')}</b></div>${c.mine ? `<button class="btn btn-sm" data-act="pick">変える</button>` : ''}</div>`
      : c.mine ? `<div class="cn-step"><p><b>つぎに、取り込むフォルダを えらんでください。</b><br><span class="small muted">えらんだフォルダの中だけを読みます。ほかの場所は見ません。</span></p><button class="btn btn-primary btn-lg btn-block" data-act="pick">${icon('folder')}フォルダを えらぶ</button></div>`
        : `<p class="cn-quiet">まだ、取り込むフォルダが決まっていません。</p>`;
    const notMine = !c.mine ? `<p class="cn-quiet">${icon('bulb')}フォルダを変えられるのは、つないだ人だけです。${c.by ? '' : '変えたいときは、いちど連携をやめて、つなぎ直してください。'}</p>` : '';
    const missing = c.missing?.length ? `<div class="notice warn small cn-missing">${icon('alert')}<div><b>保存先から なくなった資料が ${c.missing.length} つ あります。</b><br>資料は消さずに残してあります。どうするか決めてください。
      <ul class="plain">${c.missing.map((m) => `<li><span class="cn-mt">${esc(m.title)}</span><span class="btn-row"><button class="btn btn-sm" data-mat="${m.id}">資料を見る</button><button class="btn btn-sm" data-keep="${m.id}">このまま残す</button></span></li>`).join('')}</ul>
      <span class="tiny">いらない資料は、「資料を見る」から消せます。</span></div></div>` : '';
    return `<article class="card cn-card" data-id="${c.id}">
      <header class="cn-head"><span class="cn-logo" style="background:${PROVIDER_COLOR[c.provider] ?? 'var(--cr-brown)'}">${icon('folder')}</span>
        <div class="cn-title"><h2>${esc(c.label)}</h2><p><span class="chip">${esc(c.scope)}の連携</span>${who ? `<span class="small muted">${who}</span>` : ''}</p></div></header>
      ${c.needsReconnect ? `<div class="notice warn small">${icon('alert')}<div><b>保存先との つながりが切れています。</b><br>しばらく使っていなかったか、保存先の側で許可が取り消されました。${c.available ? `<div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" data-act="reconnect">${icon('link')}もう一度つなぐ</button></div>` : ''}</div></div>` : ''}
      ${!c.available && !c.needsReconnect ? `<div class="notice small">${icon('bulb')}<div>この保存先は、いま取り込みを止めています（提供元の設定待ち）。取り込んだ資料は、そのまま使えます。</div></div>` : ''}
      ${folder}${notMine}
      ${c.folderId ? `<details class="cn-rules"><summary>取り込むときの決まり<span class="cn-rules-now">${esc(rulesNow(c))}</span></summary>
        <div class="row"><div class="field"><label for="k-${c.id}">種類</label><select class="input" id="k-${c.id}" data-f="kind"><option value="">（ファイル名から自動）</option>${d.kinds.map((k) => `<option ${k === c.kind ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></div>
        <div class="field"><label for="y-${c.id}">年度</label><select class="input" id="y-${c.id}" data-f="fiscalYear"><option value="">（なし）</option>${[...new Set([...years, c.fiscalYear].filter(Boolean))].sort((a, b) => b - a).map((y) => `<option value="${y}" ${y === c.fiscalYear ? 'selected' : ''}>${y}年度</option>`).join('')}</select></div></div>
        <div class="row">${hqScope && isHq() ? `<div class="field"><label for="n-${c.id}">どこの資料？</label><select class="input" id="n-${c.id}" data-f="nurseryId"><option value="">法人全体（すべての園）</option>${d.nurseries.map((n) => `<option value="${n.id}" ${n.id === c.nurseryId ? 'selected' : ''}>${esc(n.name)} だけ</option>`).join('')}</select></div>` : ''}
        <div class="field"><label for="a-${c.id}">だれが見てよい？</label><select class="input" id="a-${c.id}" data-f="audience">${['all', 'leaders', ...(hqScope && isHq() ? ['hq'] : [])].map((a) => `<option value="${a}" ${a === c.audience ? 'selected' : ''}>${AUD[a]}</option>`).join('')}</select></div></div>
        <p class="tiny">これから取り込む資料に付きます。すでに取り込んだ資料は変わりません。${hqScope ? '' : `この連携の資料は「${esc(c.scope)}」の資料になります。`}</p></details>
      <button class="btn btn-primary btn-lg btn-block" data-act="sync" ${c.needsReconnect || !c.available || linked ? 'disabled' : ''}>${icon('archive')}いま取り込む</button>
      <p class="cn-last">${icon('history')}<span data-last>${esc(lastLine(c))}</span>${c.materialCount ? `<span>・取り込んだ資料 ${c.materialCount}</span>` : ''}</p>
      <div data-result>${c.lastSync && c.lastSyncAt ? `<details class="cn-prev"><summary>さいごの取り込みの結果を見る</summary>${resultHtml(c.lastSync)}</details>` : ''}</div>` : ''}
      ${missing}
      <footer class="cn-foot"><button class="linklike danger" data-act="stop">${icon('x')}連携をやめる</button></footer>
    </article>`;
  };
  const providerCard = (p) => p.available
    ? `<div class="cn-prov"><span class="cn-logo" style="background:${PROVIDER_COLOR[p.id]}">${icon('folder')}</span><div class="cn-prov-t"><b>${esc(p.name)}</b><small>${p.id === 'google' ? 'ドキュメント・スプレッドシートも読めます' : 'SharePoint のフォルダは、OneDrive にショートカットを足すと えらべます'}</small></div><button class="btn btn-primary" data-start="${p.id}">${icon('link')}つなぐ</button></div>`
    : `<div class="cn-prov off"><span class="cn-logo">${icon('folder')}</span><div class="cn-prov-t"><b>${esc(p.name)}<span class="chip draft">準備中</span></b><small>まだ準備ができていません。提供元（このアプリを用意している会社）が設定すると、ここに「つなぐ」ボタンが出ます。</small></div></div>`;
  const anyOff = d.providers.some((p) => !p.available);

  view.innerHTML = `${isHq() ? '<div id="st-host"></div>' : ''}${linked ? `<div class="notice small" id="cn-linked">${icon('bulb')}<div><b>法人の保存先が つながっているので、下の「資料の取り込み」は使いません。</b><br>資料は、保存先の「資料」フォルダに置いてください（AI は そこから読みます）。前に取り込んだ資料は、そのまま残っています。</div></div>`
      : `<p class="lead-note">${icon('bulb')}<span><b>資料の取り込み</b>：Google ドライブや OneDrive のフォルダを えらぶと、中の資料を AI が読めるように取り込みます（試用モードのあいだの使い方です）。元のファイルを直したあとに もう一度取り込むと、こちらの資料も新しくなります。</span></p>`}
    ${err ? `<div class="notice warn small" id="cn-back">${icon('alert')}<div>${esc(BACK_MSG[err] ?? BACK_MSG.failed)}</div></div>` : ''}
    ${d.connections.length ? `<section class="section cn-list"><h3 class="section-title">${icon('link')}資料の取り込み元（${d.connections.length}）</h3>${d.connections.map(connCard).join('')}</section>` : ''}
    <section class="section"><h3 class="section-title">${icon('plus')}${d.connections.length ? 'べつの取り込み元を つなぐ' : '資料の取り込み元を つなぐ'}</h3>
      <div class="cn-provs">${d.providers.map(providerCard).join('')}</div>
      ${anyOff ? `<div class="notice small cn-zip">${icon('bulb')}<div><b>準備中のあいだも、フォルダごと取り込めます。</b><br>ドライブや OneDrive でフォルダを「ダウンロード」して、できた ZIP を資料の画面の「フォルダごと（ZIP）」で選んでください。<div class="btn-row" style="margin-top:8px"><button class="btn" id="cn-zip">${icon('archive')}資料の画面へ</button></div></div></div>` : ''}
      <ul class="cn-notes"><li>つなぐときは、保存先（Google や Microsoft）の画面に移って、<b>見るだけの許可</b>を出します。このアプリが、保存先のファイルを変えたり消したりすることは ありません。</li>
        <li>読めるのは、Excel・Word・PDF・テキストです（1 回に ${d.limits.files} 件まで、1 つ ${d.limits.fileMb}MB まで、フォルダの中は ${d.limits.depth} 段まで）。</li>
        <li>1 日に 1 回、自動でも見に行きます。保存先から消えたファイルは、こちらでは消さずに お知らせします。</li>
        <li>園児の名前や家庭のことが多いフォルダは、えらばないでください。</li></ul></section>`;

  const reload = () => go('/connect', { replace: true, force: true });
  $('#cn-zip', view)?.addEventListener('click', () => go('/materials'));
  const start = (btn, provider, reconnect) => UI.busy(btn, async () => {
    const r = await api(`/connect/${provider}/start`, { body: reconnect && typeof reconnect === 'object' ? reconnect : reconnect ? { reconnect } : {} });
    location.href = r.url;   // 保存先の同意画面へ（戻ってくると、この画面がもう一度ひらく）
    await new Promise((ok) => setTimeout(ok, 4000));
  });
  $$('[data-start]', view).forEach((b) => { b.onclick = () => start(b, b.dataset.start); });
  // 法人の保存先（本部だけ）。中身は v_storage.js
  if ($('#st-host', view)) storageSection($('#st-host', view), { okId, start }).catch(UI.error);

  const pickFolder = async (c) => {
    const trail = [];   // いま開いている道すじ
    const m = UI.modal('フォルダを えらぶ', `<p class="small muted" style="margin-top:0">${esc(c.label)}</p><nav class="cn-crumbs" id="cf-crumbs" aria-label="いまの場所"></nav><div id="cf-list" class="cn-flist"></div>
      <div class="cn-pickbar"><p id="cf-now" class="small"></p><div class="btn-row end"><button class="btn" data-close>やめる</button><button class="btn btn-primary btn-lg" id="cf-ok" disabled>${icon('check')}ここに決める</button></div></div>`, { sticky: true });
    const el = m.el; let canChoose = false;
    const open = async () => {
      const cur = trail[trail.length - 1];
      $('#cf-crumbs', el).innerHTML = `<button class="cn-crumb" data-i="-1">いちばん上</button>${trail.map((t, i) => `<span aria-hidden="true">›</span><button class="cn-crumb" data-i="${i}">${esc(t.name)}</button>`).join('')}`;
      $('#cf-list', el).innerHTML = UI.loading('保存先に聞いています…'); $('#cf-ok', el).disabled = true; $('#cf-now', el).textContent = '';
      try {
        const r = await api(`/connect/${c.id}/folders${cur ? `?parent=${encodeURIComponent(cur.id)}` : ''}`);
        canChoose = !!cur && r.canChoose !== false;
        $('#cf-list', el).innerHTML = r.folders.length
          ? r.folders.map((f, i) => `<button class="pick" data-i="${i}">${icon('folder')}<span><b>${esc(f.name)}</b></span>${icon('next')}</button>`).join('')
          : `<p class="cn-quiet">この中に、フォルダは ありません。${canChoose ? '下の「ここに決める」で、このフォルダに決められます。' : ''}</p>`;
        $$('#cf-list .pick', el).forEach((b) => { b.onclick = () => { trail.push(r.folders[+b.dataset.i]); open(); }; });
        $('#cf-now', el).innerHTML = cur ? (canChoose ? `いま開いているフォルダ：<b>${esc(cur.name)}</b>${typeof r.files === 'number' ? `（ファイル ${r.files}）` : ''}` : 'この中から、フォルダを開いてください。') : 'フォルダを押して、中に入ってください。';
        $('#cf-ok', el).disabled = !canChoose;
      } catch (e) { $('#cf-list', el).innerHTML = `<div class="notice danger small">${icon('alert')}<div>${esc(e.message)}</div></div>`; }
    };
    $('#cf-crumbs', el).addEventListener('click', (e) => { const b = e.target.closest('.cn-crumb'); if (!b) return; trail.length = +b.dataset.i + 1; open(); });
    $('#cf-ok', el).onclick = () => UI.busy($('#cf-ok', el), async () => {
      const cur = trail[trail.length - 1]; if (!cur) return;
      await api(`/connect/${c.id}`, { method: 'PUT', body: { folderId: cur.id } });
      m.close(); UI.toast(`「${cur.name}」に決めました`); reload();
    });
    await open();
  };

  $$('.cn-card', view).forEach((card) => {
    const c = d.connections.find((x) => x.id === card.dataset.id);
    $$('[data-act="pick"]', card).forEach((b) => { b.onclick = () => pickFolder(c); });
    $('[data-act="reconnect"]', card)?.addEventListener('click', (e) => start(e.currentTarget, c.provider, c.id));
    $$('[data-f]', card).forEach((sel) => { sel.onchange = async () => {
      try { const r = await api(`/connect/${c.id}`, { method: 'PUT', body: { [sel.dataset.f]: sel.value } }); Object.assign(c, r.connection); $('.cn-rules-now', card).textContent = rulesNow(c); UI.toast('決まりを変えました'); }
      catch (e) { UI.error(e); sel.value = c[sel.dataset.f] ?? ''; }
    }; });
    const syncBtn = $('[data-act="sync"]', card);
    if (syncBtn) syncBtn.onclick = () => UI.busy(syncBtn, async () => {
      const box = $('[data-result]', card);
      box.innerHTML = `<div class="cn-working"><div class="spinner"></div><p>保存先を見ています…<br><span class="small muted">ファイルが多いと、1〜2 分かかります。このままお待ちください。</span></p></div>`;
      try {
        const r = await api(`/connect/${c.id}/sync`, { method: 'POST' });
        Object.assign(c, r.connection);
        box.innerHTML = `<div class="cn-done"><h3>取り込みが終わりました</h3>${resultHtml(r.summary)}</div>`;
        $('[data-last]', card).textContent = lastLine(c);
        const n = (r.summary.counts.added ?? 0) + (r.summary.counts.updated ?? 0);
        UI.toast(n ? `${n} 件の資料を、AI が読めるようにしました` : '新しく取り込むものは ありませんでした');
        if (r.summary.counts.missing) reload();
      } catch (e) {
        box.innerHTML = `<div class="notice danger small">${icon('alert')}<div><b>取り込めませんでした。</b><br>${esc(e.message)}</div></div>`;
        if (e.code === 'RECONNECT') reload();
      }
    });
    $('[data-act="stop"]', card).onclick = async () => {
      if (!(await UI.confirm('この連携を やめますか？', `「${c.label}」から、これ以上は取り込まなくなります。これまでに取り込んだ資料は、そのまま残ります。`, '連携をやめる', true))) return;
      try { await api(`/connect/${c.id}`, { method: 'DELETE' }); UI.toast('連携をやめました。取り込んだ資料は残っています'); reload(); } catch (e) { UI.error(e); }
    };
    card.addEventListener('click', async (e) => {
      const mat = e.target.closest('[data-mat]'); if (mat) { go(`/materials/${mat.dataset.mat}`); return; }
      const keep = e.target.closest('[data-keep]'); if (!keep) return;
      try { await api(`/connect/${c.id}/keep`, { body: { materialId: keep.dataset.keep } }); UI.toast('このまま残します'); reload(); } catch (er) { UI.error(er); }
    });
  });

  // つないだ直後は、そのままフォルダえらびへ進む
  if (okId) {
    const c = d.connections.find((x) => x.id === okId);
    if (c) { UI.toast('つながりました'); if (c.mine && !c.folderId) pickFolder(c); else $(`.cn-card[data-id="${okId}"]`, view)?.scrollIntoView({ block: 'center' }); }
  }
}
