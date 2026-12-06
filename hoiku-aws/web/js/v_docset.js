// 書類ボタンの設定（本部）：業務カテゴリー（階層）と、書類ごとの設定（D01・D03）。
// ひな形／参照する資料／AI への指示／入力項目／使える人／保存先のフォルダ／確認依頼／裏付けチェック を、本部が自分で決められる。
import { $, $$, esc, api, go, UI, icon, addEntry } from './core.js';

addEntry({ key: 'docset', feature: 'docs_hq', roles: ['hq'], title: '書類ボタンの設定', sub: '業務ごとの書類と、ひな形・保存先などを決めます', icon: 'layout', color: 'green', path: '/docset' });

const KIND = { xlsx: 'Excel', docx: 'Word' };
const ask = async (title, label, value = '') => {
  const m = UI.modal(title, `<form id="af"><div class="field"><label for="a-v">${esc(label)}</label><input class="input" id="a-v" maxlength="40" value="${esc(value)}" autofocus required></div>
    <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">決める</button></div></form>`);
  $('#af', m.el).onsubmit = (e) => { e.preventDefault(); const v = $('#a-v', m.el).value.trim(); if (v) m.close('v:' + v); };
  const r = await m.done; return typeof r === 'string' && r.startsWith('v:') ? r.slice(2) : null;
};

export async function docSetView(_p, view) {
  const d = await api('/doc-settings');
  const tplName = (b) => (b.templateId ? d.templates.find((t) => t.id === b.templateId)?.name ?? '（消された ひな形）' : b.stdKey ? d.standards.find((s) => s.key === b.stdKey)?.name ?? '' : 'ひな形なし（そのつど作る）');
  const btnRow = (b) => `<button class="ds-btn" data-edit="${b.id}">${icon('doc')}<span><b>${esc(b.name)}</b>${b.published ? '' : ' <span class="chip draft">準備中</span>'}<br><small class="muted">${esc(tplName(b))}・${esc(d.levels[b.level])}${b.needReview ? '・確認あり' : ''}${b.needGrounding ? '・裏付けチェック' : ''}${b.saveDir ? `・保存先：${esc(b.saveDir)}` : ''}</small></span>${icon('next')}</button>`;
  const catHtml = (c, depth) => `<div class="ds-cat"><div class="ds-head">${icon('folder')}<b>${esc(c.name)}</b>
      <button class="btn btn-sm" data-addb="${c.id}">${icon('plus')}書類</button>${depth < 3 ? `<button class="btn btn-sm" data-addc="${c.id}">${icon('plus')}中に分ける</button>` : ''}
      <button class="btn btn-sm btn-ghost" data-ren="${c.id}" aria-label="「${esc(c.name)}」の名前を変える">${icon('edit')}</button><button class="btn btn-sm btn-ghost" data-delc="${c.id}" aria-label="「${esc(c.name)}」を消す">${icon('trash')}</button></div>
    <div class="ds-btns">${d.buttons.filter((b) => b.categoryId === c.id).map(btnRow).join('')}</div>
    ${d.categories.filter((x) => x.parentId === c.id).map((x) => catHtml(x, depth + 1)).join('')}</div>`;
  const loose = d.buttons.filter((b) => !b.categoryId || !d.categories.some((c) => c.id === b.categoryId));
  view.innerHTML = `<p class="lead-note">${icon('bulb')}「業務 → 書類 → ひな形」の順に選べるように、ここで並びと書類を決めます。書類ごとに、ひな形・保存先・確認の要る/要らない などを決められます。</p>
    <div class="btn-row"><button class="btn btn-primary" data-addb="">${icon('plus')}書類ボタンを足す</button><button class="btn" data-addc="">${icon('plus')}業務カテゴリーを足す</button><button class="btn" id="to-tpl">${icon('upload')}法人のひな形を登録する</button></div>
    <section class="section"><h3 class="section-title">${icon('folder')}業務と書類</h3><div class="ds-tree">${d.categories.filter((c) => !c.parentId).map((c) => catHtml(c, 1)).join('')}</div></section>
    ${loose.length ? `<section class="section"><h3 class="section-title">${icon('doc')}どの業務にも入っていない書類</h3><div class="ds-btns">${loose.map(btnRow).join('')}</div></section>` : ''}
    <p class="entry-foot"><button class="linklike" id="std">標準の並びと 標準ひな形を、入れ直す（消したものが戻ります）</button></p>`;
  const reload = () => go('/docset', { replace: true, force: true });
  $('#to-tpl').onclick = () => go('/templates');
  $('#std').onclick = (e) => UI.busy(e.currentTarget, async () => { await api('/doc-settings/standard', { method: 'POST' }); UI.toast('標準を入れ直しました'); reload(); });
  view.onclick = async (e) => {
    const t = (k) => e.target.closest(`[data-${k}]`)?.dataset[k];
    try {
      if (t('edit')) return go(`/docset/b/${t('edit')}`);
      if (t('addb') !== undefined) return go(`/docset/b/new${t('addb') ? `?c=${t('addb')}` : ''}`);
      if (t('addc') !== undefined) { const name = await ask('業務カテゴリーを足す', 'カテゴリーの名前（例：保育の記録）'); if (!name) return; await api('/doc-categories', { body: { name, parentId: t('addc') || null } }); return reload(); }
      if (t('ren')) { const c = d.categories.find((x) => x.id === t('ren')); const name = await ask('名前を変える', 'カテゴリーの名前', c.name); if (!name) return; await api(`/doc-categories/${c.id}`, { method: 'PUT', body: { name, parentId: c.parentId } }); return reload(); }
      if (t('delc')) { const c = d.categories.find((x) => x.id === t('delc')); if (!(await UI.confirm(`「${c.name}」を消しますか？`, '中のカテゴリーも消えます。書類ボタンは消えずに、「どの業務にも入っていない書類」に残ります。', '消す', true))) return; await api(`/doc-categories/${c.id}`, { method: 'DELETE' }); return reload(); }
    } catch (er) { UI.error(er); }
  };
  return () => { view.onclick = null; };
}

