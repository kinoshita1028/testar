// 整える画面：資料、書式、園・クラス・職員、設定、利用のようす。
import { S, $, $$, esc, api, go, UI, Shell, loadMe, isLeader, isHq, unlocked, fmtWhen, ROLE, icon, mascot } from './core.js';
import { designSettings } from './v_portal.js';
import { remoteMaterialsView, remoteMaterialView } from './v_materials.js';

const AUD = { all: 'みんな', leaders: '園長・主任まで', hq: '本部だけ' };
const scopeFields = (nurseries, withAudience) => `
  ${isHq() ? `<div class="field"><label for="m-n">どこの資料・書式？</label><select class="input" id="m-n" name="nurseryId"><option value="">法人全体（すべての園）</option>${nurseries.map((n) => `<option value="${n.id}">${esc(n.name)} だけ</option>`).join('')}</select></div>` : ''}
  ${withAudience ? `<div class="field"><label for="m-a">だれが見てよい？ <span class="hint">AI も、その人が見てよい資料だけを読みます</span></label><select class="input" id="m-a" name="audience"><option value="all">みんな（保育士も）</option><option value="leaders">園長・主任まで</option>${isHq() ? '<option value="hq">本部だけ</option>' : ''}</select></div>` : ''}`;

/* ================= 資料 ================= */
export async function materialsView(_p, view) {
  const [d, ns] = await Promise.all([api('/materials'), isHq() ? api('/nurseries') : { nurseries: [] }]);
  if (d.remote) return remoteMaterialsView(d, view);   // 保存先がつながっている法人：保存先のフォルダの中身を出す（v_materials.js）
  const row = (m) => `<button class="item" data-id="${m.id}"><span class="ti" style="background:var(--cr-brown)">${icon(m.status === 'failed' ? 'alert' : 'book')}</span><span class="body"><span class="t">${esc(m.title)}${m.status === 'failed' ? '<span class="chip st-bad">読み取れず</span>' : ''}</span><span class="m">${esc(m.kind)}${m.fiscal_year ? '・' + m.fiscal_year + '年度' : ''}・${esc(m.nursery || '法人全体')}・${AUD[m.audience]}</span></span>${icon('next')}</button>`;
  view.innerHTML = `<p class="lead-note">${icon('bulb')}ここにある資料を AI が読んで、相談に答えます。${d.canRegister ? '年間計画・行事の担当表・マニュアル・保育方針などを登録してください。' : '登録は、園長・主任・本部の人が行います。'}</p>
    ${d.canRegister ? `<div class="btn-row mat-add"><button class="btn btn-primary btn-lg" id="add" style="flex:2">${icon('upload')}資料を登録する</button><button class="btn" id="zip" style="flex:1">${icon('archive')}フォルダごと（ZIP）</button></div>
      <button class="btn btn-block drive-btn" id="drive">${icon('link')}ドライブ・OneDrive から取り込む</button>` : ''}
    <section class="section"><h3 class="section-title">${icon('folder')}登録されている資料（${d.materials.length}）</h3>
    ${d.materials.length ? `<div class="list">${d.materials.map(row).join('')}</div>` : UI.empty('まだ資料が ありません', d.canRegister ? '上のボタンから登録してください。' : '')}</section>`;
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/materials/${b.dataset.id}`); });
  $('#drive')?.addEventListener('click', () => go('/connect'));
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
      <form id="zf"><div class="field"><label for="z-f">ZIP ファイル <span class="hint">30MB まで・中の Excel / Word / PDF / テキストを読みます</span></label><input class="input" type="file" id="z-f" name="file" accept=".zip" required></div>
      ${scopeFields(ns.nurseries, true)}
      <div class="btn-row end"><button class="btn btn-primary btn-lg" id="z-go">${icon('archive')}取り込む</button></div></form><div id="z-res"></div>`, { sticky: true });
    $('#zf', m.el).onsubmit = (e) => { e.preventDefault();
      if (($('#z-f', m.el).files[0]?.size ?? 0) > 30 * 1024 * 1024) return UI.toast('ZIP が大きすぎます（30MB まで）。いくつかに分けて、もう一度ためしてください。', true);
      UI.busy($('#z-go', m.el), async () => {
      $('#z-res', m.el).innerHTML = UI.loading('読み取っています…（少し時間がかかります）');
      const r = await api('/materials/zip', { form: new FormData(e.target) }).catch((er) => { $('#z-res', m.el).innerHTML = ''; throw er; });
      $('#z-res', m.el).innerHTML = `<h3>${r.results.length} 件を取り込みました</h3><ul class="plain">${r.results.map((x) => `<li>${x.status === 'failed' ? '⚠️' : '✅'} ${esc(x.title)}${x.status === 'failed' ? `<br><span class="tiny">${esc(x.note ?? '')}</span>` : ''}</li>`).join('')}</ul>${r.skipped.map((s) => `<p class="tiny">${esc(s)}</p>`).join('')}<div class="btn-row end"><button class="btn btn-primary" data-close>とじる</button></div>`;
      m.done.then(() => go('/materials', { replace: true }));
    }); };
  });
}
export async function materialView({ id }, view) {
  const d = await api(`/materials/${id}`); if (d.material.remote) return remoteMaterialView(d, view);
  const m = d.material; Shell.title(m.title);
  view.innerHTML = `<div class="card"><h2>${icon('book')}${esc(m.title)}</h2>
    <p class="muted small">${esc(m.kind)}${m.fiscal_year ? '・' + m.fiscal_year + '年度' : ''}・${AUD[m.audience]}が見られます・${esc(m.filename)}</p>
    ${m.status === 'failed' ? `<div class="notice danger small">${icon('alert')}<div><b>この資料は読み取れませんでした。</b><br>${esc(m.note)}</div></div>` : `<p class="small">AI は、この資料を ${m.chunk_count} か所に分けて読んでいます。下が、AI に見えている中身です。</p>`}
    <div class="btn-row"><a class="btn" href="/api/materials/${m.id}/file" download>${icon('file')}元のファイル</a>${m.canManage ? `<button class="btn" id="rep">${icon('upload')}ファイルを入れ替える</button><button class="btn btn-danger" id="del">${icon('trash')}消す</button>` : ''}</div>
    ${m.canManage ? `<input type="file" id="rep-f" accept=".xlsx,.docx,.pdf,.txt,.md,.csv" hidden><p class="tiny rep-note">年度がかわったときや、中身を直したときは「ファイルを入れ替える」を使うと、名前や見られる人はそのままで、中身だけ新しくなります。</p>` : ''}</div>
    ${d.chunks.length ? `<section class="section"><h3 class="section-title">${icon('search')}AI に見えている中身</h3><div class="chunks">${d.chunks.map((c) => `<div class="chunk"><small>${esc(c.locator || c.heading || '')}</small><p>${esc(c.body)}</p></div>`).join('')}</div></section>` : ''}`;
  // 入れ替え：同じ資料のまま、新しいファイルを読み直してもらう
  $('#rep')?.addEventListener('click', () => $('#rep-f').click());
  $('#rep-f')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    if (f.size > 20 * 1024 * 1024) return UI.toast('ファイルが大きすぎます（20MB まで）。', true);
    if (!(await UI.confirm('ファイルを入れ替えますか？', `「${m.title}」の中身を、「${f.name}」に入れ替えます。前のファイルは残りません。`, '入れ替える'))) return;
    await UI.busy($('#rep'), async () => {
      const form = new FormData(); form.append('file', f);
      let r;
      try { r = await api(`/materials/${m.id}/replace`, { form }); }
      catch (er) { if (er.status === 404) throw new Error('いまは入れ替えができませんでした。この資料を「消す」で消してから、もう一度「資料を登録する」で登録してください。'); throw er; }
      const mat = r.material ?? {};
      if (mat.status === 'failed') UI.toast(mat.note || '新しいファイルを読み取れませんでした', true); else UI.toast('入れ替えました。AI は新しい中身を読みます');
      go(`/materials/${mat.id ?? m.id}`, { replace: true });
    });
  });
  $('#del')?.addEventListener('click', async () => { if (await UI.confirm('この資料を消しますか？', '消すと、AI はこの資料を読めなくなります。', '消す', true)) { try { await api(`/materials/${m.id}`, { method: 'DELETE' }); UI.toast('消しました'); go('/materials', { replace: true }); } catch (e) { UI.error(e); } } });
}

