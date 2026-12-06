// 職員台帳（F02・F03・A06）：本部だけが見る・直す。ログインのアカウントとは別の表（氏名・園・職種・雇用形態・時給／月給・所定時間）。
// 労務管理の別のツールから書き出した Excel／CSV を取り込める（見出しの名前が ちがっても読み、合わないときは列の対応を選べる）。
// データは保存先（業務/職員台帳）の JSON と Excel。シフトには、氏名と職種だけが渡る。
import { $, $$, esc, api, go, UI, addEntry, icon } from './core.js';
import { trialNote } from './v_shift.js';

addEntry({ key: 'staff', feature: 'labor', title: '職員台帳', sub: '労務・職員（本部だけ）。表の取り込み', icon: 'users', color: 'brown', path: '/staff', home: true });

const yen = (n) => (n ? Number(n).toLocaleString('ja-JP') + '円' : '—');
const payText = (s) => (s.payType === 'hourly' ? `時給 ${yen(s.wage)}` : s.payType === 'monthly' ? `月給 ${yen(s.wage)}` : '（未登録）');

export async function staffView(_p, view) {
  const d = await api('/staff'); const nName = (id) => d.nurseries.find((n) => n.id === id)?.name ?? '（園なし）';
  const reload = () => go('/staff', { replace: true, force: true });
  const groups = [...d.nurseries.map((n) => [n.name, d.staff.filter((s) => s.nurseryId === n.id)]), ['園が決まっていない人', d.staff.filter((s) => !d.nurseries.some((n) => n.id === s.nurseryId))]].filter(([, l]) => l.length);
  view.innerHTML = `<p class="lead-note">${icon('bulb')}<span>職員台帳は、<b>本部の人だけ</b>が見られます（時給・月給が入るため）。ログインのアカウントとは別の表です。シフトの画面には、氏名と職種だけが渡ります。</span></p>
    <div class="btn-row" style="margin-bottom:14px"><button class="btn btn-primary btn-lg" id="st-imp">${icon('upload')}表を取り込む（Excel・CSV）</button><button class="btn" id="st-new">${icon('plus')}1 人 足す</button></div>
    <div class="btn-row" style="margin-bottom:18px"><a class="btn btn-sm" href="/api/staff/template.xlsx" download>${icon('file')}表のひな形（Excel）</a>${d.staff.length ? `<a class="btn btn-sm" href="/api/staff/export.xlsx" download>${icon('file')}Excel で出す</a>` : ''}</div>
    ${d.staff.length ? groups.map(([name, list]) => `<section class="section"><h3 class="section-title">${icon('users')}${esc(name)}<span class="badge">${list.length}</span></h3>
      <div class="table-wrap"><table class="tbl st-tbl"><tr><th>氏名</th><th>職種</th><th>雇用形態</th><th>給与</th><th>所定時間</th><th></th></tr>${list.map((s) => `<tr data-id="${esc(s.id)}" class="${s.active ? '' : 'st-off'}"><td data-l="氏名"><b>${esc(s.name)}</b>${s.no ? `<div class="tiny">番号 ${esc(s.no)}</div>` : ''}${s.active ? '' : '<div class="tiny">シフトに出さない</div>'}</td><td data-l="職種">${esc(s.job)}</td><td data-l="雇用形態">${esc(s.employment)}</td><td data-l="給与">${esc(payText(s))}</td>
        <td data-l="所定時間">${s.hoursPerDay ? `1日 ${s.hoursPerDay}時間` : ''}${s.monthlyHours ? `<div class="tiny">月 ${s.monthlyHours}時間</div>` : ''}</td><td><button class="btn btn-sm" data-act="edit">${icon('edit')}直す</button></td></tr>`).join('')}</table></div></section>`).join('')
      : UI.empty('まだ 職員台帳は 空です', '「表を取り込む」から、労務管理のツールで書き出した Excel や CSV を読みこめます。ひな形の Excel に書いて取り込むこともできます。')}
    <p class="tiny" style="margin-top:16px">保存先の場所：${esc(d.file.path)}（同じフォルダに、データ用のファイルも置かれます）</p>${trialNote(d.file.trial)}`;

  const form = (s) => {
    const m = UI.modal(s ? '職員を直す' : '職員を足す', `<form id="sf">
      <div class="lf-two"><div class="field"><label for="sf-name">氏名</label><input class="input" id="sf-name" maxlength="40" required value="${esc(s?.name ?? '')}" autofocus></div><div class="field"><label for="sf-no">職員番号 <span class="hint">なくてもよい</span></label><input class="input" id="sf-no" maxlength="20" value="${esc(s?.no ?? '')}"></div></div>
      <div class="field"><label for="sf-n">園</label><select class="input" id="sf-n"><option value="">（園なし・本部など）</option>${d.nurseries.map((n) => `<option value="${n.id}" ${s?.nurseryId === n.id ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>
      <div class="lf-two"><div class="field"><label for="sf-job">職種</label><input class="input" id="sf-job" maxlength="30" value="${esc(s?.job ?? '')}" placeholder="例：保育士"></div><div class="field"><label for="sf-emp">雇用形態</label><input class="input" id="sf-emp" maxlength="20" value="${esc(s?.employment ?? '')}" placeholder="例：正規・パート"></div></div>
      <div class="lf-two"><div class="field"><label for="sf-pt">給与の形</label><select class="input" id="sf-pt"><option value="">（未登録）</option><option value="hourly" ${s?.payType === 'hourly' ? 'selected' : ''}>時給</option><option value="monthly" ${s?.payType === 'monthly' ? 'selected' : ''}>月給</option></select></div>
        <div class="field"><label for="sf-w">金額（円）</label><input class="input" id="sf-w" type="number" inputmode="numeric" min="0" max="99999999" value="${s?.wage || ''}"></div></div>
      <div class="lf-two"><div class="field"><label for="sf-hd">1日の所定時間</label><input class="input" id="sf-hd" type="number" inputmode="decimal" min="0" max="24" step="0.25" value="${s?.hoursPerDay || ''}"></div><div class="field"><label for="sf-hm">月の所定時間 <span class="hint">月給の人の残業の計算に使う</span></label><input class="input" id="sf-hm" type="number" inputmode="decimal" min="0" max="744" step="0.5" value="${s?.monthlyHours || ''}"></div></div>
      <div class="field"><label for="sf-note">メモ</label><input class="input" id="sf-note" maxlength="200" value="${esc(s?.note ?? '')}"></div>
      <label class="check"><input type="checkbox" id="sf-act" ${s?.active === false ? '' : 'checked'}> シフトの表に出す（退職・休職の人は外す）</label>
      <div class="btn-row end" style="margin-top:14px">${s ? `<button type="button" class="btn btn-danger" id="sf-del" style="margin-right:auto">${icon('trash')}消す</button>` : ''}<button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">${s ? '保存' : '足す'}</button></div></form>`, { sticky: true });
    $('#sf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
      const body = { name: $('#sf-name', m.el).value, no: $('#sf-no', m.el).value, nurseryId: $('#sf-n', m.el).value || null, job: $('#sf-job', m.el).value, employment: $('#sf-emp', m.el).value, payType: $('#sf-pt', m.el).value, wage: +$('#sf-w', m.el).value || 0,
        hoursPerDay: +$('#sf-hd', m.el).value || 0, monthlyHours: +$('#sf-hm', m.el).value || 0, note: $('#sf-note', m.el).value, active: $('#sf-act', m.el).checked };
      await api(s ? `/staff/${s.id}` : '/staff', { method: s ? 'PUT' : 'POST', body }); m.close(); UI.toast(s ? '保存しました' : '足しました'); reload();
    }); };
    const del = $('#sf-del', m.el); if (del) del.onclick = async () => { if (!(await UI.confirm('消しますか？', `「${s.name}」さんを職員台帳から消します。これまでのシフトは そのまま残ります。`, '消す', true))) return; UI.busy(del, async () => { await api(`/staff/${s.id}`, { method: 'DELETE' }); m.close(); UI.toast('消しました'); reload(); }); };
  };

  /* ---------- 取り込み：ファイルか貼り付け → 下見（列の対応を直せる）→ 登録 ---------- */
  const importer = () => {
    const m = UI.modal('職員の表を取り込む', `<div id="im-1"><p class="small">労務管理のツールや給与ソフトから書き出した <b>Excel（.xlsx）か CSV</b> を選んでください。見出しの名前が少し ちがっても読み取ります（例：「従業員名」「基本給」）。まず下見を出すので、いきなり登録は されません。</p>
      <div class="field"><label for="im-f">表のファイル</label><input class="input" type="file" id="im-f" accept=".xlsx,.csv,.txt,.tsv"></div>
      <details class="imp-paste"><summary>表を貼り付けて取り込む</summary><textarea class="input" id="im-t" rows="5" placeholder="Excel の表をコピーして、ここに貼り付けます（1 行目は見出し）"></textarea></details>
      <div class="btn-row end" style="margin-top:12px"><button class="btn" data-close>やめる</button><button class="btn btn-primary" id="im-go">${icon('search')}下見する</button></div></div><div id="im-2" hidden></div>`, { sticky: true, wide: true });
    let src = null;
    const preview = async (mapping) => {
      if (src.file) { const f = new FormData(); f.append('file', src.file); if (mapping) f.append('mapping', JSON.stringify(mapping)); return api('/staff/import/preview', { form: f }); }
      return api('/staff/import/preview', { body: { text: src.text, ...(mapping ? { mapping } : {}) } });
    };
    const show = (r) => {
      const box = $('#im-2', m.el); $('#im-1', m.el).hidden = true; box.hidden = false;
      const heads = r.headers.filter((h) => h); const ok = r.rows.filter((x) => x.data); const n = (s) => r.rows.filter((x) => x.status === s).length;
      box.innerHTML = `${r.headerFound ? `<div class="imp-sum"><span class="chip approved">足す ${n('add')}人</span><span class="chip std">書きかえる ${n('update')}人</span>${n('error') ? `<span class="chip req">とばす ${n('error')}行</span>` : ''}</div>` : `<p class="warn-text"><b>${esc(r.message)}</b></p>`}
        <details class="im-map" ${r.headerFound ? '' : 'open'}><summary>列の対応を見る・直す（うちの表は見出しが ちがう、というとき）</summary><p class="tiny">左が ほいくAI の項目、右が この表の見出しです。直して「もう一度 読む」を押すと、次の取り込みからも この対応を使います。</p>
          <div class="im-map-grid">${r.fields.map((f) => `<label><span>${esc(f.label)}</span><select class="input" data-f="${f.key}"><option value="">（なし）</option>${heads.map((h) => `<option ${r.mapping[f.key] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>`).join('')}</div>
          <button class="btn btn-sm" id="im-re">${icon('search')}もう一度 読む</button></details>
        ${r.rows.length ? `<div class="table-wrap imp-table"><table class="tbl"><tr><th>行</th><th>氏名</th><th>園</th><th>職種</th><th>雇用形態</th><th>給与</th><th>どうなる？</th></tr>${r.rows.map((x) => `<tr class="${x.status === 'error' ? 'imp-error' : ''}"><td class="imp-where" data-l="行">${esc(x.where)}</td><td data-l="氏名">${esc(x.show.name)}</td><td data-l="園">${esc(x.show.nursery)}</td><td data-l="職種">${esc(x.show.job)}</td><td data-l="雇用形態">${esc(x.show.employment)}</td><td data-l="給与">${esc(x.show.pay)}</td>
          <td data-l="どうなる？"><b>${x.status === 'add' ? '足す' : x.status === 'update' ? '書きかえる' : 'とばす'}</b>${x.message ? `<div class="imp-msg">${esc(x.message)}</div>` : ''}</td></tr>`).join('')}</table></div>` : ''}
        <div class="btn-row end"><button class="btn" id="im-back">えらび直す</button>${ok.length ? `<button class="btn btn-primary" id="im-commit">${icon('check')}${ok.length}人を登録する</button>` : ''}</div>`;
      const mapNow = () => Object.fromEntries($$('.im-map select', box).map((s) => [s.dataset.f, s.value]).filter(([, v]) => v));
      $('#im-re', box).onclick = (e) => UI.busy(e.currentTarget, async () => show(await preview(mapNow())));
      $('#im-back', box).onclick = () => { box.hidden = true; $('#im-1', m.el).hidden = false; };
      const cm = $('#im-commit', box); if (cm) cm.onclick = () => UI.busy(cm, async () => {
        const res = await api('/staff/import/commit', { body: { rows: ok.map((x) => x.data), mapping: mapNow() } }); m.close();
        UI.toast(`足した ${res.added}人・書きかえた ${res.updated}人${res.errors.length ? `・できなかった ${res.errors.length}行` : ''}`, !!res.errors.length); reload();
      });
    };
    $('#im-go', m.el).onclick = (e) => UI.busy(e.currentTarget, async () => {
      const f = $('#im-f', m.el).files[0]; const t = $('#im-t', m.el).value.trim();
      if (!f && !t) return UI.toast('ファイルを選ぶか、表を貼り付けてください。', true);
      src = f ? { file: f } : { text: t }; show(await preview(null));
    });
  };

  $('#st-new').onclick = () => form(null); $('#st-imp').onclick = importer;
  view.onclick = (e) => { const b = e.target.closest('[data-act=edit]'); if (b) form(d.staff.find((s) => s.id === b.closest('[data-id]').dataset.id)); };
  return () => { view.onclick = null; };
}
