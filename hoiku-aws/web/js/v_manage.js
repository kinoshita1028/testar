// 整える画面：資料、書式、園・クラス・職員、設定、利用のようす。
import { S, $, $$, esc, api, go, UI, Shell, loadMe, isLeader, isHq, unlocked, fmtWhen, ROLE, icon, mascot } from './core.js';

const AUD = { all: 'みんな', leaders: '園長・主任まで', hq: '本部だけ' };
const scopeFields = (nurseries, withAudience) => `
  ${isHq() ? `<div class="field"><label for="m-n">どこの資料・書式？</label><select class="input" id="m-n" name="nurseryId"><option value="">法人全体（すべての園）</option>${nurseries.map((n) => `<option value="${n.id}">${esc(n.name)} だけ</option>`).join('')}</select></div>` : ''}
  ${withAudience ? `<div class="field"><label for="m-a">だれが見てよい？ <span class="hint">AI も、その人が見てよい資料だけを読みます</span></label><select class="input" id="m-a" name="audience"><option value="all">みんな（保育士も）</option><option value="leaders">園長・主任まで</option>${isHq() ? '<option value="hq">本部だけ</option>' : ''}</select></div>` : ''}`;

/* ================= 資料 ================= */
export async function materialsView(_p, view) {
  const [d, ns] = await Promise.all([api('/materials'), isHq() ? api('/nurseries') : { nurseries: [] }]);
  const row = (m) => `<button class="item" data-id="${m.id}"><span class="ti" style="background:var(--cr-brown)">${icon(m.status === 'failed' ? 'alert' : 'book')}</span><span class="body"><span class="t">${esc(m.title)}${m.status === 'failed' ? '<span class="chip st-bad">読み取れず</span>' : ''}</span><span class="m">${esc(m.kind)}${m.fiscal_year ? '・' + m.fiscal_year + '年度' : ''}・${esc(m.nursery || '法人全体')}・${AUD[m.audience]}</span></span>${icon('next')}</button>`;
  view.innerHTML = `<p class="lead-note">${icon('bulb')}ここにある資料を AI が読んで、相談に答えます。${d.canRegister ? '年間計画・行事の担当表・マニュアル・保育方針などを登録してください。' : '登録は、園長・主任・本部の人が行います。'}</p>
    ${d.canRegister ? `<div class="btn-row"><button class="btn btn-primary btn-lg" id="add" style="flex:2">${icon('upload')}資料を登録する</button><button class="btn" id="zip" style="flex:1">${icon('archive')}フォルダごと（ZIP）</button></div>` : ''}
    <section class="section"><h3 class="section-title">${icon('folder')}登録されている資料（${d.materials.length}）</h3>
    ${d.materials.length ? `<div class="list">${d.materials.map(row).join('')}</div>` : UI.empty('まだ資料が ありません', d.canRegister ? '上のボタンから登録してください。' : '')}</section>`;
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/materials/${b.dataset.id}`); });
  $('#add')?.addEventListener('click', () => {
    const m = UI.modal('資料を登録する', `<form id="mf"><div class="field"><label for="m-f">ファイル <span class="hint">Excel・Word・PDF・テキスト（20MB まで）</span></label><input class="input" type="file" id="m-f" name="file" accept=".xlsx,.docx,.pdf,.txt,.md,.csv" required></div>
      <div class="field"><label for="m-t">資料の名前</label><input class="input" id="m-t" name="title" maxlength="80" placeholder="例：2026年度 年間行事計画"></div>
      <div class="row"><div class="field"><label for="m-k">種類</label><select class="input" id="m-k" name="kind"><option value="">（ファイル名から自動）</option>${d.kinds.map((k) => `<option>${esc(k)}</option>`).join('')}</select></div>
      <div class="field"><label for="m-y">年度 <span class="hint">年度がある資料だけ</span></label><select class="input" id="m-y" name="fiscalYear"><option value="">（なし）</option>${[S.fiscalYear + 1, S.fiscalYear, S.fiscalYear - 1].map((y) => `<option value="${y}" ${y === S.fiscalYear ? 'selected' : ''}>${y}年度</option>`).join('')}</select></div></div>
      ${scopeFields(ns.nurseries, true)}
      <p class="tiny">個人情報（園児の名前や家庭のこと）が多い資料は、登録しないでください。</p>
      <div class="btn-row end"><button class="btn btn-primary btn-lg" id="m-go">${icon('upload')}登録する</button></div></form>`, { sticky: true });
    $('#m-f', m.el).onchange = (e) => { const f = e.target.files[0]; if (f && !$('#m-t', m.el).value) $('#m-t', m.el).value = f.name.replace(/\.[a-z0-9]+$/i, ''); };
    $('#mf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#m-go', m.el), async () => {
      const r = await api('/materials', { form: new FormData(e.target) }); m.close();
      if (r.material.status === 'failed') UI.toast(r.material.note || '読み取れませんでした', true); else UI.toast('登録しました。AI が読めるようになりました');
      go('/materials', { replace: true });
    }); };
  });
  $('#zip')?.addEventListener('click', () => {
    const m = UI.modal('フォルダごと取り込む', `<div class="notice small">${icon('bulb')}<div><b>Google ドライブ・OneDrive のフォルダを、そのまま取り込めます。</b><br>1. ドライブ／OneDrive で、取り込みたいフォルダを右クリックして「ダウンロード」を選ぶ（ZIP ファイルになります）<br>2. その ZIP を、下で選ぶ</div></div>
      <form id="zf"><div class="field"><label for="z-f">ZIP ファイル <span class="hint">60MB まで・中の Excel / Word / PDF / テキストを読みます</span></label><input class="input" type="file" id="z-f" name="file" accept=".zip" required></div>
      ${scopeFields(ns.nurseries, true)}
      <div class="btn-row end"><button class="btn btn-primary btn-lg" id="z-go">${icon('archive')}取り込む</button></div></form><div id="z-res"></div>`, { sticky: true });
    $('#zf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#z-go', m.el), async () => {
      $('#z-res', m.el).innerHTML = UI.loading('読み取っています…（少し時間がかかります）');
      const r = await api('/materials/zip', { form: new FormData(e.target) }).catch((er) => { $('#z-res', m.el).innerHTML = ''; throw er; });
      $('#z-res', m.el).innerHTML = `<h3>${r.results.length} 件を取り込みました</h3><ul class="plain">${r.results.map((x) => `<li>${x.status === 'failed' ? '⚠️' : '✅'} ${esc(x.title)}${x.status === 'failed' ? `<br><span class="tiny">${esc(x.note ?? '')}</span>` : ''}</li>`).join('')}</ul>${r.skipped.map((s) => `<p class="tiny">${esc(s)}</p>`).join('')}<div class="btn-row end"><button class="btn btn-primary" data-close>とじる</button></div>`;
      m.done.then(() => go('/materials', { replace: true }));
    }); };
  });
}
export async function materialView({ id }, view) {
  const d = await api(`/materials/${id}`); const m = d.material; Shell.title(m.title);
  view.innerHTML = `<div class="card"><h2>${icon('book')}${esc(m.title)}</h2>
    <p class="muted small">${esc(m.kind)}${m.fiscal_year ? '・' + m.fiscal_year + '年度' : ''}・${AUD[m.audience]}が見られます・${esc(m.filename)}</p>
    ${m.status === 'failed' ? `<div class="notice danger small">${icon('alert')}<div><b>この資料は読み取れませんでした。</b><br>${esc(m.note)}</div></div>` : `<p class="small">AI は、この資料を ${m.chunk_count} か所に分けて読んでいます。下が、AI に見えている中身です。</p>`}
    <div class="btn-row"><a class="btn" href="/api/materials/${m.id}/file" download>${icon('file')}元のファイル</a>${m.canManage ? `<button class="btn btn-danger" id="del">${icon('trash')}消す</button>` : ''}</div></div>
    ${d.chunks.length ? `<section class="section"><h3 class="section-title">${icon('search')}AI に見えている中身</h3><div class="chunks">${d.chunks.map((c) => `<div class="chunk"><small>${esc(c.locator || c.heading || '')}</small><p>${esc(c.body)}</p></div>`).join('')}</div></section>` : ''}`;
  $('#del')?.addEventListener('click', async () => { if (await UI.confirm('この資料を消しますか？', '消すと、AI はこの資料を読めなくなります。', '消す', true)) { try { await api(`/materials/${m.id}`, { method: 'DELETE' }); UI.toast('消しました'); go('/materials', { replace: true }); } catch (e) { UI.error(e); } } });
}

/* ================= 書式 ================= */
export async function templatesView(_p, view) {
  const [d, ns] = await Promise.all([api('/templates'), isHq() ? api('/nurseries') : { nurseries: [] }]);
  view.innerHTML = `<p class="lead-note">${icon('bulb')}園でいま使っている Excel・Word の書式を、そのまま登録できます。書類を作ると、同じ書式に記入されたファイルが出てきます。</p>
    <button class="btn btn-primary btn-lg btn-block" id="add">${icon('upload')}書式を登録する</button>
    <section class="section"><h3 class="section-title">${icon('layout')}登録されている書式（${d.templates.length}）</h3>
    ${d.templates.length ? `<div class="list">${d.templates.map((t) => `<button class="item" data-id="${t.id}"><span class="ti" style="background:var(--cr-blue)">${icon('layout')}</span><span class="body"><span class="t">${esc(t.name)}${t.published ? '<span class="chip ok">使える</span>' : '<span class="chip draft">準備中</span>'}</span><span class="m">${t.kind === 'xlsx' ? 'Excel' : 'Word'}・記入する欄 ${t.field_count}・${esc(t.nursery || '法人共通')}</span></span>${icon('next')}</button>`).join('')}</div>` : UI.empty('まだ書式が ありません', '上のボタンから登録してください。')}</section>`;
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/templates/${b.dataset.id}`); });
  $('#add').onclick = () => {
    const m = UI.modal('書式を登録する', `<form id="tf"><div class="field"><label for="t-f">書式のファイル <span class="hint">Excel（.xlsx）か Word（.docx）</span></label><input class="input" type="file" id="t-f" name="file" accept=".xlsx,.docx" required></div>
      <div class="field"><label for="t-n">書式の名前</label><input class="input" id="t-n" name="name" maxlength="60" placeholder="例：保育日誌"></div>
      ${scopeFields(ns.nurseries, false)}
      <div class="notice small">${icon('bulb')}<div>「日付」「ねらい」などの見出しのとなりの空いた欄を、自動で見つけます。<br>うまく見つからないときは、書式の入れたい所に <b>{{ねらい}}</b> のように目印を書いてから登録してください。</div></div>
      <div class="btn-row end"><button class="btn btn-primary btn-lg" id="t-go">${icon('upload')}登録して、欄を確かめる</button></div></form>`, { sticky: true });
    $('#t-f', m.el).onchange = (e) => { const f = e.target.files[0]; if (f && !$('#t-n', m.el).value) $('#t-n', m.el).value = f.name.replace(/\.[a-z0-9]+$/i, ''); };
    $('#tf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#t-go', m.el), async () => { const r = await api('/templates', { form: new FormData(e.target) }); m.close(); go(`/templates/${r.id}`); }); };
  };
}
export async function templateView({ id }, view) {
  const d = await api(`/templates/${id}`); const t = d.template; Shell.title(t.name);
  const can = t.canManage;
  const frow = (f, i) => `<div class="tf-row" data-i="${i}"><div class="tf-where">${esc(f.where)}</div>
    <div class="row"><div class="field"><label>欄の名前</label><input class="input" data-k="label" value="${esc(f.label)}" ${can ? '' : 'disabled'}></div>
    <div class="field"><label>入れ方</label><select class="input" data-k="mode" ${can ? '' : 'disabled'}><option value="ai" ${f.kind === 'text' && f.ai ? 'selected' : ''}>AI がメモから整える</option><option value="text" ${f.kind === 'text' && !f.ai ? 'selected' : ''}>自分で書く</option><option value="auto" ${f.kind === 'auto' ? 'selected' : ''}>自動で入れる</option></select></div>
    <div class="field tf-auto" ${f.kind === 'auto' ? '' : 'hidden'}><label>何を入れる？</label><select class="input" data-k="autoSource" ${can ? '' : 'disabled'}>${Object.entries(d.autoLabels).map(([k, l]) => `<option value="${k}" ${f.autoSource === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></div></div>`;
  view.innerHTML = `<div class="card"><h2>${icon('layout')}${esc(t.name)}</h2>
    <p class="muted small">${t.kind === 'xlsx' ? 'Excel' : 'Word'}の書式・${esc(t.filename)}</p>
    ${t.published ? `<div class="notice ok small">${icon('check')}<div>この書式は、園の人が使えるようになっています。</div></div>` : `<div class="notice warn small">${icon('alert')}<div><b>まだ準備中です。</b>下の欄を確かめて、「ためしに記入」で場所を見てから、「使えるようにする」を押してください。</div></div>`}
    ${(t.notices ?? []).map((n) => `<p class="tiny">・${esc(n)}</p>`).join('')}
    ${can ? `<div class="field"><label for="tn">書式の名前</label><input class="input" id="tn" value="${esc(t.name)}" maxlength="60"></div>` : ''}
    <div class="btn-row"><a class="btn" href="/api/templates/${t.id}/file" download>${icon('file')}元の書式</a>${can ? `<a class="btn" href="/api/templates/${t.id}/sample" download id="sample">${icon('search')}ためしに記入したファイル</a>` : ''}</div></div>
    <section class="section"><h3 class="section-title">${icon('edit')}記入する欄（${t.fields.length}）</h3>
    <p class="small muted">書式から見つけた欄です。名前と入れ方を、必要なら直してください。</p>
    <div id="fields">${t.fields.map(frow).join('')}</div></section>
    ${can ? `<div class="actionbar"><button class="btn btn-danger btn-icon" id="del" aria-label="書式を消す">${icon('trash')}</button><button class="btn" id="save">${icon('check')}保存</button><button class="btn btn-primary" id="pub">${t.published ? '使うのを止める' : `${icon('sparkle')}使えるようにする`}</button></div>` : ''}`;
  if (!can) return;
  let dirty = false;
  $('#fields').addEventListener('change', (e) => { dirty = true; const r = e.target.closest('.tf-row'); if (e.target.dataset.k === 'mode') $('.tf-auto', r).hidden = e.target.value !== 'auto'; });
  $('#sample').addEventListener('click', (e) => { if (dirty) { e.preventDefault(); UI.toast('先に「保存」を押してください', true); } });
  const body = (published) => ({ name: $('#tn').value.trim(), published, fields: $$('.tf-row', view).map((r) => { const f = t.fields[+r.dataset.i]; const mode = $('[data-k=mode]', r).value; return { key: f.key, label: $('[data-k=label]', r).value, kind: mode === 'auto' ? 'auto' : 'text', ai: mode === 'ai', autoSource: $('[data-k=autoSource]', r).value, input: f.input }; }) });
  $('#save').onclick = (e) => UI.busy(e.currentTarget, async () => { await api(`/templates/${t.id}`, { method: 'PUT', body: body(t.published) }); dirty = false; UI.toast('保存しました'); });
  $('#pub').onclick = (e) => UI.busy(e.currentTarget, async () => { await api(`/templates/${t.id}`, { method: 'PUT', body: body(!t.published) }); UI.toast(t.published ? '使うのを止めました' : '使えるようにしました'); go(`/templates/${t.id}`, { replace: true }); });
  $('#del').onclick = async () => { if (await UI.confirm('この書式を消しますか？', 'この書式で作った書類は残りますが、ファイルは作れなくなります。', '消す', true)) { try { await api(`/templates/${t.id}`, { method: 'DELETE' }); UI.toast('消しました'); go('/templates', { replace: true }); } catch (e) { UI.error(e); } } };
}

/* ================= 園・クラス・職員 ================= */
function showPassword(u, title = '登録しました') {
  return UI.modal(title, `<p><b>${esc(u.name)}</b> さんに、次の 3 つを伝えてください。</p>
    <dl class="pw-card"><div><dt>法人コード</dt><dd>${esc(S.org.code)}</dd></div><div><dt>ログインID</dt><dd>${esc(u.loginId)}</dd></div><div><dt>はじめのパスワード</dt><dd class="pw">${esc(u.initialPassword)}</dd></div></dl>
    <p class="tiny">このパスワードは、いま 1 回だけ表示されます。本人が はじめてログインしたときに、自分のパスワードに変えてもらいます。</p>
    <div class="btn-row end"><button class="btn btn-primary" data-close autofocus>伝えました</button></div>`, { sticky: true }).done;
}
export async function peopleView(_p, view) {
  const sp = new URLSearchParams(location.search); const tab = sp.get('t') ?? 'users';
  const ns = (await api('/nurseries')).nurseries; const nid = isHq() ? (sp.get('n') ?? '') : S.me.nurseryId;
  const tabs = [['users', '職員'], ['classes', 'クラス'], ...(isHq() ? [['nurseries', '園']] : [])];
  const head = `<div class="tabs">${tabs.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>
    ${isHq() && tab !== 'nurseries' ? `<div class="field"><select class="input" id="nsel" aria-label="園"><option value="">すべての園${tab === 'users' ? 'と本部' : ''}</option>${ns.map((n) => `<option value="${n.id}" ${n.id === nid ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}`;
  const reload = () => go(location.pathname + location.search, { replace: true });
  const nav = () => { $$('.tabs button', view).forEach((b) => { b.onclick = () => go(`/people?t=${b.dataset.t}${nid && isHq() ? '&n=' + nid : ''}`, { replace: true }); }); $('#nsel')?.addEventListener('change', (e) => go(`/people?t=${tab}&n=${e.target.value}`, { replace: true })); };

  if (tab === 'nurseries') {
    view.innerHTML = `${head}<div class="list">${ns.map((n) => `<button class="item" data-id="${n.id}" data-name="${esc(n.name)}"><span class="ti" style="background:var(--cr-orange)">${icon('home')}</span><span class="body"><span class="t">${esc(n.name)}</span><span class="m">職員 ${n.staff} 人</span></span>${icon('edit')}</button>`).join('')}</div><div class="section"><button class="btn btn-primary btn-block" id="add">${icon('plus')}園をふやす</button></div>`;
    nav();
    const edit = (n) => { const m = UI.modal(n ? '園の名前を変える' : '園をふやす', `<form id="nf"><div class="field"><label for="nn">園の名前</label><input class="input" id="nn" maxlength="60" value="${esc(n?.name ?? '')}" required autofocus></div><div class="btn-row end"><button class="btn btn-primary">決める</button></div></form>`);
      $('#nf', m.el).onsubmit = async (e) => { e.preventDefault(); try { await api(n ? `/nurseries/${n.id}` : '/nurseries', { method: n ? 'PUT' : 'POST', body: { name: $('#nn', m.el).value } }); m.close(); reload(); } catch (er) { UI.error(er); } }; };
    $('#add').onclick = () => edit(null); $$('.item', view).forEach((b) => { b.onclick = () => edit({ id: b.dataset.id, name: b.dataset.name }); });
    return;
  }
  const users = (await api(`/users?nurseryId=${nid}`)).users;
  if (tab === 'classes') {
    const fy = Number(sp.get('fy')) || S.fiscalYear;
    const d = await api(`/classes?fy=${fy}&nurseryId=${nid}`);
    view.innerHTML = `${head}<div class="seg" style="margin-bottom:14px">${[S.fiscalYear, S.fiscalYear + 1].map((y) => `<button class="${y === fy ? 'on' : ''}" data-fy="${y}">${y}年度</button>`).join('')}</div>
      ${d.classes.length ? `<div class="list">${d.classes.map((c, i) => `<button class="item" data-i="${i}"><span class="ti" style="background:var(--cr-yellow)">${icon('flag')}</span><span class="body"><span class="t">${esc(c.name)}${c.age ? `<span class="chip std">${esc(c.age)}</span>` : ''}</span><span class="m">${isHq() ? esc(c.nursery) + '・' : ''}${c.headcount} 人・担任：${c.staff.map((s) => esc(s.name)).join('、') || '（未登録）'}</span></span>${icon('edit')}</button>`).join('')}</div>` : UI.empty(`${fy}年度のクラスは まだありません`, '下のボタンから登録するか、前の年度から写せます。')}
      <div class="section btn-row"><button class="btn btn-primary" id="add" style="flex:2">${icon('plus')}クラスをふやす</button>${!d.classes.length && (nid || !isHq()) ? `<button class="btn" id="copy" style="flex:1">${icon('copy')}${fy - 1}年度から写す</button>` : ''}</div>`;
    nav(); $$('[data-fy]', view).forEach((b) => { b.onclick = () => go(`/people?t=classes&fy=${b.dataset.fy}${isHq() && nid ? '&n=' + nid : ''}`, { replace: true }); });
    const edit = (c) => {
      const nurseryId = c?.nursery_id ?? nid; const pool = users.filter((u) => u.nursery_id === (nurseryId || u.nursery_id) && u.status === 'active' && u.role !== 'hq');
      const m = UI.modal(c ? 'クラスを直す' : 'クラスをふやす', `<form id="cf">${isHq() && !c ? `<div class="field"><label for="c-n">園</label><select class="input" id="c-n" required>${ns.map((n) => `<option value="${n.id}" ${n.id === nid ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}
        <div class="row"><div class="field"><label for="c-name">クラスの名前</label><input class="input" id="c-name" maxlength="40" value="${esc(c?.name ?? '')}" placeholder="例：ぱんだ組" required></div><div class="field"><label for="c-age">年齢</label><input class="input" id="c-age" maxlength="20" value="${esc(c?.age ?? '')}" placeholder="例：3歳児"></div><div class="field"><label for="c-h">人数</label><input class="input" id="c-h" inputmode="numeric" value="${c?.headcount ?? ''}"></div></div>
        <div class="field"><label>担任</label><div class="checks">${pool.map((u) => `<label class="check"><input type="checkbox" value="${u.id}" ${c?.staff.some((s) => s.id === u.id) ? 'checked' : ''}><span>${esc(u.name)}</span></label>`).join('') || '<span class="muted small">先に職員を登録してください</span>'}</div></div>
        <div class="btn-row end">${c ? `<button type="button" class="btn btn-danger" id="c-del">消す</button>` : ''}<button class="btn btn-primary">決める</button></div></form>`, { sticky: true });
      $('#cf', m.el).onsubmit = async (e) => { e.preventDefault(); try { await api(c ? `/classes/${c.id}` : '/classes', { method: c ? 'PUT' : 'POST', body: { name: $('#c-name', m.el).value, age: $('#c-age', m.el).value, headcount: $('#c-h', m.el).value, fiscalYear: fy, nurseryId: $('#c-n', m.el)?.value ?? nurseryId, staffIds: $$('.checks input:checked', m.el).map((x) => x.value) } }); m.close(); await loadMe(); reload(); } catch (er) { UI.error(er); } };
      $('#c-del', m.el)?.addEventListener('click', async () => { if (await UI.confirm('このクラスを消しますか？', '作った書類は残ります。', '消す', true)) { try { await api(`/classes/${c.id}`, { method: 'DELETE' }); m.close(); await loadMe(); reload(); } catch (er) { UI.error(er); } } });
    };
    $('#add').onclick = () => edit(null); $$('.item', view).forEach((b) => { b.onclick = () => edit(d.classes[+b.dataset.i]); });
    $('#copy')?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => { const r = await api('/classes/copy-year', { body: { toYear: fy, nurseryId: nid } }); UI.toast(r.copied ? `${r.copied} クラスを写しました` : '前の年度にクラスがありません', !r.copied); reload(); }));
    return;
  }
  // 職員
  const cls = (await api(`/classes?nurseryId=${nid}`)).classes;
  const roles = isHq() ? ['staff', 'chief', 'director', 'hq'] : S.me.role === 'director' ? ['staff', 'chief'] : ['staff'];
  view.innerHTML = `${head}<div class="btn-row"><button class="btn btn-primary" id="add" style="flex:2">${icon('plus')}職員をふやす</button>${S.me.role !== 'chief' ? `<button class="btn" id="imp" style="flex:1">${icon('upload')}表からまとめて</button>` : ''}</div>
    <div class="list" style="margin-top:16px">${users.map((u, i) => `<button class="item ${u.status !== 'active' ? 'stopped' : ''}" data-i="${i}"><span class="ti" style="background:var(--cr-${{ hq: 'teal', director: 'red', chief: 'orange', staff: 'sky' }[u.role]})">${icon('user')}</span><span class="body"><span class="t">${esc(u.name)}<span class="chip std">${ROLE[u.role]}</span>${u.is_owner ? '<span class="chip fav">代表管理者</span>' : ''}${u.status !== 'active' ? '<span class="chip st-bad">止めています</span>' : u.must_change ? '<span class="chip draft">まだログインしていません</span>' : ''}</span><span class="m">${esc(u.login_id)}・${esc(u.nursery || '本部')}${u.classes.length ? '・' + u.classes.map((c) => esc(c.name)).join('、') : ''}</span></span>${icon('edit')}</button>`).join('')}</div>`;
  nav();
  const edit = (u) => {
    const canEdit = !u || isHq() || (u.nursery_id === S.me.nurseryId && roles.includes(u.role));
    if (!canEdit) return UI.toast('この人は、本部の人が直します', true);
    const nurseryId = u?.nursery_id ?? nid;
    const m = UI.modal(u ? '職員を直す' : '職員をふやす', `<form id="uf">
      <div class="field"><label for="u-name">名前</label><input class="input" id="u-name" maxlength="40" value="${esc(u?.name ?? '')}" placeholder="例：山田 はな" required></div>
      ${u ? `<p class="small muted">ログインID：<b>${esc(u.login_id)}</b></p>` : `<div class="field"><label for="u-id">ログインID <span class="hint">半角の英数字。例：yamada.hana</span></label><input class="input" id="u-id" maxlength="40" autocapitalize="none" spellcheck="false" pattern="[A-Za-z0-9._\\-]{3,40}" required></div>`}
      <div class="row"><div class="field"><label for="u-role">役割</label><select class="input" id="u-role" ${u?.is_owner ? 'disabled' : ''}>${roles.map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select></div>
      ${isHq() ? `<div class="field" id="u-nw"><label for="u-n">園</label><select class="input" id="u-n">${ns.map((n) => `<option value="${n.id}" ${n.id === nurseryId ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}</div>
      <div class="field" id="u-cw"><label>担当クラス</label><div class="checks" id="u-cls"></div></div>
      ${u && !u.is_owner && u.id !== S.me.id ? `<label class="check"><input type="checkbox" id="u-stop" ${u.status !== 'active' ? 'checked' : ''}><span>使えないようにする（退職・休職など）</span></label>` : ''}
      <div class="btn-row end" style="margin-top:14px">${u ? `<button type="button" class="btn" id="u-reset">${icon('shield')}新しいパスワードを出す</button>` : ''}<button class="btn btn-primary" id="u-go">決める</button></div></form>`, { sticky: true });
    const el = m.el; const sync = () => { const hq = $('#u-role', el).value === 'hq'; if ($('#u-nw', el)) $('#u-nw', el).hidden = hq; $('#u-cw', el).hidden = hq; const n = $('#u-n', el)?.value ?? nurseryId;
      $('#u-cls', el).innerHTML = cls.filter((c) => c.nursery_id === n).map((c) => `<label class="check"><input type="checkbox" value="${c.id}" ${u?.classes.some((x) => x.id === c.id) ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('') || '<span class="muted small">（この園のクラスは まだありません）</span>'; };
    sync(); $('#u-role', el).onchange = sync; $('#u-n', el)?.addEventListener('change', sync);
    $('#uf', el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#u-go', el), async () => {
      const body = { name: $('#u-name', el).value, role: $('#u-role', el).value, nurseryId: $('#u-n', el)?.value ?? nurseryId, classIds: $$('#u-cls input:checked', el).map((x) => x.value) };
      if (u) { body.status = $('#u-stop', el)?.checked ? 'stopped' : 'active'; await api(`/users/${u.id}`, { method: 'PUT', body }); m.close(); UI.toast('直しました'); }
      else { body.loginId = $('#u-id', el).value; const r = await api('/users', { body }); m.close(); await showPassword(r.user); }
      reload();
    }); };
    $('#u-reset', el)?.addEventListener('click', async () => { if (!(await UI.confirm('新しいパスワードを出しますか？', `${u.name} さんの いまのパスワードは使えなくなります。`, '出す'))) return; try { const r = await api(`/users/${u.id}/reset`, { method: 'POST' }); m.close(); await showPassword(r.user, '新しいパスワード'); reload(); } catch (er) { UI.error(er); } });
  };
  $('#add').onclick = () => edit(null); $$('.item', view).forEach((b) => { b.onclick = () => edit(users[+b.dataset.i]); });
  $('#imp')?.addEventListener('click', () => {
    const m = UI.modal('表からまとめて登録する', `<p class="small">Excel などの表から、次の順の列をコピーして、下に貼り付けてください。</p>
      <p class="small"><b>名前 ／ ログインID ／ 役割 ／ 園 ／ クラス</b><br><span class="muted">役割は「保育士・主任・園長・本部」。クラスは空でも大丈夫です。</span></p>
      <textarea class="input" id="imp-t" rows="7" placeholder="山田 はな	yamada.hana	保育士	みほん第一保育園	ぱんだ組"></textarea>
      <div class="btn-row end" style="margin-top:12px"><button class="btn btn-primary" id="imp-go">登録する</button></div><div id="imp-res"></div>`, { wide: true, sticky: true });
    $('#imp-go', m.el).onclick = (e) => UI.busy(e.currentTarget, async () => {
      const r = await api('/users/import', { body: { text: $('#imp-t', m.el).value } });
      $('#imp-res', m.el).innerHTML = `<h3>${r.created.length} 人を登録しました</h3>${r.created.length ? `<p class="tiny">はじめのパスワードは、いま 1 回だけ表示されます。写して、本人に伝えてください（法人コード：${esc(S.org.code)}）。</p><div class="table-wrap"><table class="tbl"><tr><th>名前</th><th>ログインID</th><th>はじめのパスワード</th></tr>${r.created.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.loginId)}</td><td class="pw">${esc(u.initialPassword)}</td></tr>`).join('')}</table></div>` : ''}
        ${r.errors.length ? `<div class="notice warn small">${icon('alert')}<div>${r.errors.map((x) => `${x.line} 行目：${esc(x.message)}`).join('<br>')}</div></div>` : ''}<div class="btn-row end"><button class="btn btn-primary" data-close>とじる</button></div>`;
      m.done.then(reload);
    });
  });
}

/* ================= 設定 ================= */
export async function settingsView(_p, view) {
  const u = S.me; const p = u.prefs ?? {};
  let html = `<div class="card"><h2>${icon('user')}${esc(u.name)} さん</h2><p class="muted small">${isHq() ? '本部' : ROLE[u.role] + '・' + esc(u.nurseryName)}・ログインID：${esc(u.loginId)}</p>
      <label class="check"><input type="checkbox" id="quiet" ${p.quiet ? 'checked' : ''}><span><b>しずかモード</b><br><span class="hint">動きと音をへらします（おひるねの時間や、落ち着いて使いたいとき）</span></span></label></div>`;
  if (unlocked('buddy')) html += `<div class="card"><h2>${icon('sparkle')}ホームの なかま</h2><div class="buddies">${['mojapo', 'piyo', 'mimi', 'moko', 'ho'].map((b) => `<button class="buddy ${(p.buddy ?? 'mojapo') === b ? 'on' : ''}" data-b="${b}" aria-label="${b}">${mascot(b, '')}</button>`).join('')}</div></div>`;
  if (unlocked('quick_questions')) html += `<div class="card"><h2>${icon('bulb')}よく聞くこと</h2><p class="small muted" style="margin-top:0">ホームに、ワンタップで聞けるボタンとして出ます（1 行に 1 つ・4 つまで）。</p><textarea class="input" id="qq" rows="4">${esc((p.quickQuestions ?? []).join('\n'))}</textarea><div class="btn-row end" style="margin-top:10px"><button class="btn btn-primary" id="qq-save">保存</button></div></div>`;
  if (unlocked('pin_templates') && !isHq()) { const t = (await api('/templates')).templates.filter((x) => x.published); const pins = new Set(p.pinnedTemplates ?? []);
    html += `<div class="card"><h2>${icon('edit')}よく使う書式</h2><p class="small muted" style="margin-top:0">えらんだ書式が、ホームにボタンとして出ます。</p><div class="checks" id="pins">${t.map((x) => `<label class="check"><input type="checkbox" value="${x.id}" ${pins.has(x.id) ? 'checked' : ''}><span>${esc(x.name)}</span></label>`).join('') || '<span class="muted small">まだ書式がありません</span>'}</div></div>`; }
  html += `<div class="card"><h2>${icon('shield')}パスワードを変える</h2><form id="pf"><input type="text" autocomplete="username" value="${esc(u.loginId)}" hidden>
      <div class="field"><label for="cur">いまのパスワード</label><input class="input" id="cur" type="password" autocomplete="current-password" required></div>
      <div class="field"><label for="nw">新しいパスワード <span class="hint">8 文字以上</span></label><input class="input" id="nw" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="btn-row end"><button class="btn btn-primary">変える</button></div></form></div>`;
  if (isHq()) {
    const st = S.org.settings;
    html += `<div class="card"><h2>${icon('settings')}法人の設定</h2>
      <div class="field"><label for="idle">自動でログアウトするまでの時間 <span class="hint">みんなで使う端末のため</span></label><select class="input" id="idle">${[5, 10, 15, 30, 60].map((m) => `<option value="${m}" ${st.idleMinutes === m ? 'selected' : ''}>${m} 分</option>`).join('')}</select></div>
      <label class="check"><input type="checkbox" id="personal" ${st.allowPersonal ? 'checked' : ''}><span>「自分だけの端末なのでログインしたままにする」を選べるようにする</span></label>
      <label class="check"><input type="checkbox" id="unlock" ${st.unlockAll ? 'checked' : ''}><span>「つかうほど ひらく」を使わず、はじめから全部ひらいておく</span></label>
      <div class="btn-row end" style="margin-top:10px"><button class="btn btn-primary" id="org-save">保存</button></div></div>`;
  }
  if (u.isOwner) html += `<div class="card" id="grants">${UI.loading()}</div>`;
  view.innerHTML = html;

  const pref = async (body, msg) => { try { const r = await api('/prefs', { method: 'PUT', body }); S.me.prefs = r.prefs; if (msg) UI.toast(msg); } catch (e) { UI.error(e); } };
  $('#quiet').onchange = (e) => { document.documentElement.classList.toggle('quiet', e.target.checked); pref({ quiet: e.target.checked }, e.target.checked ? 'しずかモードにしました' : 'しずかモードを やめました'); };
  $$('.buddy', view).forEach((b) => { b.onclick = () => { $$('.buddy', view).forEach((x) => x.classList.toggle('on', x === b)); pref({ buddy: b.dataset.b }, 'なかまを かえました'); }; });
  $('#qq-save')?.addEventListener('click', () => pref({ quickQuestions: $('#qq').value.split('\n').map((x) => x.trim()).filter(Boolean) }, '保存しました'));
  $('#pins')?.addEventListener('change', () => pref({ pinnedTemplates: $$('#pins input:checked').map((x) => x.value) }, 'ホームに置きました'));
  $('#pf').onsubmit = async (e) => { e.preventDefault(); try { await api('/password', { body: { current: $('#cur').value, next: $('#nw').value } }); e.target.reset(); UI.toast('パスワードを変えました'); } catch (er) { UI.error(er); } };
  $('#org-save')?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => { await api('/settings', { method: 'PUT', body: { idleMinutes: +$('#idle').value, allowPersonal: $('#personal').checked, unlockAll: $('#unlock').checked } }); await loadMe(); UI.toast('保存しました'); }));
  if (u.isOwner) grants();

  async function grants() {
    const [us, lg] = await Promise.all([api('/users'), api('/audit/log')]); const hq = us.users.filter((x) => x.role === 'hq' && x.status === 'active');
    const ACT = { audit_open: '相談を開いた', audit_list: '相談の一覧を見た', grant_audit: '相談履歴の権限を付けた', revoke_audit: '相談履歴の権限を外した', user_create: '職員を登録した', user_update: '職員を直した', password_reset: 'パスワードを出し直した', settings_update: '法人の設定を変えた' };
    $('#grants').innerHTML = `<h2>${icon('shield')}相談履歴を読める人（代表管理者だけが決められます）</h2>
      <p class="small muted" style="margin-top:0">本部の画面を使えることと、職員の相談を読めることは別です。ここで認めた人だけが、全職員の相談履歴を読めます。認めた人の名前は、相談の画面で職員に知らされます。</p>
      <div class="checks">${hq.map((x) => `<label class="check"><input type="checkbox" data-u="${x.id}" data-name="${esc(x.name)}" ${x.can_audit ? 'checked' : ''}><span>${esc(x.name)}${x.is_owner ? '（代表管理者）' : ''}</span></label>`).join('')}</div>
      <details class="autos" style="margin-top:14px"><summary>記録（だれが・いつ・何をしたか）</summary><div class="table-wrap"><table class="tbl"><tr><th>いつ</th><th>だれが</th><th>何を</th></tr>${lg.log.map((l) => `<tr><td>${esc(fmtWhen(l.at))}</td><td>${esc(l.actor)}</td><td>${esc(ACT[l.action] ?? l.action)}${l.owner_name ? `（${esc(l.owner_name)} さんの相談）` : ''}</td></tr>`).join('') || '<tr><td colspan="3">まだ ありません</td></tr>'}</table></div></details>`;
    $('#grants').addEventListener('change', async (e) => {
      const cb = e.target.closest('[data-u]'); if (!cb) return; const on = cb.checked; cb.checked = !on;
      const m = UI.modal(on ? '権限を付ける' : '権限を外す', `<p><b>${esc(cb.dataset.name)}</b> さん${on ? 'が、全職員の相談履歴を読めるようになります。' : 'は、相談履歴を読めなくなります。'}</p><form id="gf"><div class="field"><label for="gp">確かめのため、あなたのパスワードを入れてください</label><input class="input" id="gp" type="password" autocomplete="current-password" required autofocus></div><div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">${on ? '付ける' : '外す'}</button></div></form>`);
      $('#gf', m.el).onsubmit = async (ev) => { ev.preventDefault(); try { await api('/grants', { body: { userId: cb.dataset.u, canAudit: on, password: $('#gp', m.el).value } }); m.close(); await loadMe(); Shell.unmount(); UI.toast(on ? '権限を付けました' : '権限を外しました'); go('/settings', { replace: true }); } catch (er) { UI.error(er); } };
    });
  }
}

export async function usageView(_p, view) {
  const d = await api('/usage');
  view.innerHTML = `<p class="lead-note">${icon('bulb')}この 30 日間の、園ごとの使われ方です。数だけを出しています（だれが何を相談したかは、ここには出ません）。</p>
    <div class="table-wrap"><table class="tbl"><tr><th>園</th><th>職員</th><th>相談</th><th>書類</th></tr>${d.nurseries.map((n) => `<tr><td><b>${esc(n.name)}</b></td><td>${n.staff} 人</td><td>${n.consults} 件</td><td>${n.documents} 件</td></tr>`).join('')}</table></div>`;
}
