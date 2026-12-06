// 資料の画面（保存先がつながっている法人）：保存先のフォルダの中身を一覧し、AI がどれを読むか（だれの相談で）を見せる。
// 原本は保存先。ここから登録すると、保存先の「資料」フォルダに置く。試用モードの画面は v_manage.js のまま。
import { S, $, $$, esc, api, go, UI, Shell, isHq, fmtWhen, icon } from './core.js';

const who = (m) => (m.ai ? `AI が読む：${m.scopes.join('・')}` : m.readable ? 'AI は読みません（AI が見てよいフォルダの外）' : 'AI は読めません（種類か大きさ）');

export function remoteMaterialsView(d, view) {
  const row = (m) => `<button class="item" data-id="${m.id}"><span class="ti" style="background:var(--cr-${m.ai ? 'brown' : 'gray'})">${icon(m.ai ? 'book' : 'file')}</span><span class="body"><span class="t">${esc(m.title)}${m.pinned ? '<span class="chip ok">いつも読む</span>' : ''}</span><span class="m">${esc(who(m))}</span></span>${icon('next')}</button>`;
  const groups = new Map(); for (const m of d.materials) { if (!groups.has(m.folder)) groups.set(m.folder, []); groups.get(m.folder).push(m); }
  view.innerHTML = `<p class="lead-note">${icon('bulb')}<span>資料の原本は、保存先${d.folderName ? `「${esc(d.folderName)}」` : ''}の中にあります。AI は、相談のたびに、その人が見てよいフォルダの中をさがして読みます（ほいくAI の中には、資料の中身を ためません）。</span></p>
    ${d.legacy ? `<div class="notice small">${icon('alert')}<div><b>試用中に登録した資料が ${d.legacy} 件、まだ ほいくAI の中にあります。</b><br>保存先へ移すと、ほいくAI の中からは消えます。<div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" id="mig">${icon('upload')}保存先へ移す</button></div></div></div>` : ''}
    ${d.canRegister ? `<div class="btn-row mat-add"><button class="btn btn-primary btn-lg" id="add" style="flex:2">${icon('upload')}資料を登録する</button>${isHq() ? `<button class="btn" id="st" style="flex:1">${icon('folder')}保存先の設定</button>` : ''}</div>` : ''}
    <section class="section"><h3 class="section-title">${icon('search')}AI が見てよいフォルダ</h3>
    ${d.aiFolders.length ? `<ul class="plain mat-ai">${d.aiFolders.map((f) => `<li>${icon('folder')}<span><b>${esc(f.path)}</b><small>${esc(f.label || '')}</small></span></li>`).join('')}</ul>` : '<p class="muted small">まだ決まっていません。本部の人が「保存先」の画面で決めます。</p>'}
    <p class="tiny">せまい範囲のフォルダ（例：資料/本部）は、広いフォルダ（例：資料）の中にあっても、せまい範囲の人だけが読めます。</p></section>
    <section class="section"><h3 class="section-title">${icon('folder')}保存先にある資料（${d.materials.length}）</h3>
    ${d.materials.length ? [...groups].map(([folder, ms]) => `<h4 class="mat-folder">${icon('folder')}${esc(folder || '（いちばん上）')}</h4><div class="list">${ms.map(row).join('')}</div>`).join('') : UI.empty('まだ資料が ありません', d.canRegister ? '上のボタンから登録するか、ドライブ／OneDrive の「資料」フォルダにファイルを入れてください。' : '')}
    ${d.truncated ? '<p class="tiny">ファイルが多いので、一部だけを出しています。</p>' : ''}
    <p class="tiny">ドライブ／OneDrive に直接入れたファイルは、出てくるまで 5 分ほど かかることがあります。</p></section>`;
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/materials/${b.dataset.id}`); });
  $('#st', view)?.addEventListener('click', () => go('/connect'));
  $('#mig', view)?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => {
    const r = await api('/materials/migrate', { method: 'POST', body: {} });
    UI.toast(r.left ? `${r.moved} 件を移しました。あと ${r.left} 件あります。もう一度押してください` : `${r.moved} 件を保存先へ移しました`);
    go('/materials', { replace: true });
  }));
  $('#add', view)?.addEventListener('click', () => {
    const m = UI.modal('資料を登録する', `<form id="mf"><div class="field"><label for="m-f">ファイル <span class="hint">Excel・Word・PDF・テキスト（20MB まで）</span></label><input class="input" type="file" id="m-f" name="file" accept=".xlsx,.docx,.pdf,.txt,.md,.csv" required></div>
      <div class="field"><label for="m-d">置く場所（だれが見てよい？） <span class="hint">AI も、その人が見てよい資料だけを読みます</span></label><select class="input" id="m-d" name="dest">${d.destinations.map((x) => `<option value="${esc(x.path)}">${esc(x.label)} ― ${esc(x.path)}</option>`).join('')}</select></div>
      <div class="field"><label for="m-y">年度 <span class="hint">年度がある資料だけ</span></label><select class="input" id="m-y" name="fiscalYear"><option value="">（なし）</option>${[S.fiscalYear + 1, S.fiscalYear, S.fiscalYear - 1].map((y) => `<option value="${y}">${y}年度</option>`).join('')}</select></div>
      <p class="tiny">ファイルは、保存先（ドライブ／OneDrive）の このフォルダに置きます。同じ名前のファイルがあるときは、上書きせずに「名前 (2)」で置きます。<br>個人情報（園児の名前や家庭のこと）が多い資料は、登録しないでください。</p>
      <div class="btn-row end"><button class="btn btn-primary btn-lg" id="m-go">${icon('upload')}登録する</button></div></form>`, { sticky: true });
    $('#mf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#m-go', m.el), async () => {
      const r = await api('/materials', { form: new FormData(e.target) }); m.close();
      if (r.material.status === 'failed') UI.toast(r.material.note || '保存先に置きましたが、AI は読み取れませんでした', true);
      else UI.toast(r.material.renamed ? '同じ名前があったので、別の名前で置きました。AI が読めるようになりました' : '保存先に置きました。AI が読めるようになりました');
      go('/materials', { replace: true });
    }); };
  });
}