/* ================= 書式 ================= */
export async function templatesView(_p, view) {
  const [d, ns] = await Promise.all([api('/templates'), isHq() ? api('/nurseries') : { nurseries: [] }]);
  view.innerHTML = `<p class="lead-note">${icon('bulb')}園でいま使っている Excel・Word の書式を、そのまま登録できます。書類を作ると、同じ書式に記入されたファイルが出てきます。${isHq() ? ' 登録したあと、<a href="/docset" data-link>書類ボタンの設定</a>で、業務ごとの書類の ひな形に選べます。' : ''}</p>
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
  if (u.shared) return showShared([{ ...u, existed: false }], title);
  return UI.modal(title, `<p><b>${esc(u.name)}</b> さんに、次の 3 つを伝えてください。</p>
    <dl class="pw-card"><div><dt>法人コード</dt><dd>${esc(S.org.code)}</dd></div><div><dt>ログインID</dt><dd>${esc(u.loginId)}</dd></div><div><dt>はじめのパスワード</dt><dd class="pw">${esc(u.initialPassword)}</dd></div></dl>
    <p class="tiny">このパスワードは、いま 1 回だけ表示されます。本人が はじめてログインしたときに、自分のパスワードに変えてもらいます。</p>
    <div class="btn-row end"><button class="btn btn-primary" data-close autofocus>伝えました</button></div>`, { sticky: true }).done;
}
/** 共有アカウント（園ごとに、主任用と職員用を 1 つずつ）の ID とパスワードを見せる */
function showShared(accounts, title = '共有アカウント') {
  const made = accounts.filter((a) => a.initialPassword);
  return UI.modal(title, `${made.length ? `<p>園のみんなに、次のものを伝えてください。<b>同じ ID とパスワードを、みんなで使います。</b></p>` : '<p>この園の共有アカウントは、もう作ってあります。</p>'}
    ${accounts.map((a) => `<h3 class="shared-h">${esc(a.name)}</h3>${a.initialPassword
      ? `<dl class="pw-card"><div><dt>法人コード</dt><dd>${esc(S.org.code)}</dd></div><div><dt>ログインID</dt><dd>${esc(a.loginId)}</dd></div><div><dt>パスワード</dt><dd class="pw">${esc(a.initialPassword)}</dd></div></dl>`
      : `<p class="small muted">ログインID：<b>${esc(a.loginId)}</b>${a.existed ? '（もう作ってあります。パスワードは「職員」の一覧から変えられます）' : '（パスワードは、いま決めたものです）'}</p>`}`).join('')}
    ${made.length ? `<p class="tiny">パスワードは、いま 1 回だけ表示されます。写してから閉じてください。退職した人が出たときは、「職員」の一覧からパスワードを変えてください（ログイン中の端末は、すべてログアウトになります）。</p>` : ''}
    <div class="btn-row end"><button class="btn btn-primary" data-close autofocus>${made.length ? '写しました' : 'とじる'}</button></div>`, { sticky: true }).done;
}
/** その園の共有アカウントのうち、まだないものを作って見せる */
async function makeShared(nurseryId) {
  const r = await api(`/nurseries/${nurseryId}/shared`, { method: 'POST' });
  await showShared(r.accounts, r.accounts.some((a) => !a.existed) ? '共有アカウントを作りました' : '共有アカウント');
}
/** ブラウザの中で作ったファイルを、端末に保存する（サーバーには何も置かない） */
function saveCsv(filename, rows) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const IMPORT = {
  users: { title: '職員を、表からまとめて登録する', unit: '人', head: ['名前', 'ログインID', '役割', '園', 'クラス'], sample: [['山田 はな', 'yamada.hana', '保育士', 'みほん第一保育園', 'ぱんだ組'], ['小林 あきら', 'kobayashi.akira', '主任', 'みほん第一保育園', '']], file: '職員表のひな形.csv',
    help: '役割は「保育士・主任・園長・本部」のどれか（空なら保育士）。ログインID は半角の英数字 3 文字以上。クラスは空でも大丈夫です。' },
  classes: { title: 'クラスを、表からまとめて登録する', unit: 'クラス', head: ['園', 'クラス', '年齢', '人数', '担任'], sample: [['みほん第一保育園', 'ぱんだ組', '3歳児', '18', '山田 はな・佐藤 みどり'], ['みほん第一保育園', 'うさぎ組', '1歳児', '12', '']], file: 'クラス表のひな形.csv',
    help: '年齢と人数を入れておくと、AI が あそびのアイデアを その年齢・人数に合わせて考えます。担任は、登録してある職員の名前（何人かいるときは「・」で区切る）。' },
};
const IMP_ST = { add: ['ok', '登録する'], update: ['std', '直す'], skip: ['draft', 'とばす'], error: ['st-bad', '登録できない'] };
/** 職員表・クラス表（Excel / CSV / 貼り付け）を取り込む：えらぶ → 中身を確かめる → 登録する */
function importDialog(kind, { nurseries, nurseryId, fiscalYear }) {
  const K = IMPORT[kind]; let changed = false;
  const head = isHq() ? K.head : K.head.filter((h) => h !== '園'); const sample = K.sample.map((r) => (isHq() ? r : r.filter((_, i) => K.head[i] !== '園')));
  const m = UI.modal(K.title, '<div id="imp"></div>', { wide: true, sticky: true }); const box = $('#imp', m.el);
  m.done.then(() => { if (changed) loadMe().then(() => go(location.pathname + location.search, { replace: true })); });
  const choose = () => {
    box.innerHTML = `<p class="small">いま使っている Excel（.xlsx）か CSV の表を、そのまま えらべます。<b>登録する前に、どの行が入るかを確かめられます。</b></p>
      <div class="imp-cols"><span class="imp-cols-h">1 行目に、見出しを書いてください</span><div class="imp-heads">${head.map((h) => `<span>${esc(h)}</span>`).join('')}</div>
        <p class="tiny">${kind === 'users' ? '「氏名」「役職」「担当クラス」' : '「クラス名」「何歳児」「在籍数」'}のような、少しちがう言い方でも読み取ります。列の順番は自由です。<br>${esc(K.help)}${kind === 'users' ? '' : `<br>${fiscalYear}年度のクラスとして登録します（「年度」の列があれば、その年度）。`}</p>
        <button type="button" class="linklike" id="imp-tpl">${icon('file')}ひな形（CSV）を受け取る</button></div>
      <form id="imp-f">
        <div class="field"><label for="imp-file">表のファイル <span class="hint">Excel（.xlsx）・CSV</span></label><input class="input" type="file" id="imp-file" accept=".xlsx,.csv,.txt,.tsv"></div>
        <details class="autos imp-paste"><summary>ファイルではなく、表を貼り付ける</summary><textarea class="input" id="imp-text" rows="5" placeholder="${esc([head, ...sample].map((r) => r.join('\t')).join('\n'))}"></textarea></details>
        ${isHq() && nurseries.length ? `<div class="field"><label for="imp-n">「園」の列がないときは、どの園？</label><select class="input" id="imp-n"><option value="">（表の「園」の列を使う）</option>${nurseries.map((n) => `<option value="${n.id}" ${n.id === nurseryId ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}
        <div class="btn-row end"><button class="btn btn-primary btn-lg" id="imp-go">${icon('search')}中身を確かめる</button></div></form>`;
    $('#imp-tpl', box).onclick = () => saveCsv(K.file, [head, ...sample]);
    $('#imp-f', box).onsubmit = (e) => { e.preventDefault(); UI.busy($('#imp-go', box), async () => {
      const file = $('#imp-file', box).files[0]; const text = $('#imp-text', box).value; const nid = $('#imp-n', box)?.value ?? '';
      if (!file && !text.trim()) return UI.toast('表のファイルを えらんでください', true);
      let r;
      if (file) { const form = new FormData(); form.append('kind', kind); form.append('fiscalYear', fiscalYear); form.append('nurseryId', nid); form.append('file', file); r = await api('/import/preview', { form }); }
      else r = await api('/import/preview', { body: { kind, text, fiscalYear, nurseryId: nid } });
      preview(r, file ? file.name : '貼り付けた表');
    }); };
  };
  const preview = (r, name) => {
    const todo = r.rows.filter((x) => x.data); const c = r.counts;
    box.innerHTML = `<p class="small"><b>${esc(name)}</b> を読みました。まだ何も登録していません。下を確かめてから「登録する」を押してください。</p>
      <div class="imp-sum"><span class="chip ok">登録する ${c.add}</span>${c.update ? `<span class="chip std">直す ${c.update}</span>` : ''}${c.skip ? `<span class="chip draft">とばす ${c.skip}</span>` : ''}${c.error ? `<span class="chip st-bad">登録できない ${c.error}</span>` : ''}</div>
      ${r.headerFound ? '' : `<div class="notice warn small">${icon('alert')}<div>見出しの行が見つからなかったので、左から「${r.columns.map((x) => esc(x.label)).join('・')}」の順として読みました。ちがうときは、1 行目に見出しを書いてから、もう一度えらんでください。</div></div>`}
      ${c.error ? `<div class="notice warn small">${icon('alert')}<div>「登録できない」行は、理由を見て表を直してから、もう一度取り込めます（登録できた行は、次は自動で とばします）。</div></div>` : ''}
      <div class="table-wrap imp-table"><table class="tbl"><tr><th>行</th>${r.columns.map((x) => `<th>${esc(x.label)}</th>`).join('')}<th>どうなる？</th></tr>
        ${r.rows.map((x) => `<tr class="imp-${x.status}"><td class="imp-where">${esc(x.where)}</td>${r.columns.map((col) => `<td data-l="${esc(col.label)}">${esc(x.show[col.key] ?? '')}</td>`).join('')}<td class="imp-res"><span class="chip ${IMP_ST[x.status][0]}">${IMP_ST[x.status][1]}</span>${x.message ? `<div class="imp-msg">${esc(x.message)}</div>` : ''}</td></tr>`).join('')}</table></div>
      <div class="btn-row end imp-actions"><button class="btn" id="imp-back">${icon('undo')}えらび直す</button><button class="btn btn-primary btn-lg" id="imp-save" ${todo.length ? '' : 'disabled'}>${icon('check')}${todo.length ? `${todo.length} ${K.unit}を登録する` : '登録できる行がありません'}</button></div>`;
    $('#imp-back', box).onclick = choose;
    $('#imp-save', box).onclick = () => commit(todo);
  };
  const commit = async (todo) => {
    box.innerHTML = `<div class="empty"><div class="spinner"></div><p id="imp-prog">登録しています…（0 / ${todo.length}）</p><p class="tiny">とちゅうで画面を閉じないでください。</p></div>`;
    const made = []; const failed = [];
    for (let i = 0; i < todo.length; i += 20) {       // 少しずつ送る（人数が多くても、進みぐあいが見えるように）
      const part = todo.slice(i, i + 20);
      try { const r = await api('/import/commit', { body: { kind, rows: part.map((x) => x.data) } }); r.results.forEach((x, j) => (x.ok ? made.push({ row: part[j], ...x }) : failed.push({ row: part[j], message: x.message }))); }
      catch (e) { part.forEach((x) => failed.push({ row: x, message: e.message })); }
      changed = changed || made.length > 0;
      const pr = $('#imp-prog', box); if (pr) pr.textContent = `登録しています…（${Math.min(i + 20, todo.length)} / ${todo.length}）`;
    }
    const pw = made.filter((x) => x.user).map((x) => [S.org.code, x.user.name, x.user.loginId, x.user.initialPassword]);
    box.innerHTML = `<h3>${made.length} ${K.unit}を登録しました</h3>
      ${pw.length ? `<div class="notice warn small">${icon('shield')}<div><b>はじめのパスワードは、いま 1 回だけ表示されます。</b><br>この画面を閉じる前に、下のボタンで一覧を受け取るか、写して、本人に伝えてください。本人が はじめてログインしたときに、自分のパスワードに変えてもらいます。</div></div>
        <div class="btn-row"><button class="btn btn-primary" id="imp-dl">${icon('file')}一覧を受け取る（CSV）</button></div>
        <div class="table-wrap imp-table"><table class="tbl"><tr><th>名前</th><th>ログインID</th><th>はじめのパスワード</th></tr>${pw.map((u) => `<tr><td data-l="名前">${esc(u[1])}</td><td data-l="ログインID">${esc(u[2])}</td><td class="pw" data-l="はじめのパスワード">${esc(u[3])}</td></tr>`).join('')}</table></div>
        <p class="tiny">法人コード：${esc(S.org.code)}　受け取った一覧は、伝え終わったら消してください。</p>` : ''}
      ${failed.length ? `<div class="notice warn small">${icon('alert')}<div><b>登録できなかった行が ${failed.length} 件あります。</b><br>${failed.map((x) => `${esc(x.row.where)}：${esc(x.message ?? '登録できませんでした。')}`).join('<br>')}</div></div>` : ''}
      <div class="btn-row end"><button class="btn ${pw.length ? '' : 'btn-primary'}" id="imp-close">${pw.length ? '伝える準備ができたので、とじる' : 'とじる'}</button></div>`;
    $('#imp-dl', box)?.addEventListener('click', () => saveCsv(`はじめのパスワード_${S.org.code}.csv`, [['法人コード', '名前', 'ログインID', 'はじめのパスワード'], ...pw]));
    $('#imp-close', box).onclick = async () => { if (pw.length && !(await UI.confirm('とじて よいですか？', 'はじめのパスワードは、とじると もう見られません。一覧を受け取るか、写しましたか？', 'とじる'))) return; m.close(); };
  };
  choose();
}

export async function peopleView(_p, view) {
  const sp = new URLSearchParams(location.search); const tab = sp.get('t') ?? 'users';
  const ns = (await api('/nurseries')).nurseries; const nid = isHq() ? (sp.get('n') ?? '') : S.me.nurseryId;
  const tabs = [['users', '職員'], ['classes', 'クラス'], ...(isHq() ? [['nurseries', '園']] : [])];
  const head = `<div class="tabs">${tabs.map(([k, l]) => `<button class="${k === tab ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>
    ${isHq() && tab !== 'nurseries' ? `<div class="field"><select class="input" id="nsel" aria-label="園"><option value="">すべての園${tab === 'users' ? 'と本部' : ''}</option>${ns.map((n) => `<option value="${n.id}" ${n.id === nid ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}`;
  const reload = () => go(location.pathname + location.search, { replace: true });
  /** 園がまだ 1 つもないと、クラスも職員も登録できない。先に園の登録へ案内する */
  const needNursery = () => { if (ns.length) return false; UI.toast('先に、園を登録してください', true); if (isHq()) go('/people?t=nurseries', { replace: true }); return true; };
  const noNursery = isHq() && !ns.length ? `<div class="notice small">${icon('bulb')}<div><b>はじめに、園を登録しましょう。</b><br>園 → クラス → 職員 の順に登録すると、すんなり進みます。<br><button class="linklike" data-first-nursery>${icon('plus')}園を登録する</button></div></div>` : '';
  const nav = () => { $$('.tabs button', view).forEach((b) => { b.onclick = () => go(`/people?t=${b.dataset.t}${nid && isHq() ? '&n=' + nid : ''}`, { replace: true }); }); $('#nsel')?.addEventListener('change', (e) => go(`/people?t=${tab}&n=${e.target.value}`, { replace: true })); $('[data-first-nursery]', view)?.addEventListener('click', () => go('/people?t=nurseries', { replace: true })); };

  if (tab === 'nurseries') {
    view.innerHTML = `${head}${ns.length ? '' : UI.empty('まだ園が ありません', '下のボタンから、園を登録してください。園 → クラス → 職員 の順に進めます。')}<div class="list">${ns.map((n) => `<button class="item" data-id="${n.id}" data-name="${esc(n.name)}"><span class="ti" style="background:var(--cr-orange)">${icon('home')}</span><span class="body"><span class="t">${esc(n.name)}</span><span class="m">アカウント ${n.staff}（共有アカウントをふくむ）</span></span>${icon('edit')}</button>`).join('')}</div><div class="section"><button class="btn btn-primary btn-block" id="add">${icon('plus')}園をふやす</button></div>`;
    nav();
    const edit = (n) => { const m = UI.modal(n ? '園の名前を変える' : '園をふやす', `<form id="nf"><div class="field"><label for="nn">園の名前</label><input class="input" id="nn" maxlength="60" value="${esc(n?.name ?? '')}" required autofocus></div>${n ? '' : `<p class="tiny">園を作ったあとに、園のみんなで使う「共有アカウント」（主任用・職員用）を作れます。</p>`}<div class="btn-row end">${n ? `<button type="button" class="btn" id="n-shared">${icon('users')}共有アカウント</button>` : ''}<button class="btn btn-primary">決める</button></div></form>`);
      $('#n-shared', m.el)?.addEventListener('click', async () => { try { m.close(); await makeShared(n.id); reload(); } catch (er) { UI.error(er); } });
      $('#nf', m.el).onsubmit = async (e) => { e.preventDefault(); try {
        const name = $('#nn', m.el).value; const r = await api(n ? `/nurseries/${n.id}` : '/nurseries', { method: n ? 'PUT' : 'POST', body: { name } }); m.close();
        // 園を作ったら、共有アカウント（主任用・職員用）を作る案内を出す
        if (!n && (await UI.confirm('共有アカウントを作りますか？', `「${name}」のみんなで使うアカウントを、主任用と職員用に 1 つずつ作ります（あとから「園」の一覧でも作れます）。`, '作る'))) await makeShared(r.nursery.id);
        reload();
      } catch (er) { UI.error(er); } }; };
    $('#add').onclick = () => edit(null); $$('.item', view).forEach((b) => { b.onclick = () => edit({ id: b.dataset.id, name: b.dataset.name }); });
    return;
  }
  const users = (await api(`/users?nurseryId=${nid}`)).users;
  if (tab === 'classes') {
    const fy = Number(sp.get('fy')) || S.fiscalYear;
    const d = await api(`/classes?fy=${fy}&nurseryId=${nid}`);
    view.innerHTML = `${head}${noNursery}<div class="seg" style="margin-bottom:14px">${[S.fiscalYear, S.fiscalYear + 1].map((y) => `<button class="${y === fy ? 'on' : ''}" data-fy="${y}">${y}年度</button>`).join('')}</div>
      ${d.classes.length ? `<div class="list">${d.classes.map((c, i) => `<button class="item" data-i="${i}"><span class="ti" style="background:var(--cr-yellow)">${icon('flag')}</span><span class="body"><span class="t">${esc(c.name)}${c.age ? `<span class="chip std">${esc(c.age)}</span>` : ''}</span><span class="m">${isHq() ? esc(c.nursery) + '・' : ''}${c.headcount} 人・担任：${c.staff.map((s) => esc(s.name)).join('、') || '（未登録）'}</span></span>${icon('edit')}</button>`).join('')}</div>` : UI.empty(`${fy}年度のクラスは まだありません`, '下のボタンから登録するか、前の年度から写せます。')}
      <div class="section btn-row"><button class="btn btn-primary" id="add" style="flex:2">${icon('plus')}クラスをふやす</button><button class="btn" id="imp" style="flex:1">${icon('upload')}表からまとめて</button>${!d.classes.length && (nid || !isHq()) ? `<button class="btn" id="copy" style="flex:1">${icon('copy')}${fy - 1}年度から写す</button>` : ''}</div>`;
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
    $('#add').onclick = () => (needNursery() ? null : edit(null)); $$('.item', view).forEach((b) => { b.onclick = () => edit(d.classes[+b.dataset.i]); });
    $('#imp').onclick = () => (needNursery() ? null : importDialog('classes', { nurseries: ns, nurseryId: nid, fiscalYear: fy }));
    $('#copy')?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => { const r = await api('/classes/copy-year', { body: { toYear: fy, nurseryId: nid } }); UI.toast(r.copied ? `${r.copied} クラスを写しました` : '前の年度にクラスがありません', !r.copied); reload(); }));
    return;
  }
  // 職員
  const cls = (await api(`/classes?nurseryId=${nid}`)).classes;
  const roles = isHq() ? ['director', 'hq', 'chief', 'staff'] : S.me.role === 'director' ? ['staff', 'chief'] : ['staff'];
  const canAdd = S.me.role !== 'chief';   // 登録できるのは、本部と園長
  view.innerHTML = `${head}${noNursery}
    <p class="lead-note">${icon('bulb')}<span>主任と職員は、園ごとの<b>共有アカウント</b>（主任用 1 つ・職員用 1 つ）を みんなで使います。本部と園長は、1 人ずつのアカウントです。</span></p>
    ${canAdd ? `<div class="btn-row people-add"><button class="btn btn-primary" id="shared">${icon('users')}共有アカウントを作る</button><button class="btn" id="add">${icon('plus')}個人のアカウントをふやす</button><button class="btn" id="imp">${icon('upload')}表からまとめて</button></div>` : ''}
    <div class="list" style="margin-top:16px">${users.map((u, i) => `<button class="item ${u.status !== 'active' ? 'stopped' : ''}" data-i="${i}"><span class="ti" style="background:var(--cr-${{ hq: 'teal', director: 'red', chief: 'orange', staff: 'sky' }[u.role]})">${icon('user')}</span><span class="body"><span class="t">${esc(u.name)}${u.is_shared ? '<span class="chip fav">共有</span>' : `<span class="chip std">${ROLE[u.role]}</span>`}${u.tier === 'premium' ? '<span class="chip ok">上位モデル</span>' : ''}${u.is_owner ? '<span class="chip fav">代表管理者</span>' : ''}${u.status !== 'active' ? '<span class="chip st-bad">止めています</span>' : u.must_change ? '<span class="chip draft">まだログインしていません</span>' : ''}</span><span class="m">${esc(u.login_id)}${u.email ? '・' + esc(u.email) : ''}・${esc(u.nursery || '本部')}${u.classes.length ? '・' + u.classes.map((c) => esc(c.name)).join('、') : ''}</span></span>${icon('edit')}</button>`).join('')}</div>`;
  nav();
  const edit = (u) => {
    const canEdit = !u || isHq() || (u.nursery_id === S.me.nurseryId && roles.includes(u.role));
    if (!canEdit) return UI.toast('この人は、本部の人が直します', true);
    const nurseryId = u?.nursery_id ?? nid;
    const sh = !!u?.is_shared; const other = u && !u.is_owner && u.id !== S.me.id;
    const m = UI.modal(sh ? '共有アカウント' : u ? '職員を直す' : '個人のアカウントをふやす', `<form id="uf">
      ${sh ? `<p><b>${esc(u.name)}</b><br><span class="small muted">みんなで使うアカウントです。名前と役割は変えられません。</span></p><input type="hidden" id="u-name" value="${esc(u.name)}">`
        : `<div class="field"><label for="u-name">名前</label><input class="input" id="u-name" maxlength="40" value="${esc(u?.name ?? '')}" placeholder="例：山田 はな" required></div>`}
      ${u ? `<p class="small muted">ログインID：<b>${esc(u.login_id)}</b></p>` : `<div class="field"><label for="u-id">ログインID <span class="hint">半角の英数字。例：yamada.hana</span></label><input class="input" id="u-id" maxlength="40" autocapitalize="none" spellcheck="false" pattern="[A-Za-z0-9._\\-]{3,40}" required></div>`}
      <div class="field"><label for="u-mail">メールアドレス <span class="hint">入れなくても使えます</span></label><input class="input" id="u-mail" type="email" inputmode="email" maxlength="254" autocapitalize="none" spellcheck="false" value="${esc(u?.email ?? '')}" placeholder="例：name@example.jp">
        <p class="tiny">${sh ? '入れると、メールアドレスとパスワードでも入れます（共有アカウントは、Google・Microsoft では入れません）。' : '入れると、メールアドレスとパスワード、Google、Microsoft でも入れます。'}</p></div>
      <div class="row" ${sh ? 'hidden' : ''}><div class="field"><label for="u-role">役割</label><select class="input" id="u-role" ${u?.is_owner ? 'disabled' : ''}>${roles.map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select></div>
      ${isHq() ? `<div class="field" id="u-nw"><label for="u-n">園</label><select class="input" id="u-n">${ns.map((n) => `<option value="${n.id}" ${n.id === nurseryId ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}</div>
      <div class="field" id="u-cw"><label>担当クラス</label><div class="checks" id="u-cls"></div></div>
      ${isHq() ? `<label class="check"><input type="checkbox" id="u-tier" ${u?.tier === 'premium' ? 'checked' : ''}><span>上位の AI モデルを使えるようにする<br><span class="hint">むずかしい相談や長い書類むけ。費用がかかるので、要る人だけに付けます。</span></span></label>` : ''}
      ${other ? `<label class="check"><input type="checkbox" id="u-stop" ${u.status !== 'active' ? 'checked' : ''}><span>止める（使えないようにする。あとで戻せます）</span></label>` : ''}
      ${sh ? `<div class="field shared-pw"><label for="u-pw">パスワードを変える <span class="hint">8 文字以上。空のままなら、自動で作ります</span></label><input class="input" id="u-pw" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="128">
        <p class="tiny">退職した人が出たときは、ここでパスワードを変えてください。変えると、このアカウントでログイン中の端末は、すべてログアウトになります。</p>
        <button type="button" class="btn" id="u-reset">${icon('shield')}パスワードを変える</button></div>` : ''}
      <div class="btn-row end" style="margin-top:14px">${other ? `<button type="button" class="btn btn-danger" id="u-del">${icon('trash')}消す</button>` : ''}${u && !sh ? `<button type="button" class="btn" id="u-reset">${icon('shield')}新しいパスワードを出す</button>` : ''}<button class="btn btn-primary" id="u-go">決める</button></div></form>`, { sticky: true });
    const el = m.el; const sync = () => { const hq = $('#u-role', el).value === 'hq'; if ($('#u-nw', el)) $('#u-nw', el).hidden = hq; $('#u-cw', el).hidden = hq || sh; const n = $('#u-n', el)?.value ?? nurseryId;
      $('#u-cls', el).innerHTML = cls.filter((c) => c.nursery_id === n).map((c) => `<label class="check"><input type="checkbox" value="${c.id}" ${u?.classes.some((x) => x.id === c.id) ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('') || '<span class="muted small">（この園のクラスは まだありません）</span>'; };
    sync(); $('#u-role', el).onchange = sync; $('#u-n', el)?.addEventListener('change', sync);
    $('#uf', el).onsubmit = (e) => { e.preventDefault(); UI.busy($('#u-go', el), async () => {
      const body = { name: $('#u-name', el).value, role: $('#u-role', el).value, nurseryId: $('#u-n', el)?.value ?? nurseryId, classIds: $$('#u-cls input:checked', el).map((x) => x.value), email: $('#u-mail', el).value.trim() };
      if ($('#u-tier', el)) body.tier = $('#u-tier', el).checked ? 'premium' : 'standard';
      if (u) { body.status = $('#u-stop', el)?.checked ? 'stopped' : 'active'; await api(`/users/${u.id}`, { method: 'PUT', body }); m.close(); UI.toast('直しました'); }
      else { body.loginId = $('#u-id', el).value; const r = await api('/users', { body }); m.close(); await showPassword(r.user); }
      reload();
    }); };
    $('#u-reset', el)?.addEventListener('click', async () => {
      const own = sh ? $('#u-pw', el).value : '';
      if (own && own.length < 8) return UI.toast('パスワードは 8 文字以上にしてください', true);
      if (!(await UI.confirm(sh ? 'パスワードを変えますか？' : '新しいパスワードを出しますか？', sh ? `「${u.name}」の いまのパスワードは使えなくなり、ログイン中の端末は すべてログアウトになります。` : `${u.name} さんの いまのパスワードは使えなくなります。`, sh ? '変える' : '出す'))) return;
      try { const r = await api(`/users/${u.id}/reset`, { method: 'POST', body: own ? { password: own } : {} }); m.close(); await showPassword(r.user, sh ? 'パスワードを変えました' : '新しいパスワード'); reload(); } catch (er) { UI.error(er); }
    });
    $('#u-del', el)?.addEventListener('click', async () => {
      if (!(await UI.confirm('このアカウントを消しますか？', `「${u.name}」を一覧から消します。もうログインできなくなり、元には戻せません。作った書類は残ります。（しばらく休むだけなら、「止める」を使ってください）`, '消す', true))) return;
      try { await api(`/users/${u.id}`, { method: 'DELETE' }); m.close(); UI.toast('消しました'); reload(); } catch (er) { UI.error(er); }
    });
  };
  $('#add')?.addEventListener('click', () => edit(null)); $$('.item', view).forEach((b) => { b.onclick = () => edit(users[+b.dataset.i]); });
  // 共有アカウント：園を 1 つ決めて、主任用・職員用のうち まだないものを作る
  $('#shared')?.addEventListener('click', async () => {
    if (needNursery()) return;
    let target = isHq() ? nid : S.me.nurseryId;
    if (!target && ns.length === 1) target = ns[0].id;
    if (!target) {
      const pm = UI.modal('どの園の共有アカウント？', `<form id="sf"><div class="field"><label for="s-n">園</label><select class="input" id="s-n">${ns.map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join('')}</select></div><div class="btn-row end"><button class="btn btn-primary">つぎへ</button></div></form>`);
      $('#sf', pm.el).onsubmit = (e) => { e.preventDefault(); pm.close($('#s-n', pm.el).value); };
      target = await pm.done; if (!target) return;
    }
    try { await makeShared(target); reload(); } catch (er) { UI.error(er); }
  });
  $('#imp')?.addEventListener('click', () => (needNursery() ? null : importDialog('users', { nurseries: ns, nurseryId: nid, fiscalYear: S.fiscalYear })));
}

/* ================= 設定 ================= */
export async function settingsView(_p, view) {
  const u = S.me; const p = u.prefs ?? {};
  let html = `<div class="card"><h2>${icon('user')}${esc(u.name)}${u.isShared ? '' : ' さん'}</h2><p class="muted small">${isHq() ? '本部' : u.isShared ? '共有アカウント' : ROLE[u.role] + '・' + esc(u.nurseryName)}・ログインID：${esc(u.loginId)}${u.email ? '・' + esc(u.email) : ''}</p>
      ${u.isShared ? `<p class="small">${icon('users')}みんなで使うアカウントです。パスワードは、園長・本部の人が変えます。</p>` : ''}
      <label class="check"><input type="checkbox" id="quiet" ${p.quiet ? 'checked' : ''}><span><b>しずかモード</b><br><span class="hint">動きと音をへらします（おひるねの時間や、落ち着いて使いたいとき）</span></span></label></div>`;
  html += '<div id="design-box"></div>';   // デザイン（テーマ）の切りかえ。中身は v_portal.js
  if (unlocked('buddy')) html += `<div class="card"><h2>${icon('sparkle')}ホームの なかま</h2><div class="buddies">${['mojapo', 'piyo', 'mimi', 'moko', 'ho'].map((b) => `<button class="buddy ${(p.buddy ?? 'mojapo') === b ? 'on' : ''}" data-b="${b}" aria-label="${b}">${mascot(b, '')}</button>`).join('')}</div></div>`;
  if (unlocked('quick_questions')) html += `<div class="card"><h2>${icon('bulb')}よく聞くこと</h2><p class="small muted" style="margin-top:0">ホームに、ワンタップで聞けるボタンとして出ます（1 行に 1 つ・4 つまで）。</p><textarea class="input" id="qq" rows="4">${esc((p.quickQuestions ?? []).join('\n'))}</textarea><div class="btn-row end" style="margin-top:10px"><button class="btn btn-primary" id="qq-save">保存</button></div></div>`;
  if (unlocked('pin_templates') && !isHq()) { const t = (await api('/templates')).templates.filter((x) => x.published); const pins = new Set(p.pinnedTemplates ?? []);
    html += `<div class="card"><h2>${icon('edit')}よく使う書式</h2><p class="small muted" style="margin-top:0">えらんだ書式が、ホームにボタンとして出ます。</p><div class="checks" id="pins">${t.map((x) => `<label class="check"><input type="checkbox" value="${x.id}" ${pins.has(x.id) ? 'checked' : ''}><span>${esc(x.name)}</span></label>`).join('') || '<span class="muted small">まだ書式がありません</span>'}</div></div>`; }
  if (!u.isShared) html += `<div class="card"><h2>${icon('shield')}パスワードを変える</h2><form id="pf"><input type="text" autocomplete="username" value="${esc(u.loginId)}" hidden>
      <div class="field"><label for="cur">いまのパスワード</label><input class="input" id="cur" type="password" autocomplete="current-password" required></div>
      <div class="field"><label for="nw">新しいパスワード <span class="hint">8 文字以上</span></label><input class="input" id="nw" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="btn-row end"><button class="btn btn-primary">変える</button></div></form></div>`;
  if (isHq()) {
    const st = S.org.settings;
    html += `<div class="card"><h2>${icon('settings')}法人の設定</h2>
      <div class="field"><label for="idle">自動でログアウトするまでの時間 <span class="hint">みんなで使う端末のため</span></label><select class="input" id="idle">${[5, 10, 15, 30, 60].map((m) => `<option value="${m}" ${st.idleMinutes === m ? 'selected' : ''}>${m} 分</option>`).join('')}</select></div>
      <label class="check"><input type="checkbox" id="personal" ${st.allowPersonal ? 'checked' : ''}><span>「自分だけの端末なのでログインしたままにする」を選べるようにする</span></label>
      <label class="check"><input type="checkbox" id="unlock" ${st.unlockAll ? 'checked' : ''}><span>「つかうほど ひらく」を使わず、はじめから全部ひらいておく<br><span class="hint">法人のみんなに同じ設定がかかります（1 人ずつの切り替えは ありません）。</span></span></label>
      <div class="btn-row end" style="margin-top:10px"><button class="btn btn-primary" id="org-save">保存</button></div></div>`;
  }
  if (u.isOwner) html += `<div class="card" id="grants">${UI.loading()}</div>`;
  view.innerHTML = html;

  designSettings($('#design-box', view));
  const pref = async (body, msg) => { try { const r = await api('/prefs', { method: 'PUT', body }); S.me.prefs = r.prefs; if (msg) UI.toast(msg); } catch (e) { UI.error(e); } };
  $('#quiet').onchange = (e) => { document.documentElement.classList.toggle('quiet', e.target.checked); pref({ quiet: e.target.checked }, e.target.checked ? 'しずかモードにしました' : 'しずかモードを やめました'); };
  $$('.buddy', view).forEach((b) => { b.onclick = () => { $$('.buddy', view).forEach((x) => x.classList.toggle('on', x === b)); pref({ buddy: b.dataset.b }, 'なかまを かえました'); }; });
  $('#qq-save')?.addEventListener('click', () => pref({ quickQuestions: $('#qq').value.split('\n').map((x) => x.trim()).filter(Boolean) }, '保存しました'));
  $('#pins')?.addEventListener('change', () => pref({ pinnedTemplates: $$('#pins input:checked').map((x) => x.value) }, 'ホームに置きました'));
  if ($('#pf')) $('#pf').onsubmit = async (e) => { e.preventDefault(); try { await api('/password', { body: { current: $('#cur').value, next: $('#nw').value } }); e.target.reset(); UI.toast('パスワードを変えました'); } catch (er) { UI.error(er); } };
  $('#org-save')?.addEventListener('click', (e) => UI.busy(e.currentTarget, async () => { await api('/settings', { method: 'PUT', body: { idleMinutes: +$('#idle').value, allowPersonal: $('#personal').checked, unlockAll: $('#unlock').checked } }); await loadMe(); UI.toast('保存しました'); }));
  if (u.isOwner) grants();

  async function grants() {
    const [us, lg] = await Promise.all([api('/users'), api('/audit/log')]); const hq = us.users.filter((x) => x.role === 'hq' && x.status === 'active');
    const ACT = { audit_open: '相談を開いた', audit_list: '相談の一覧を見た', grant_audit: '相談履歴の権限を付けた', revoke_audit: '相談履歴の権限を外した', user_create: '職員を登録した', user_update: '職員を直した', user_delete: '職員を消した', features_role_update: '役割ごとの機能を変えた', features_user_update: 'アカウントごとの機能を変えた', password_reset: 'パスワードを出し直した', settings_update: '法人の設定を変えた' };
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
  if (!d.nurseries.length) { view.innerHTML = UI.empty('まだ園が ありません', '園を登録すると、園ごとの使われ方が ここに出ます。') + `<div class="btn-row" style="justify-content:center"><button class="btn btn-primary" id="to-n">園を登録する</button></div>`; $('#to-n').onclick = () => go('/people?t=nurseries'); return; }
  view.innerHTML = `<p class="lead-note">${icon('bulb')}この 30 日間の、園ごとの使われ方です。数だけを出しています（だれが何を相談したかは、ここには出ません）。</p>
    <div class="table-wrap"><table class="tbl"><tr><th>園</th><th>職員</th><th>相談</th><th>書類</th></tr>${d.nurseries.map((n) => `<tr><td><b>${esc(n.name)}</b></td><td>${n.staff} 人</td><td>${n.consults} 件</td><td>${n.documents} 件</td></tr>`).join('')}</table></div><div id="ai-usage"></div>`;
  // AI を使った回数（この法人の分だけ）。原価の目安は、提供元が「見せる」にしたときだけ出る
  try {
    const a = await api('/usage/ai'); const F = { consult: '相談', consult_terms: '相談（資料さがしの言葉づくり）', docs_draft: '書類の下書き', docs_ask: '書類（足りない項目の確かめ）', docs_layout: '書類（書式の案づくり）', materials: '資料の読み取り', materials_sync: '資料の読み取り（取り込み）', setup: 'はじめの設定（AI の確かめ）', shift_draft: 'シフトの案づくり', image: '画像' };
    const money = (v) => `${Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 4 })} ${esc(a.currency || '')}`;
    $('#ai-usage', view).innerHTML = `<h3 style="margin:22px 2px 8px">AI を使った回数（この ${a.days} 日間）</h3>
      <p class="hint" style="margin:0 2px 10px">合わせて <b>${a.calls} 回</b>${a.errors ? `（うち うまくいかなかった ${a.errors} 回）` : ''}${a.showCost ? `／原価の目安 <b>${money(a.cost)}</b>${a.unpriced ? `（単価が未設定の ${a.unpriced} 回は入っていません）` : ''}` : ''}${a.images.limit != null ? `／画像：今月 ${a.images.used} 枚（上限 ${a.images.limit} 枚）` : ''}</p>
      ${a.features.length ? `<div class="table-wrap"><table class="tbl"><tr><th>使いみち</th><th>回数</th>${a.showCost ? '<th>原価の目安</th>' : ''}</tr>${a.features.map((f) => `<tr><td>${esc(F[f.feature] ?? f.feature)}</td><td>${f.calls} 回</td>${a.showCost ? `<td>${money(f.cost)}</td>` : ''}</tr>`).join('')}</table></div>` : ''}
      ${a.showCost ? '<p class="hint" style="margin:8px 2px 0">原価の目安は、AI の提供元の単価から出した数字です。請求の金額ではありません。</p>' : ''}`;
  } catch { /* 出せないときは、園ごとの数だけ */ }
}
