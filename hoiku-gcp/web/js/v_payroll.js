// 給与の目安（F07）と、本部の「各園の状況」（F09）。
//   給与の目安：確定したシフトと、本部が決めた計算基準（割増・締め日・端数）から、月の勤務時間と支給額の目安を出す。見られるのは園長（自園）と本部。
//   各園の状況：園ごとの数の集計だけ（シフト・必須タスク・確認待ちの書類・AI の利用回数・共有アカウントの最終ログイン）。相談や書類の中身は出さない。
import { S, $, esc, api, UI, addEntry, icon, fmtWhen } from './core.js';
import { addMonth, monthLabel, pickerHtml, myNurseries, trialNote } from './v_shift.js';

addEntry({ key: 'payroll', feature: 'payroll', when: () => !S.me?.isShared, title: '給与の目安', sub: 'シフトから、勤務時間と支給額の目安', icon: 'chart', color: 'yellow', path: '/payroll', home: true });
addEntry({ key: 'org_status', feature: 'org_status', title: '各園の状況', sub: 'シフト・必須タスク・書類・利用の数', icon: 'layout', color: 'indigo', path: '/status', home: true });

const WD = '日月火水木金土';
const yen = (n) => Number(n || 0).toLocaleString('ja-JP');
const hrs = (min) => (min ? (Math.round((min / 60) * 100) / 100).toLocaleString('ja-JP') : '0');
const pct = (r) => Math.round(r * 1000) / 10;