/** 書類ボタン 1 つの設定 */
export async function docButtonView({ id }, view) {
  const d = await api('/doc-settings'); const isNew = id === 'new';
  const cur = isNew ? { name: '', note: '', categoryId: new URLSearchParams(location.search).get('c') || '', templateId: null, stdKey: '', level: 'all', userIds: [], nurseryId: null, instruction: '', inputs: [], refs: { materials: [], folders: [] }, saveDir: '', needReview: false, needGrounding: false, published: true, sort: 0 }
    : d.buttons.find((b) => b.id === id);
  if (!cur) { view.innerHTML = UI.empty('見つかりませんでした'); return; }
  let inputs = cur.inputs.map((i) => ({ ...i }));
  const catOpts = (parent, depth) => d.categories.filter((c) => (c.parentId ?? null) === parent).map((c) => `<option value="${c.id}" ${c.id === cur.categoryId ? 'selected' : ''}>${'　'.repeat(depth)}${esc(c.name)}</option>${catOpts(c.id, depth + 1)}`).join('');
  const tplVal = cur.templateId ? `t:${cur.templateId}` : cur.stdKey ? `s:${cur.stdKey}` : '';
  const inputRows = () => inputs.map((x, i) => `<div class="ds-input"><input class="input" data-il="${i}" value="${esc(x.label)}" maxlength="30" placeholder="項目（例：起きた時間）" aria-label="項目 ${i + 1}">
      <input class="input" data-iq="${i}" value="${esc(x.question)}" maxlength="80" placeholder="聞き方（例：何時ごろですか？）" aria-label="聞き方 ${i + 1}">
      <input class="input" data-iw="${i}" value="${esc((x.words ?? []).join('、'))}" maxlength="200" placeholder="メモにこの言葉があれば聞かない（例：時、午前）" aria-label="聞かない言葉 ${i + 1}">
      <button type="button" class="btn btn-ghost btn-icon" data-idel="${i}" aria-label="この項目を消す">${icon('trash')}</button></div>`).join('');
  view.innerHTML = `<form id="bf" class="card"><h2>${icon('doc')}${isNew ? '書類ボタンを足す' : '書類ボタンの設定'}</h2>
    <div class="field"><label for="b-name">書類の名前</label><input class="input" id="b-name" maxlength="60" value="${esc(cur.name)}" required placeholder="例：ヒヤリハット報告"></div>
    <div class="field"><label for="b-note">ひとこと説明 <span class="hint">えらぶ画面に出ます</span></label><input class="input" id="b-note" maxlength="200" value="${esc(cur.note)}"></div>
    <div class="row"><div class="field"><label for="b-cat">業務カテゴリー</label><select class="input" id="b-cat"><option value="">（どこにも入れない）</option>${catOpts(null, 0)}</select></div>
      <div class="field"><label for="b-tpl">ひな形</label><select class="input" id="b-tpl"><option value="">決めない（書くときに、確かめてから作る）</option>
        <optgroup label="標準のひな形（運営者が用意）">${d.standards.map((s) => `<option value="s:${s.key}" ${tplVal === 's:' + s.key ? 'selected' : ''}>${esc(s.name)}（${KIND[s.kind]}）</option>`).join('')}</optgroup>
        <optgroup label="法人のひな形">${d.templates.map((t) => `<option value="t:${t.id}" ${tplVal === 't:' + t.id ? 'selected' : ''}>${esc(t.name)}（${KIND[t.kind]}）</option>`).join('')}</optgroup></select></div></div>
    <p class="tiny muted">法人のひな形は「書式」から登録できます。ここで選べば、標準のひな形から差し替えられます。</p>

    <h3 class="section-title">${icon('users')}使える人</h3>
    <div class="row"><div class="field"><label for="b-level">役割</label><select class="input" id="b-level">${Object.entries(d.levels).map(([k, v]) => `<option value="${k}" ${k === cur.level ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
      <div class="field"><label for="b-nur">園</label><select class="input" id="b-nur"><option value="">すべての園</option>${d.nurseries.map((n) => `<option value="${n.id}" ${n.id === cur.nurseryId ? 'selected' : ''}>${esc(n.name)} だけ</option>`).join('')}</select></div></div>
    <details ${cur.userIds.length ? 'open' : ''}><summary>名指しで使えるようにするアカウント（${cur.userIds.length}）</summary><div class="ds-pickers">${d.users.map((u) => `<label class="check"><input type="checkbox" data-u="${u.id}" ${cur.userIds.includes(u.id) ? 'checked' : ''}>${esc(u.name)}<small class="muted">${esc(u.nursery)}</small></label>`).join('')}</div></details>

    <h3 class="section-title">${icon('sparkle')}AI の使い方</h3>
    <div class="field"><label for="b-inst">AI への指示 <span class="hint">この書類の書き方の決まり</span></label><textarea class="input" id="b-inst" rows="3" maxlength="2000" placeholder="例：事実と考えを分けて書く。">${esc(cur.instruction)}</textarea></div>
    <div class="field"><label>入力項目 <span class="hint">メモに足りないときだけ、AI が聞きます</span></label><div class="ds-inputs" id="b-inputs">${inputRows()}</div>
      <div class="btn-row" style="margin-top:8px"><button type="button" class="btn btn-sm" id="b-addin">${icon('plus')}項目を足す</button></div></div>
    <details ${cur.refs.materials.length || cur.refs.folders.length ? 'open' : ''}><summary>参照する資料（${cur.refs.materials.length + cur.refs.folders.length}）</summary>
      <p class="tiny muted">えらんだ資料の中から、関係するところを AI が参考にします（書く人が見てよい資料だけ）。</p>
      <div class="ds-pickers">${d.materials.length ? d.materials.map((m) => `<label class="check"><input type="checkbox" data-m="${m.id}" ${cur.refs.materials.includes(m.id) ? 'checked' : ''}>${esc(m.title)}</label>`).join('') : '<span class="muted small">登録されている資料が ありません</span>'}</div>
      <div class="field" style="margin-top:8px"><label for="b-fold">参照するフォルダ <span class="hint">保存先の中の場所。1 行に 1 つ（例：資料/安全）</span></label><textarea class="input" id="b-fold" rows="2">${esc(cur.refs.folders.join('\n'))}</textarea></div></details>

    <h3 class="section-title">${icon('folder')}できあがったあと</h3>
    <div class="field"><label for="b-dir">保存先のフォルダ <span class="hint">「完成書類」の中。空なら、書いた人がそのつど選びます</span></label><input class="input" id="b-dir" maxlength="120" value="${esc(cur.saveDir)}" placeholder="例：ヒヤリハット"></div>
    <label class="check"><input type="checkbox" id="b-review" ${cur.needReview ? 'checked' : ''}>園長・主任への確認依頼を要る にする<small class="muted">（監査・契約・購買など）</small></label>
    <label class="check"><input type="checkbox" id="b-ground" ${cur.needGrounding ? 'checked' : ''}>裏付けチェックをする<small class="muted">（本部向けの書類など。メモにない数字・名前・発言に印）</small></label>
    <p class="tiny muted">裏付けチェックは、言葉を照らし合わせるだけなので、完全ではありません（見のがしがあります）。</p>
    <label class="check"><input type="checkbox" id="b-pub" ${cur.published ? 'checked' : ''}>使えるようにする</label>
    <div class="actionbar"><span class="save-state"></span>${isNew ? '' : `<button type="button" class="btn btn-danger" id="b-del">${icon('trash')}消す</button>`}<button type="button" class="btn" id="b-back">やめる</button><button class="btn btn-primary btn-lg">${icon('check')}保存</button></div></form>`;
  const readInputs = () => inputs.map((x, i) => ({ key: x.key, label: $(`[data-il="${i}"]`, view).value.trim(), question: $(`[data-iq="${i}"]`, view).value.trim(), words: $(`[data-iw="${i}"]`, view).value.split(/[、,，\s]+/).filter(Boolean), required: true }));
  const redraw = () => { $('#b-inputs', view).innerHTML = inputRows(); };
  $('#b-addin', view).onclick = () => { inputs = [...readInputs(), { label: '', question: '', words: [], required: true }]; redraw(); $$('[data-il]', view).pop()?.focus(); };
  $('#b-inputs', view).onclick = (e) => { const x = e.target.closest('[data-idel]'); if (x) { inputs = readInputs(); inputs.splice(+x.dataset.idel, 1); redraw(); } };
  $('#b-back', view).onclick = () => go('/docset');
  $('#b-del', view)?.addEventListener('click', async () => { if (!(await UI.confirm('この書類ボタンを消しますか？', 'もう作った書類は残ります。', '消す', true))) return; try { await api(`/doc-buttons/${id}`, { method: 'DELETE' }); UI.toast('消しました'); go('/docset', { force: true }); } catch (er) { UI.error(er); } });
  $('#bf', view).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
    const tv = $('#b-tpl', view).value;
    const body = { name: $('#b-name', view).value, note: $('#b-note', view).value, categoryId: $('#b-cat', view).value || null, templateId: tv.startsWith('t:') ? tv.slice(2) : null, stdKey: tv.startsWith('s:') ? tv.slice(2) : '',
      level: $('#b-level', view).value, nurseryId: $('#b-nur', view).value || null, userIds: $$('[data-u]:checked', view).map((x) => x.dataset.u), instruction: $('#b-inst', view).value, inputs: readInputs().filter((x) => x.label),
      refs: { materials: $$('[data-m]:checked', view).map((x) => x.dataset.m), folders: $('#b-fold', view).value.split('\n').map((x) => x.trim()).filter(Boolean) }, saveDir: $('#b-dir', view).value,
      needReview: $('#b-review', view).checked, needGrounding: $('#b-ground', view).checked, published: $('#b-pub', view).checked, sort: cur.sort };
    await api(isNew ? '/doc-buttons' : `/doc-buttons/${id}`, { method: isNew ? 'POST' : 'PUT', body });
    UI.toast('保存しました'); go('/docset', { force: true });
  }); };
}
