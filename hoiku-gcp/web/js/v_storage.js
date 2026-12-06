// 法人の「保存先」の設定（本部だけ）。ドライブ連携の画面のいちばん上に出す。
// つなぐ → 置き場所を決める（「ほいくAI」を新しく作る／いまあるフォルダ）→ AI が見てよいフォルダを決める → 試用中のものを移す。
import { S, $, $$, esc, api, UI, icon } from './core.js';

const SCOPE = { org: '法人のみんな', leaders: '園長・主任と本部', hq: '本部だけ' };
const COLOR = { google: 'var(--cr-green)', microsoft: 'var(--cr-blue)' };
const KIND_NAME = { gdrive: 'Google ドライブ', onedrive: 'OneDrive' };

/** フォルダを たどって えらぶ小窓。load(今いる場所) → { folders:[{name, …}], canChoose }。えらんだ道すじ（配列）を返す。やめたら null */
async function pickFolder(title, sub, load) {
  const trail = [];
  const m = UI.modal(title, `<p class="small muted" style="margin-top:0">${esc(sub)}</p><nav class="cn-crumbs" id="sf-crumbs" aria-label="いまの場所"></nav><div id="sf-list" class="cn-flist"></div>
    <div class="cn-pickbar"><p id="sf-now" class="small"></p><div class="btn-row end"><button class="btn" data-close>やめる</button><button class="btn btn-primary btn-lg" id="sf-ok" disabled>${icon('check')}ここに決める</button></div></div>`, { sticky: true });
  const el = m.el;
  const open = async () => {
    const cur = trail[trail.length - 1];
    $('#sf-crumbs', el).innerHTML = `<button class="cn-crumb" data-i="-1">いちばん上</button>${trail.map((t, i) => `<span aria-hidden="true">›</span><button class="cn-crumb" data-i="${i}">${esc(t.name)}</button>`).join('')}`;
    $('#sf-list', el).innerHTML = UI.loading('保存先に聞いています…'); $('#sf-ok', el).disabled = true; $('#sf-now', el).textContent = '';
    try {
      const r = await load(cur);
      const ok = !!cur && r.canChoose !== false;
      $('#sf-list', el).innerHTML = r.folders.length
        ? r.folders.map((f, i) => `<button class="pick" data-i="${i}">${icon('folder')}<span><b>${esc(f.name)}</b></span>${icon('next')}</button>`).join('')
        : `<p class="cn-quiet">この中に、フォルダは ありません。${ok ? '下の「ここに決める」で、このフォルダに決められます。' : ''}</p>`;
      $$('#sf-list .pick', el).forEach((b) => { b.onclick = () => { trail.push(r.folders[+b.dataset.i]); open(); }; });
      $('#sf-now', el).innerHTML = cur ? (ok ? `いま開いているフォルダ：<b>${esc(cur.name)}</b>` : 'この中から、フォルダを開いてください。') : 'フォルダを押して、中に入ってください。';
      $('#sf-ok', el).disabled = !ok;
    } catch (e) { $('#sf-list', el).innerHTML = `<div class="notice danger small">${icon('alert')}<div>${esc(e.message)}</div></div>`; }
  };
  $('#sf-crumbs', el).addEventListener('click', (e) => { const b = e.target.closest('.cn-crumb'); if (!b) return; trail.length = +b.dataset.i + 1; open(); });
  $('#sf-ok', el).onclick = () => { if (trail.length) m.close('ok'); };
  await open();
  return (await m.done) === 'ok' ? trail : null;
}