/* ================= 給与の目安 ================= */
export async function payrollView(_p, view) {
  const nurseries = await myNurseries();
  if (!nurseries.length) { view.innerHTML = UI.empty('園が まだ ありません'); return; }
  const st = { nid: (S.me.nurseryId && nurseries.find((n) => n.id === S.me.nurseryId)?.id) || nurseries[0].id, month: S.today.slice(0, 7), d: null };
  const ac = new AbortController();
  const rulesText = (r) => `残業 ${pct(r.overtimeRate)}%（1日 ${hrs(r.dailyLimitMin)}時間を超えた分）・深夜 ${pct(r.nightRate)}%（${r.nightFrom}〜${r.nightTo}）・休日 ${pct(r.holidayRate)}%（${r.holidayWeekdays.map((d) => WD[d]).join('・') || 'なし'}曜）・締め日 ${r.closingDay ? r.closingDay + '日' : '月末'}・端数 ${r.roundUnit}円単位で${{ round: '四捨五入', floor: '切り捨て', ceil: '切り上げ' }[r.rounding]}`;
  const paint = () => {
    const d = st.d;
    view.innerHTML = `${pickerHtml(nurseries, st.nid, st.month)}
      <div class="pay-note" role="note">${icon('alert')}<div><b>これは「目安」です。</b>${esc(d.note)}</div></div>
      ${d.warnings.map((w) => `<p class="pay-warn">${icon('alert')}${esc(w)}</p>`).join('')}
      <p class="small muted">計算した期間：${esc(d.from)} 〜 ${esc(d.to)}</p>
      ${d.rows.length ? `<div class="table-wrap"><table class="tbl pay-tbl"><tr><th>氏名</th><th>給与の形</th><th>勤務</th><th>残業・深夜・休日</th><th>基本</th><th>割増</th><th>合計の目安</th></tr>
        ${d.rows.map((r) => `<tr><td data-l="氏名"><b>${esc(r.name)}</b><div class="tiny">${esc(r.job)}</div></td><td data-l="給与の形">${r.payType === 'hourly' ? `時給 ${yen(r.hourly)}円` : r.payType === 'monthly' ? `月給<div class="tiny">1時間 ${yen(r.hourly)}円</div>` : '<span class="warn-text">未登録</span>'}</td>
          <td data-l="勤務">${r.days}日<div class="tiny">${hrs(r.workMin)}時間</div></td><td data-l="残業・深夜・休日">${r.overtimeMin || r.nightMin || r.holidayMin ? `残業 ${hrs(r.overtimeMin)}・深夜 ${hrs(r.nightMin)}・休日 ${hrs(r.holidayMin)}<div class="tiny">（時間）</div>` : '—'}</td>
          <td class="num" data-l="基本">${r.payType ? yen(r.base) + '円' : '—'}</td><td class="num" data-l="割増">${r.payType ? yen(r.overtimePay + r.nightPay + r.holidayPay) + '円' : '—'}</td><td class="num" data-l="合計の目安"><b>${r.payType ? yen(r.total) + '円' : '—'}</b>${r.note ? `<div class="imp-msg">${esc(r.note)}</div>` : ''}</td></tr>`).join('')}
        <tr class="pay-total"><td data-l="氏名"><b>合計</b></td><td></td><td data-l="勤務">${hrs(d.totals.workMin)}時間</td><td></td><td></td><td></td><td class="num" data-l="合計の目安"><b>${yen(d.totals.total)}円</b></td></tr></table></div>
        <div class="btn-row" style="margin-top:14px"><button class="btn btn-primary" id="pay-save">${icon('file')}Excel にして、保存先に置く</button><a class="btn" href="/api/payroll/${st.nid}/${st.month}/xlsx" download>${icon('file')}Excel をダウンロード</a></div>`
        : UI.empty('この月は、まだ計算できません', 'シフトを作って確定すると、ここに目安が出ます。')}
      <section class="section"><h3 class="section-title">${icon('settings')}計算の基準（法人で 1 つ）</h3><p class="small">${esc(rulesText(d.rules))}</p>
        <p class="tiny">週 40 時間を超えた分の残業・祝日・手当・社会保険や税の控除は、見ていません。勤務時間は、シフトの時刻から休憩を引いたものです。</p>
        ${d.canRules ? `<button class="btn btn-sm" id="pay-rules">${icon('edit')}基準を変える（本部）</button>` : '<p class="tiny">基準を変えられるのは、本部の人です。</p>'}</section>${trialNote(S.storage?.trial)}`;
  };
  const load = async () => {
    view.innerHTML = pickerHtml(nurseries, st.nid, st.month) + UI.loading();
    try { st.d = await api(`/payroll/${st.nid}/${st.month}`); paint(); }
    catch (e) { view.innerHTML = pickerHtml(nurseries, st.nid, st.month) + `<div class="card"><h2>${icon('alert')}ひらけませんでした</h2><p>${esc(e.message || '')}</p></div>`; }
  };
  const rulesForm = () => {
    const r = st.d.rules; const num = (id, label, v, attrs, hint = '') => `<div class="field"><label for="${id}">${label}${hint ? ` <span class="hint">${hint}</span>` : ''}</label><input class="input" id="${id}" type="number" inputmode="decimal" value="${v}" ${attrs}></div>`;
    const m = UI.modal('給与の計算の基準', `<form id="rf"><p class="small muted">法人ぜんたいの基準です。ここを変えると、どの園の目安も この基準で計算し直されます。</p>
      <div class="lf-two">${num('rf-ot', '残業の割増（%）', pct(r.overtimeRate), 'min="0" max="300" step="0.5"')}${num('rf-ni', '深夜の割増（%）', pct(r.nightRate), 'min="0" max="300" step="0.5"')}${num('rf-ho', '休日の割増（%）', pct(r.holidayRate), 'min="0" max="300" step="0.5"')}</div>
      <div class="lf-two">${num('rf-dl', '1日に何時間を超えたら残業か', r.dailyLimitMin / 60, 'min="1" max="24" step="0.25"')}<div class="field"><label for="rf-nf">深夜の時間帯</label><div class="rf-pair"><input class="input" id="rf-nf" type="time" value="${esc(r.nightFrom)}"><span>〜</span><input class="input" id="rf-nt" type="time" value="${esc(r.nightTo)}"></div></div></div>
      <div class="field"><label>法定休日の曜日 <span class="hint">この曜日に働いた分は、休日の割増</span></label><div class="checks">${WD.split('').map((w, i) => `<label class="check"><input type="checkbox" name="hol" value="${i}" ${r.holidayWeekdays.includes(i) ? 'checked' : ''}> ${w}</label>`).join('')}</div></div>
      <div class="lf-two"><div class="field"><label for="rf-cd">締め日</label><select class="input" id="rf-cd"><option value="0">月末</option>${Array.from({ length: 28 }, (_x, i) => `<option value="${i + 1}" ${r.closingDay === i + 1 ? 'selected' : ''}>${i + 1}日</option>`).join('')}</select></div>
        <div class="field"><label for="rf-tu">1日の勤務時間の丸め</label><select class="input" id="rf-tu">${[[1, '丸めない（1分単位）'], [5, '5分単位で切り捨て'], [10, '10分単位で切り捨て'], [15, '15分単位で切り捨て'], [30, '30分単位で切り捨て']].map(([v, l]) => `<option value="${v}" ${r.timeUnitMin === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <div class="lf-two"><div class="field"><label for="rf-ro">金額の端数</label><select class="input" id="rf-ro">${[['round', '四捨五入'], ['floor', '切り捨て'], ['ceil', '切り上げ']].map(([v, l]) => `<option value="${v}" ${r.rounding === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label for="rf-ru">丸める単位</label><select class="input" id="rf-ru">${[1, 10, 100].map((v) => `<option value="${v}" ${r.roundUnit === v ? 'selected' : ''}>${v}円</option>`).join('')}</select></div>
        ${num('rf-mh', '月の所定時間の標準', r.monthlyHours, 'min="1" max="400" step="0.5"', '月給の人の 1 時間あたりの計算')}</div>
      <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">保存</button></div></form>`, { sticky: true, wide: true });
    $('#rf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
      const v = (id) => $('#' + id, m.el).value;
      await api('/payroll/rules', { method: 'PUT', body: { overtimeRate: +v('rf-ot') / 100, nightRate: +v('rf-ni') / 100, holidayRate: +v('rf-ho') / 100, dailyLimitMin: Math.round(+v('rf-dl') * 60), nightFrom: v('rf-nf'), nightTo: v('rf-nt'),
        holidayWeekdays: [...m.el.querySelectorAll('input[name=hol]:checked')].map((c) => +c.value), closingDay: +v('rf-cd'), timeUnitMin: +v('rf-tu'), rounding: v('rf-ro'), roundUnit: +v('rf-ru'), monthlyHours: +v('rf-mh') } });
      m.close(); UI.toast('基準を保存しました'); load();
    }); };
  };
  view.addEventListener('click', (e) => {
    const mb = e.target.closest('[data-month]'); if (mb) { st.month = +mb.dataset.month ? addMonth(st.month, +mb.dataset.month) : S.today.slice(0, 7); return load(); }
    const sv = e.target.closest('#pay-save'); if (sv) return UI.busy(sv, async () => { const r = await api(`/payroll/${st.nid}/${st.month}/save`, { body: {} }); UI.modal('保存先に置きました', `<p>給与の目安を Excel にして、保存先に置きました。</p><p class="small">場所：${esc(r.file.path)}</p><p class="small">${esc(st.d.note)}</p><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close autofocus>とじる</button></div>`); });
    if (e.target.closest('#pay-rules')) return rulesForm();
  }, { signal: ac.signal });
  view.addEventListener('change', (e) => { if (e.target.id === 'bz-n') { st.nid = e.target.value; load(); } }, { signal: ac.signal });
  await load();
  return () => ac.abort();
}

/* ================= 各園の状況（本部） ================= */
export async function statusView(_p, view) {
  const st = { month: S.today.slice(0, 7) }; const ac = new AbortController();
  const days = (ts) => { if (!ts) return null; return Math.floor((Date.now() - new Date(ts).getTime()) / 86400000); };
  const card = (r) => {
    const sh = r.shift; const t = r.tasks;
    const shiftHtml = !sh.exists ? '<b class="warn-text">まだ ありません</b>' : `<b>${sh.status === 'fixed' ? '確定' : '下書き'}</b>・入力 ${sh.filledPct}%<div class="os-bar" aria-hidden="true"><i style="width:${Math.min(100, sh.filledPct)}%"></i></div><small class="${sh.shortDays ? 'warn-text' : ''}">${sh.shortDays ? `人が足りない日 ${sh.shortDays}日` : '人が足りない日は ありません'}（${sh.people}人）</small>`;
    const taskHtml = t === null ? '<span class="muted">（まだ ありません）</span>' : !t.total ? '<span class="muted">いま出ているタスクは ありません</span>' : `<b>${t.done} / ${t.total}</b> が済み<div class="os-bar" aria-hidden="true"><i style="width:${Math.round((t.done / t.total) * 100)}%"></i></div><small>${t.total - t.done ? `のこり ${t.total - t.done}` : 'ぜんぶ済み'}（アカウントの数で数えています）</small>`;
    return `<div class="card os-card"><h2>${icon('home')}${esc(r.nursery.name)}</h2><dl class="os-list">
      <div><dt>${icon('calendar')}${+st.month.slice(5)}月のシフト</dt><dd>${shiftHtml}</dd></div>
      <div><dt>${icon('board')}必須タスク</dt><dd>${taskHtml}</dd></div>
      <div><dt>${icon('stamp')}確認待ちの書類</dt><dd><b class="${r.docsWaiting ? 'warn-text' : ''}">${r.docsWaiting}件</b></dd></div>
      <div><dt>${icon('sparkle')}AI を使った回数（${+st.month.slice(5)}月）</dt><dd><b>${r.aiCount}回</b></dd></div>
      ${Object.entries(r.operations||{}).map(([key,num])=>`<div><dt>${icon('doc')}${({contracts:'契約・手続き',inspection:'監査対応',allowance:'処遇改善'})[key]}</dt><dd><a href="/${key}?n=${r.nursery.id}">${num.closed} / ${num.count} 件 ${key==='contracts'?'終了':'確認済み'}</a></dd></div>`).join('')}
      <div><dt>${icon('user')}共有アカウントの最終ログイン</dt><dd>${r.shared.length ? r.shared.map((s) => { const n = days(s.lastLogin); return `<span class="os-login ${n === null || n >= 14 ? 'warn-text' : ''}">${esc(s.label)}：${s.lastLogin ? `${esc(fmtWhen(s.lastLogin))}${n >= 1 ? `（${n}日前）` : ''}` : 'まだ ありません'}</span>`; }).join('') : '<span class="muted">共有アカウントは ありません</span>'}</dd></div></dl></div>`;
  };
  const load = async () => {
    const head = `<div class="bz-pick"><div class="bz-month"><button class="btn btn-sm btn-icon" data-month="-1" aria-label="前の月">${icon('back')}</button><b aria-live="polite">${monthLabel(st.month)}</b><button class="btn btn-sm btn-icon" data-month="1" aria-label="次の月">${icon('next')}</button><button class="btn btn-sm" data-month="0">今月</button></div></div>`;
    view.innerHTML = head + UI.loading();
    const d = await api(`/org-status?month=${st.month}`);
    view.innerHTML = `${head}<p class="lead-note">${icon('bulb')}${esc(d.note)}</p>${d.rows.length ? `<div class="os-grid">${d.rows.map(card).join('')}</div>` : UI.empty('園が まだ ありません')}`;
  };
  view.addEventListener('click', (e) => { const mb = e.target.closest('[data-month]'); if (mb) { st.month = +mb.dataset.month ? addMonth(st.month, +mb.dataset.month) : S.today.slice(0, 7); UI.busy(null, load); } }, { signal: ac.signal });
  await load();
  return () => ac.abort();
}