export function remoteMaterialView(d, view) {
  const m = d.material; Shell.title(m.title);
  view.innerHTML = `<div class="card"><h2>${icon('book')}${esc(m.title)}</h2>
    <p class="muted small mat-path">${icon('folder')}<span>${esc(m.path)}${m.updated_at ? `・${esc(fmtWhen(m.updated_at))} に更新` : ''}</span></p>
    <p class="small">${m.ai ? `AI が読む相手：<b>${esc(m.scopes.join('・'))}</b>` : 'このファイルは「AI が見てよいフォルダ」の外にあるので、AI は読みません。'}</p>
    ${m.status === 'failed' ? `<div class="notice danger small">${icon('alert')}<div><b>このファイルは読み取れませんでした。</b><br>${esc(m.note)}</div></div>` : `<p class="small">下は、AI に見えている中身です（保存先から、いま読みました。ほいくAI の中には ためていません）。</p>`}
    <div class="btn-row"><a class="btn" href="/api/materials/${m.id}/file" download>${icon('file')}元のファイル</a>${m.canManage ? `<button class="btn" id="pin">${icon('flag')}${m.pinned ? '「いつも読む」をやめる' : 'いつも読む資料にする'}</button><button class="btn btn-danger" id="del">${icon('trash')}消す</button>` : ''}</div>
    ${m.canManage ? `<p class="tiny rep-note">「いつも読む資料」にすると、AI は相談のたびに この資料を読みます（年間計画など、よく聞かれる資料に）。<br>中身を直すときは、ドライブ／OneDrive の中のファイルを そのまま直してください（AI に伝わるまで 10 分ほど かかることがあります）。</p>` : ''}</div>
    ${d.chunks.length ? `<section class="section"><h3 class="section-title">${icon('search')}AI に見えている中身</h3><div class="chunks">${d.chunks.map((c) => `<div class="chunk"><small>${esc(c.locator || c.heading || '')}</small><p>${esc(c.body)}</p></div>`).join('')}</div></section>` : ''}`;
  $('#pin', view)?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => {
    const r = await api(`/materials/${m.id}/pin`, { method: 'POST', body: { pinned: !m.pinned } });
    UI.toast(r.pinned ? 'いつも読む資料にしました' : '「いつも読む」をやめました'); go(`/materials/${m.id}`, { replace: true });
  }));
  $('#del', view)?.addEventListener('click', async () => {
    if (!(await UI.confirm('この資料を消しますか？', '保存先（ドライブ／OneDrive）の ごみ箱に入ります。AI は、この資料を読めなくなります。', '消す', true))) return;
    try { await api(`/materials/${m.id}`, { method: 'DELETE' }); UI.toast('消しました'); go('/materials', { replace: true }); } catch (e) { UI.error(e); }
  });
}