/** 保存先の設定を host に出す。opts.start(btn, provider, body)＝つなぐ手続きを始める、opts.okId＝いま つないだ連携 */
export async function storageSection(host, opts = {}) {
  let d;
  try { d = await api('/storage'); } catch (e) { if (e.status === 403 || e.status === 404) { host.innerHTML = ''; return; } host.innerHTML = `<div class="notice danger small">${icon('alert')}<div>${esc(e.message)}</div></div>`; return; }
  let ai = d.aiFolders.map((f) => ({ ...f })); let aiDirty = false;

  const draw = () => {
    const st = d.storage; const mine = d.candidates.filter((c) => c.mine && !c.needsReconnect && c.available);
    const waiting = st.trial ? mine : [];   // つないだが、まだ置き場所を決めていない
    const scopeSelect = (f, i) => `<select class="input" data-ai-scope="${i}" aria-label="見てよい人">${Object.entries(SCOPE).map(([k, v]) => `<option value="${k}" ${f.scope === k ? 'selected' : ''}>${v}</option>`).join('')}${d.nurseries.map((n) => `<option value="${n.id}" ${f.scope === n.id ? 'selected' : ''}>${esc(n.name)} の人と本部</option>`).join('')}</select>`;
    const provBtn = (p) => p.available
      ? `<div class="cn-prov"><span class="cn-logo" style="background:${COLOR[p.id]}">${icon('folder')}</span><div class="cn-prov-t"><b>${esc(p.name)}</b><small>${p.id === 'google' ? 'ほいくAI が作ったファイルだけを書きかえます。前からあるファイルは、見るだけです。' : 'つないだ人の OneDrive に置きます。書きこむのは、決めたフォルダの中だけです。'}</small></div><button class="btn btn-primary" data-st-start="${p.id}">${icon('link')}保存先にする</button></div>`
      : `<div class="cn-prov off"><span class="cn-logo">${icon('folder')}</span><div class="cn-prov-t"><b>${esc(p.name)}<span class="chip draft">準備中</span></b><small>まだ準備ができていません。提供元（このアプリを用意している会社）が設定すると、ここに「保存先にする」ボタンが出ます。</small></div></div>`;

    const state = st.trial
      ? `<div class="notice warn small">${icon('alert')}<div><b>試用モード：保存先が つながっていません</b><br>いまは、ためしに使うための置き場に保存しています。本番で使う前に、Google ドライブか OneDrive を保存先として つないでください。</div></div>`
      : st.needsReconnect
        ? `<div class="notice danger small">${icon('alert')}<div><b>保存先との つながりが切れています。</b><br>このままでは、書類や相談を保存できません。つないだ人が「もう一度つなぐ」を押してください。${st.connectionId && st.available ? `<div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" id="st-re">${icon('link')}もう一度つなぐ</button></div>` : ''}</div></div>`
        : `<div class="cn-folder">${icon('folder')}<div><small>つながっています（${esc(KIND_NAME[st.kind] ?? '')}${st.label ? '・' + esc(st.label) : ''}）</small><b>${esc(st.folderName || 'フォルダ')}</b></div><span class="chip ok">保存先</span></div>
           <p class="cn-quiet">${icon('bulb')}この中に「${d.folders.map(esc).join('」「')}」のフォルダを用意しました。書類・下書き・相談の中身は、ここに置きます。</p>`;

    const choose = waiting.length ? `<div class="cn-step"><p><b>つぎに、置き場所を決めてください。</b><br><span class="small muted">${esc(waiting[0].label)} に つながりました。</span></p>
        <button class="btn btn-primary btn-lg btn-block" data-st-create="${waiting[0].id}">${icon('plus')}「${esc(d.rootName)}」フォルダを新しく作る（おすすめ）</button>
        <p class="tiny" style="margin:10px 0">いちばん上に「${esc(d.rootName)}」フォルダを作ります。作ったあとで、ドライブの中の好きな場所へ動かせます。</p>
        <button class="btn btn-block" data-st-pick="${waiting[0].id}">${icon('folder')}いまあるフォルダを えらぶ</button></div>` : '';

    const move = !st.trial && d.trialCount > 0 ? `<div class="notice small" id="st-move-box">${icon('archive')}<div><b>試用中に置いたものが ${d.trialCount} 件、まだ こちらに残っています。</b><br>「保存先へ移す」を押すと、保存先へ移して、こちらからは消します。途中で止まっても、もう一度押せば続きから移します。
        <div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" id="st-move">${icon('archive')}保存先へ移す</button></div><p class="tiny" id="st-move-msg" role="status"></p></div></div>` : '';

    const aiRows = ai.length
      ? ai.map((f, i) => `<li class="st-ai-row"><span class="st-ai-path">${icon('folder')}<b>${esc(f.path)}</b></span>${scopeSelect(f, i)}<button class="btn btn-sm btn-ghost" data-ai-del="${i}" aria-label="${esc(f.path)} を外す">${icon('x')}</button></li>`).join('')
      : `<li class="cn-quiet">まだ決めていません。このままだと、AI は資料を見られません。</li>`;
    const aiBox = `<details class="cn-rules" ${opts.okId || aiDirty ? 'open' : ''}><summary>AI が見てよいフォルダ<span class="cn-rules-now">${ai.length} か所</span></summary>
        <p class="tiny">AI が相談や検索のときに読んでよいのは、ここで決めたフォルダの中だけです。見てよい人の範囲も、フォルダごとに決めます。</p>
        <ul class="plain st-ai">${aiRows}</ul>
        <div class="btn-row"><button class="btn" id="st-ai-add">${icon('plus')}フォルダを足す</button><button class="btn btn-primary" id="st-ai-save" ${aiDirty ? '' : 'disabled'}>${icon('check')}この内容で決める</button></div></details>`;

    const change = !st.trial ? `<details class="cn-rules"><summary>保存先を変える・そのほかの設定</summary>
        <p class="tiny">保存先を変えても、前の保存先のファイルは そのまま残ります（自動では移しません）。先に、前のフォルダの中身を新しいフォルダへ移してください。</p>
        ${mine.length ? `<div class="btn-row"><button class="btn" data-st-pick="${mine[0].id}">${icon('folder')}べつのフォルダを えらぶ</button></div>` : ''}
        <div class="cn-provs" style="margin:12px 0">${d.providers.map(provBtn).join('')}</div>
        <label class="check st-opt"><input type="checkbox" id="st-zip" ${d.zipImport ? 'checked' : ''}><span><b>ZIP の一括取り込みを使う</b><br><span class="small muted">フォルダを ZIP にしたものを、保存先の「資料」の中に そのまま広げて置きます。</span></span></label>
        ${d.zipImport ? `<form id="st-zip-form" class="st-zipform"><label for="st-zip-file" class="small"><b>ZIP ファイル</b>（30MB まで。大きいときは、いくつかに分けてください）</label><input class="input" type="file" id="st-zip-file" name="file" accept=".zip" required><button class="btn" type="submit">${icon('archive')}「資料」に置く</button><div id="st-zip-res" role="status"></div></form>` : ''}
      </details>` : '';

    host.innerHTML = `<section class="section"><h3 class="section-title">${icon('archive')}法人の保存先</h3>
      <article class="card cn-card st-card">${state}${choose}
        ${st.trial && !waiting.length ? `<div class="cn-provs">${d.providers.map(provBtn).join('')}</div>
          <ul class="cn-notes"><li>書類・下書き・相談の中身は、法人の保存先（Google ドライブ か OneDrive）に置きます。このアプリの側には、名前や日付などの目印だけを持ちます。</li><li>つなぐのは、本部の人です。つないだ人のドライブの中に、フォルダを 1 つ作って使います。</li></ul>` : ''}
        ${move}${aiBox}${change}</article></section>`;
    bind();
  };

  /** ホームの「試用中」の知らせが、すぐ変わるように */
  const syncS = () => { S.storage = { kind: d.storage.kind, trial: d.storage.trial, folderName: d.storage.folderName }; };
  const refresh = async (nd) => { d = nd ?? await api('/storage'); if (!aiDirty) ai = d.aiFolders.map((f) => ({ ...f })); syncS(); draw(); };
  const choose = (btn, body, okMsg) => UI.busy(btn, async () => { const nd = await api('/storage/choose', { body }); UI.toast(okMsg); await refresh(nd); });

  function bind() {
    $$('[data-st-start]', host).forEach((b) => { b.onclick = () => opts.start?.(b, b.dataset.stStart, { purpose: 'storage' }); });
    const re = $('#st-re', host); if (re) re.onclick = () => { const c = d.candidates.find((x) => x.id === d.storage.connectionId); if (c) opts.start?.(re, c.provider, { reconnect: c.id }); };
    $$('[data-st-create]', host).forEach((b) => { b.onclick = () => choose(b, { connectionId: b.dataset.stCreate, create: true }, `「${d.rootName}」フォルダを用意しました`); });
    $$('[data-st-pick]', host).forEach((b) => { b.onclick = async () => {
      const id = b.dataset.stPick; const c = d.candidates.find((x) => x.id === id);
      const trail = await pickFolder('保存先のフォルダを えらぶ', c?.label ?? '', (cur) => api(`/connect/${id}/folders${cur ? `?parent=${encodeURIComponent(cur.id)}` : ''}`));
      if (!trail) return;
      const cur = trail[trail.length - 1];
      if (!d.storage.trial && !(await UI.confirm('保存先を変えますか？', `これからは「${cur.name}」に保存します。前の保存先のファイルは、自動では移りません。`, '変える'))) return;
      await choose(b, { connectionId: id, folderId: cur.id }, `「${cur.name}」を保存先にしました`);
    }; });
    const mv = $('#st-move', host);
    if (mv) mv.onclick = () => UI.busy(mv, async () => {
      const msg = $('#st-move-msg', host); let total = 0;
      for (let i = 0; i < 40; i++) {
        msg.textContent = total ? `${total} 件 移しました。続けています…` : '保存先へ移しています…';
        const r = await api('/storage/migrate', { method: 'POST' }); total += r.moved;
        if (r.error) { d.trialCount = r.left; msg.textContent = `${total} 件 移したところで止まりました（残り ${r.left} 件）。${r.error} もう一度「保存先へ移す」を押すと、続きから移します。`; return; }
        if (!r.left) { UI.toast(`${total} 件を保存先へ移しました`); await refresh(); return; }
        if (!r.moved) { msg.textContent = `残り ${r.left} 件を移せませんでした。少し待ってから、もう一度ためしてください。`; return; }
      }
      await refresh();
    });
    // AI が見てよいフォルダ
    $$('[data-ai-scope]', host).forEach((s) => { s.onchange = () => { ai[+s.dataset.aiScope].scope = s.value; aiDirty = true; $('#st-ai-save', host).disabled = false; }; });
    $$('[data-ai-del]', host).forEach((b) => { b.onclick = () => { ai.splice(+b.dataset.aiDel, 1); aiDirty = true; draw(); }; });
    const add = $('#st-ai-add', host);
    if (add) add.onclick = async () => {
      const trail = await pickFolder('AI が見てよいフォルダを足す', '保存先の中のフォルダから えらびます。', async (cur) => ({ folders: (await api(`/storage/browse${cur ? `?dir=${encodeURIComponent(cur.path)}` : ''}`)).folders }));
      if (!trail) return;
      const path = trail[trail.length - 1].path;
      if (ai.some((f) => f.path === path)) { UI.toast('そのフォルダは、もう入っています'); return; }
      ai.push({ path, scope: 'org' }); aiDirty = true; draw();
    };
    const save = $('#st-ai-save', host);
    if (save) save.onclick = () => UI.busy(save, async () => { const r = await api('/storage/ai-folders', { method: 'PUT', body: { aiFolders: ai } }); ai = r.aiFolders; d.aiFolders = r.aiFolders; aiDirty = false; UI.toast('AI が見てよいフォルダを決めました'); draw(); });
    // ZIP の一括取り込み（オプション）
    const zip = $('#st-zip', host);
    if (zip) zip.onchange = async () => { try { const r = await api('/storage/options', { method: 'PUT', body: { zipImport: zip.checked } }); d.zipImport = r.zipImport; UI.toast(r.zipImport ? 'ZIP の一括取り込みを「入」にしました' : 'ZIP の一括取り込みを「切」にしました'); draw(); $('#st-zip', host)?.closest('details')?.setAttribute('open', ''); } catch (e) { UI.error(e); zip.checked = !zip.checked; } };
    const zf = $('#st-zip-form', host);
    if (zf) zf.onsubmit = (e) => { e.preventDefault(); const btn = $('button[type="submit"]', zf); const box = $('#st-zip-res', zf);
      if (($('#st-zip-file', zf).files[0]?.size ?? 0) > 30 * 1024 * 1024) return UI.toast('ZIP が大きすぎます（30MB まで）。いくつかに分けて、もう一度ためしてください。', true);
      UI.busy(btn, async () => {
        box.innerHTML = `<div class="cn-working"><div class="spinner"></div><p>保存先に置いています…</p></div>`;
        try {
          const r = await api('/storage/zip', { form: new FormData(zf) });
          box.innerHTML = `<div class="cn-done"><h3>「${esc(r.folder)}」に ${r.saved.length} 件 置きました</h3>${r.skipped.length ? `<ul class="plain cn-items">${r.skipped.map((s) => `<li class="skip"><span class="cn-what"><b>${esc(s.name || 'とばしたもの')}</b><small>${esc(s.reason)}</small></span></li>`).join('')}</ul>` : ''}</div>`;
        } catch (er) { box.innerHTML = `<div class="notice danger small">${icon('alert')}<div>${esc(er.message)}</div></div>`; }
      }); };
  }

  draw();
  if (opts.okId && d.candidates.some((c) => c.id === opts.okId)) { UI.toast(d.storage.trial ? 'つながりました。つぎに、置き場所を決めてください' : 'つながりました'); host.scrollIntoView({ block: 'start' }); }
  syncS();
}
