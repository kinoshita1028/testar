// シフト（F01）：園ごと・月ごとの表（行＝人、列＝日）。園長・主任が作り、職員は確定したものを見る。
// スマホでは「日ごと」「人ごと」で見やすく。日ごとの人数の過不足を色で出す。データは保存先（業務/シフト）の JSON と Excel。
import { S, $, $$, esc, api, UI, can, addEntry, setGuard, icon } from './core.js';
import { askAbout, askButtonHtml } from './ask.js';

addEntry({ key: 'shift', feature: 'shift_view', title: 'シフト', sub: '今月のシフトを見る・つくる', icon: 'calendar', color: 'teal', path: '/shift', home: true, tab: true });

const WD = '日月火水木金土';
const pad = (n) => String(n).padStart(2, '0');
/** 月を進める・戻す（'2026-12' → '2027-01'） */
export const addMonth = (m, step) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + step, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
export const monthLabel = (m) => { const [y, mo] = m.split('-').map(Number); return `${y}年 ${mo}月`; };
const daysIn = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const wdOf = (m, d) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); };
/** 園と月を選ぶ帯（シフト・給与の目安・各園の状況で同じ形）。本部だけ園を選べる */
export const pickerHtml = (nurseries, nid, month) => `<div class="bz-pick">
  ${nurseries.length > 1 ? `<label class="bz-nur"><span class="sr-only">園</span><select class="input" id="bz-n" aria-label="園をえらぶ">${nurseries.map((n) => `<option value="${n.id}" ${n.id === nid ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></label>` : nurseries[0] ? `<b class="bz-nur-name">${esc(nurseries[0].name)}</b>` : ''}
  <div class="bz-month"><button class="btn btn-sm btn-icon" data-month="-1" aria-label="前の月">${icon('back')}</button><b aria-live="polite">${monthLabel(month)}</b><button class="btn btn-sm btn-icon" data-month="1" aria-label="次の月">${icon('next')}</button><button class="btn btn-sm" data-month="0">今月</button></div></div>`;
export async function myNurseries() { return (await api('/nurseries')).nurseries; }
export const trialNote = (trial) => (trial ? '<p class="tiny bz-trial">試用中：保存先がつながっていないので、いまは ほいくAI の中に置いています。</p>' : '');

const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? ''); return m ? +m[1] * 60 + +m[2] : null; };
/** 直しているあいだの、人数と色の数え直し（サーバーの payroll.ts の coverOfDay・shiftStats と同じ決まり。保存すると、サーバーの数で入れかわる） */
function recalc(sh, month) {
  const days = daysIn(month); const p = new Map(sh.patterns.map((q) => [q.key, q])); let filled = 0, shortDays = 0, overDays = 0;
  sh.cover = Array.from({ length: days }, (_x, i) => {
    const day = i + 1; const wd = wdOf(month, day); const spans = [];
    for (const r of sh.rows) { const q = p.get(sh.cells[r.id]?.[String(day)] ?? ''); if (q) filled++; if (q && !q.off) spans.push([toMin(q.start), toMin(q.end)]); }
    const slots = sh.slots.map((s) => { const need = wd === 0 ? 0 : wd === 6 ? s.needSat : s.need; const f = toMin(s.from), t = toMin(s.to); let have = Infinity;
      for (let m = f; m < t; m += 30) have = Math.min(have, spans.filter(([a, b]) => a <= m && b >= Math.min(m + 30, t)).length);
      return { name: s.name, need, have: have === Infinity ? 0 : have }; });
    const needed = slots.filter((s) => s.need > 0);
    const state = !needed.length ? 'none' : needed.some((s) => s.have < s.need) ? 'short' : needed.every((s) => s.have >= s.need + 2) ? 'over' : 'ok';
    if (state === 'short') shortDays++; else if (state === 'over') overDays++;
    return { day, weekday: wd, working: spans.length, slots, state };
  });
  const cells = sh.rows.length * days;
  sh.stats = { rows: sh.rows.length, days, cells, filled, filledPct: cells ? Math.round((filled / cells) * 100) : 0, shortDays, overDays };
}
const STATE_LABEL = { short: '人が足りません', ok: '足りています', over: '多めです', none: '' };
const timeOf = (p) => (p && !p.off ? `${p.start}〜${p.end}` : '');

export async function shiftView(_p, view) {
  const nurseries = await myNurseries();
  if (!nurseries.length) { view.innerHTML = UI.empty('園が まだ ありません', '先に、本部の人が「園・クラス・職員」で園を登録してください。'); return; }
  const st = { nid: (S.me.nurseryId && nurseries.find((n) => n.id === S.me.nurseryId)?.id) || nurseries[0].id, month: S.today.slice(0, 7), d: null, dirty: false, pen: '', mode: window.innerWidth < 720 ? 'day' : 'grid', day: 0, person: '' };
  const ac = new AbortController(); const sig = { signal: ac.signal };

  const pat = () => new Map(st.d.shift.patterns.map((p) => [p.key, p]));
  const cellOf = (rowId, day) => st.d.shift.cells[rowId]?.[String(day)] ?? '';
  const isWish = (rowId, day) => (st.d.shift.wishes[rowId] ?? []).includes(day);
  const markDirty = () => { if (st.dirty) return; st.dirty = true; setGuard(() => UI.confirm('保存していません', 'このページをはなれると、直したところが消えます。はなれますか？', 'はなれる', true)); };
  const clean = () => { st.dirty = false; setGuard(null); };

  /* ---------- 画面のかたまり ---------- */
  const coverRows = (sh) => sh.slots.filter((s) => s.need || s.needSat).length ? sh.slots.map((s, i) => `<tr class="sh-cov"><th class="sh-name" scope="row"><b>${esc(s.name)}</b><small>${esc(s.from)}〜${esc(s.to)}</small></th>${sh.cover.map((c) => { const x = c.slots[i]; const low = x.need > 0 && x.have < x.need; return `<td class="${low ? 'low' : ''}" title="必要 ${x.need}人">${x.need || x.have ? x.have : ''}${low ? `<small>/${x.need}</small>` : ''}</td>`; }).join('')}<td></td></tr>`).join('') : '';
  const grid = () => {
    const sh = st.d.shift; const p = pat(); const days = daysIn(st.month); const today = st.d.today.slice(0, 7) === st.month ? +st.d.today.slice(8) : 0;
    const head = Array.from({ length: days }, (_x, i) => { const d = i + 1; const w = wdOf(st.month, d); const c = sh.cover[i]; return `<th class="sh-day ${w === 0 ? 'sun' : w === 6 ? 'sat' : ''} st-${c.state} ${d === today ? 'today' : ''}" scope="col" data-day="${d}" title="${esc(STATE_LABEL[c.state])}"><span>${d}</span><small>${WD[w]}</small></th>`; }).join('');
    const body = sh.rows.map((r) => { let n = 0; const tds = Array.from({ length: days }, (_x, i) => { const k = cellOf(r.id, i + 1); const q = p.get(k); if (q && !q.off) n++; return `<td class="sh-cell ${q ? 'c-' + esc(q.color) : ''} ${q?.off ? 'is-off' : ''} ${isWish(r.id, i + 1) ? 'wish' : ''}" data-r="${esc(r.id)}" data-d="${i + 1}"${q ? ` title="${esc(q.name)} ${esc(timeOf(q))}"` : ''}>${q ? esc(q.short) : ''}</td>`; }).join('');
      return `<tr><th class="sh-name" scope="row"><b>${esc(r.name)}</b><small>${esc(r.job)}</small>${st.d.canEdit && !r.staffId ? `<button class="sh-rm" data-rm="${esc(r.id)}" aria-label="${esc(r.name)} を表から外す">${icon('x')}</button>` : ''}</th>${tds}<td class="sh-sum">${n}日</td></tr>`; }).join('');
    return `<div class="table-wrap sh-wrap ${st.d.canEdit ? 'can-edit' : ''}"><table class="sh-table"><thead><tr><th class="sh-name sh-corner">名前</th>${head}<th class="sh-sum">勤務</th></tr></thead><tbody>${body}</tbody>${coverRows(sh) ? `<tfoot>${coverRows(sh)}</tfoot>` : ''}</table></div>
      <p class="sh-legend tiny"><span class="lg st-short">人が足りない日</span><span class="lg st-ok">足りている日</span><span class="lg st-over">多めの日</span>${st.d.canEdit ? '<span class="lg wish-lg">希望休</span>' : ''}<span>下の段は、時間帯ごとの人数（いちばん少ない時）。日曜は数えません。</span></p>`;
  };
  const dayPanel = () => {
    const sh = st.d.shift; const p = pat(); const days = daysIn(st.month); if (!st.day || st.day > days) st.day = st.d.today.slice(0, 7) === st.month ? +st.d.today.slice(8) : 1;
    const c = sh.cover[st.day - 1]; const w = wdOf(st.month, st.day);
    const work = sh.rows.map((r) => ({ r, q: p.get(cellOf(r.id, st.day)) })).filter((x) => x.q).sort((a, b) => (a.q.off ? 1 : 0) - (b.q.off ? 1 : 0) || String(a.q.start).localeCompare(String(b.q.start)));
    return `<div class="sh-days" role="tablist" aria-label="日をえらぶ">${Array.from({ length: days }, (_x, i) => { const d = i + 1; const ww = wdOf(st.month, d); return `<button role="tab" aria-selected="${d === st.day}" class="sh-daybtn st-${sh.cover[i].state} ${ww === 0 ? 'sun' : ww === 6 ? 'sat' : ''} ${d === st.day ? 'on' : ''}" data-pickday="${d}"><b>${d}</b><small>${WD[ww]}</small></button>`; }).join('')}</div>
      <div class="card sh-daycard"><h2>${+st.month.slice(5)}月${st.day}日（${WD[w]}）${c.state !== 'none' ? `<span class="chip sh-state st-${c.state}">${STATE_LABEL[c.state]}</span>` : ''}</h2>
      ${c.slots.some((s) => s.need) ? `<ul class="sh-slots">${c.slots.filter((s) => s.need).map((s) => `<li class="${s.have < s.need ? 'low' : ''}"><span>${esc(s.name)}</span><b>${s.have}人</b><small>必要 ${s.need}人</small></li>`).join('')}</ul>` : ''}
      ${work.length ? `<ul class="sh-people">${work.map(({ r, q }) => `<li class="${q.off ? 'is-off' : ''}"><span class="sh-badge c-${esc(q.color)}">${esc(q.short)}</span><div><b>${esc(r.name)}</b><small>${esc(r.job)}</small></div><span class="sh-time">${q.off ? esc(q.name) : esc(timeOf(q))}</span></li>`).join('')}</ul>` : '<p class="muted small quiet-line">この日は、まだ だれも入っていません。</p>'}</div>`;
  };
  const personPanel = () => {
    const sh = st.d.shift; const p = pat(); const days = daysIn(st.month); if (!sh.rows.find((r) => r.id === st.person)) st.person = sh.rows[0]?.id ?? '';
    const r = sh.rows.find((x) => x.id === st.person); if (!r) return '<p class="muted small quiet-line">まだ だれも入っていません。</p>';
    let n = 0; const items = Array.from({ length: days }, (_x, i) => { const d = i + 1; const q = p.get(cellOf(r.id, d)); const w = wdOf(st.month, d); if (q && !q.off) n++; return `<li class="${w === 0 ? 'sun' : w === 6 ? 'sat' : ''} ${q?.off ? 'is-off' : ''} ${!q ? 'blank' : ''}"><span class="sh-date"><b>${d}</b><small>${WD[w]}</small></span>${q ? `<span class="sh-badge c-${esc(q.color)}">${esc(q.short)}</span><b>${esc(q.name)}</b><span class="sh-time">${esc(timeOf(q))}</span>` : '<span class="muted">—</span>'}</li>`; }).join('');
    return `<div class="field"><label for="sh-person">だれのシフト？</label><select class="input" id="sh-person">${sh.rows.map((x) => `<option value="${esc(x.id)}" ${x.id === st.person ? 'selected' : ''}>${esc(x.name)}${x.job ? `（${esc(x.job)}）` : ''}</option>`).join('')}</select></div>
      <p class="small"><b>${esc(r.name)}</b> さんの勤務は <b>${n}日</b> です。</p><ul class="sh-plist">${items}</ul>`;
  };
  const palette = () => `<div class="sh-pens" role="group" aria-label="入れる勤務をえらぶ"><span class="small"><b>入れる勤務</b>：</span>${st.d.shift.patterns.map((q) => `<button class="sh-pen c-${esc(q.color)} ${st.pen === q.key ? 'on' : ''}" data-pen="${esc(q.key)}" aria-pressed="${st.pen === q.key}"><b>${esc(q.short)}</b>${esc(q.name)}${q.off ? '' : `<small>${esc(timeOf(q))}</small>`}</button>`).join('')}
    <button class="sh-pen pen-wish ${st.pen === '*wish' ? 'on' : ''}" data-pen="*wish" aria-pressed="${st.pen === '*wish'}"><b>希</b>希望休のしるし</button><button class="sh-pen pen-clear ${st.pen === '*clear' ? 'on' : ''}" data-pen="*clear" aria-pressed="${st.pen === '*clear'}"><b>×</b>消す</button></div>
    <p class="tiny">勤務をえらんでから、表のマスを押すと入ります（同じものを もう一度 押すと消えます）。</p>`;

  const paint = () => {
    const d = st.d; const sh = d.shift; const fixed = sh?.status === 'fixed'; const wrap = $('.sh-wrap', view); const sc = wrap ? [wrap.scrollLeft, wrap.scrollTop] : null;
    const head = pickerHtml(nurseries, st.nid, st.month);
    if (!sh) { view.innerHTML = `${head}${UI.empty('この月のシフトは、まだ出ていません', '園長・主任がシフトを決めると、ここに出ます。')}`; return; }
    const s = sh.stats;
    view.innerHTML = `${head}
      <div class="sh-status"><span class="chip ${fixed ? 'approved' : 'draft'}">${fixed ? '確定' : d.exists ? '下書き' : 'まだ保存していません'}</span>${st.dirty ? '<span class="chip req">直したところを保存していません</span>' : ''}
        <span class="small muted">${s.rows}人・入力 ${s.filledPct}%${s.shortDays ? `・<b class="warn-text">人が足りない日 ${s.shortDays}日</b>` : s.filled ? '・足りない日は ありません' : ''}</span></div>
      ${d.canEdit && !fixed ? '' : d.canEdit ? '<p class="lead-note">' + icon('bulb') + '確定したシフトは、職員の画面にも出ています。直して保存すると、すぐに入れかわります。</p>' : ''}
      <div class="sh-modes" role="tablist"><button role="tab" class="btn btn-sm ${st.mode === 'grid' ? 'btn-primary' : ''}" data-mode="grid" aria-selected="${st.mode === 'grid'}">${icon('layout')}月の表</button><button role="tab" class="btn btn-sm ${st.mode === 'day' ? 'btn-primary' : ''}" data-mode="day" aria-selected="${st.mode === 'day'}">${icon('calendar')}日ごと</button><button role="tab" class="btn btn-sm ${st.mode === 'person' ? 'btn-primary' : ''}" data-mode="person" aria-selected="${st.mode === 'person'}">${icon('user')}人ごと</button></div>
      ${d.canEdit && st.mode === 'grid' ? palette() : ''}
      <div id="sh-main">${!sh.rows.length ? UI.empty('まだ だれも入っていません', d.canEdit ? '「人を足す」から、シフトに入る人を足してください。本部が職員台帳に登録すると、自動で並びます。' : '') : st.mode === 'grid' ? grid() : st.mode === 'day' ? dayPanel() : personPanel()}</div>
      ${d.canEdit ? `<div class="btn-row sh-acts"><button class="btn btn-primary" id="sh-save">${icon('check')}${fixed ? '保存する' : '下書きを保存'}</button>${fixed ? `<button class="btn" id="sh-unfix">${icon('undo')}下書きにもどす</button>` : `<button class="btn btn-accent" id="sh-fix">${icon('stamp')}確定して みんなに見せる</button>`}
        <button class="btn" id="sh-ai">${icon('sparkle')}AI に案を出してもらう</button><button class="btn" id="sh-add">${icon('plus')}人を足す</button>${d.canSettings ? `<button class="btn" id="sh-set">${icon('settings')}勤務の型・必要な人数</button>` : ''}</div>` : ''}
      <div class="btn-row sh-acts2">${d.exists ? `<a class="btn btn-sm" href="/api/shift/${st.nid}/${st.month}/xlsx" download>${icon('file')}Excel で出す</a>` : ''}${can('consult') ? askButtonHtml('sh-ask') : ''}</div>
      ${d.canEdit && d.file?.path ? `<p class="tiny">保存先の場所：${esc(d.file.path)}</p>` : ''}${d.canEdit ? trialNote(d.trial) : ''}`;
    const w2 = $('.sh-wrap', view); if (sc && w2) { w2.scrollLeft = sc[0]; w2.scrollTop = sc[1]; }
  };
  const load = async () => {
    view.innerHTML = pickerHtml(nurseries, st.nid, st.month) + UI.loading();
    try { st.d = await api(`/shift/${st.nid}/${st.month}`); clean(); if (!st.d.canEdit && st.mode === 'grid' && window.innerWidth < 720) st.mode = 'day'; paint(); }
    catch (e) { view.innerHTML = pickerHtml(nurseries, st.nid, st.month) + `<div class="card"><h2>${icon('alert')}ひらけませんでした</h2><p>${esc(e.message || '')}</p></div>`; }
  };
  const leaveOk = async () => !st.dirty || (await UI.confirm('保存していません', '月や園を変えると、直したところが消えます。変えますか？', '変える', true));
  const body = () => ({ rows: st.d.shift.rows, cells: st.d.shift.cells, wishes: st.d.shift.wishes, version: st.d.version });
  const save = async (status, btn) => UI.busy(btn, async () => {
    try {
      const r = await api(`/shift/${st.nid}/${st.month}`, { method: 'PUT', body: { ...body(), status } });
      st.d = { ...st.d, exists: true, version: r.version, shift: r.shift, file: r.file }; clean(); paint();
      UI.toast(status === 'fixed' ? '確定しました。職員の画面にも出ます' : '保存しました');
    } catch (e) { if (e.code === 'CONFLICT_COPY') { await UI.modal('ほかの人が先に保存していました', `<p>${esc(e.message)}</p><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close autofocus>開き直す</button></div>`).done; clean(); return load(); } throw e; }
  });

  /* ---------- 人を足す・設定・AI ---------- */
  const addPerson = () => {
    const used = new Set(st.d.shift.rows.map((r) => r.staffId).filter(Boolean)); const opts = (st.d.staffOptions ?? []).filter((s) => !used.has(s.staffId));
    const m = UI.modal('シフトに入る人を足す', `<form id="ap">${opts.length ? `<div class="field"><label>職員台帳の人 <span class="hint">本部が登録した人</span></label><div class="checks">${opts.map((s) => `<label class="check"><input type="checkbox" name="led" value="${esc(s.staffId)}"> ${esc(s.name)}${s.job ? `（${esc(s.job)}）` : ''}</label>`).join('')}</div></div>` : ''}
      <div class="field"><label for="ap-n">台帳にない人を足す <span class="hint">応援の人など。名前と職種だけ</span></label><input class="input" id="ap-n" maxlength="40" placeholder="名前"><input class="input" id="ap-j" maxlength="30" placeholder="職種（例：パート）" style="margin-top:8px"></div>
      <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">足す</button></div></form>`, { sticky: true });
    $('#ap', m.el).onsubmit = (e) => {
      e.preventDefault(); let n = 0;
      for (const c of $$('input[name=led]:checked', m.el)) { const s = opts.find((x) => x.staffId === c.value); st.d.shift.rows.push({ id: crypto.randomUUID(), staffId: s.staffId, name: s.name, job: s.job }); n++; }
      const name = $('#ap-n', m.el).value.trim(); if (name) { st.d.shift.rows.push({ id: crypto.randomUUID(), staffId: null, name, job: $('#ap-j', m.el).value.trim() }); n++; }
      if (!n) return UI.toast('足す人を選ぶか、名前を入れてください。', true);
      recalc(st.d.shift, st.month); markDirty(); m.close(); paint();
    };
  };
  const COLORS = [['sky', '水色'], ['green', '緑'], ['orange', 'オレンジ'], ['purple', '紫'], ['pink', 'ピンク'], ['yellow', '黄'], ['teal', '青緑'], ['blue', '青'], ['red', '赤'], ['brown', '茶'], ['indigo', 'あい色'], ['gray', '灰']];
  const settings = () => {
    const pRow = (q = {}) => `<div class="set-row" data-key="${esc(q.key ?? '')}"><input class="input s-name" maxlength="12" placeholder="名前（例：早番）" value="${esc(q.name ?? '')}" aria-label="名前"><input class="input s-short" maxlength="2" placeholder="しるし" value="${esc(q.short ?? '')}" aria-label="しるし（1〜2 字）">
      <label class="check s-offl"><input type="checkbox" class="s-off" ${q.off ? 'checked' : ''}> 休み</label><input class="input s-start" type="time" value="${esc(q.start ?? '')}" aria-label="始まり"><input class="input s-end" type="time" value="${esc(q.end ?? '')}" aria-label="終わり"><input class="input s-break" type="number" min="0" max="600" step="5" value="${q.breakMin ?? 60}" aria-label="休憩（分）" title="休憩（分）">
      <select class="input s-color" aria-label="色">${COLORS.map(([k, l]) => `<option value="${k}" ${(q.color ?? 'gray') === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button type="button" class="btn btn-sm btn-icon s-del" aria-label="この行を消す">${icon('trash')}</button></div>`;
    const sRow = (s = {}) => `<div class="set-row slot" ><input class="input s-name" maxlength="12" placeholder="名前（例：朝）" value="${esc(s.name ?? '')}" aria-label="名前"><input class="input s-start" type="time" value="${esc(s.from ?? '')}" aria-label="何時から"><input class="input s-end" type="time" value="${esc(s.to ?? '')}" aria-label="何時まで">
      <label class="s-num">平日<input class="input s-need" type="number" min="0" max="99" value="${s.need ?? 1}"></label><label class="s-num">土曜<input class="input s-sat" type="number" min="0" max="99" value="${s.needSat ?? 1}"></label><button type="button" class="btn btn-sm btn-icon s-del" aria-label="この行を消す">${icon('trash')}</button></div>`;
    const m = UI.modal('勤務の型と、必要な人数', `<form id="sf"><p class="small muted">この園のシフトで使う「勤務の型」と、時間帯ごとに要る人数を決めます。園長と本部が変えられます。</p>
      <h3>勤務の型 <span class="hint">名前・しるし・始まり・終わり・休憩（分）・色</span></h3><div id="sf-p">${st.d.shift.patterns.map(pRow).join('')}</div><button type="button" class="btn btn-sm" id="sf-padd">${icon('plus')}型を足す</button>
      <h3>時間帯ごとの必要な人数 <span class="hint">足りない日は、表で赤くなります。日曜は数えません</span></h3><div id="sf-s">${st.d.shift.slots.map(sRow).join('')}</div><button type="button" class="btn btn-sm" id="sf-sadd">${icon('plus')}時間帯を足す</button>
      <div class="btn-row end" style="margin-top:16px"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">保存</button></div></form>`, { sticky: true, wide: true });
    m.el.addEventListener('click', (e) => {
      if (e.target.closest('.s-del')) e.target.closest('.set-row').remove();
      if (e.target.closest('#sf-padd')) $('#sf-p', m.el).insertAdjacentHTML('beforeend', pRow());
      if (e.target.closest('#sf-sadd')) $('#sf-s', m.el).insertAdjacentHTML('beforeend', sRow());
    });
    $('#sf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
      const patterns = $$('#sf-p .set-row', m.el).map((r) => ({ key: r.dataset.key, name: $('.s-name', r).value, short: $('.s-short', r).value, off: $('.s-off', r).checked, start: $('.s-start', r).value, end: $('.s-end', r).value, breakMin: +$('.s-break', r).value || 0, color: $('.s-color', r).value }));
      const slots = $$('#sf-s .set-row', m.el).map((r) => ({ name: $('.s-name', r).value, from: $('.s-start', r).value, to: $('.s-end', r).value, need: +$('.s-need', r).value || 0, needSat: +$('.s-sat', r).value || 0 }));
      const bad = patterns.find((q) => q.name && !q.off && !(q.start && q.end && q.start < q.end)); if (bad) return UI.toast(`「${bad.name}」の始まりと終わりの時刻を確かめてください。`, true);
      await api(`/shift-settings/${st.nid}`, { method: 'PUT', body: { patterns, slots } }); m.close(); UI.toast('保存しました');
      if (st.dirty) { const keep = body(); st.d = await api(`/shift/${st.nid}/${st.month}`); Object.assign(st.d.shift, { rows: keep.rows, cells: keep.cells, wishes: keep.wishes }); recalc(st.d.shift, st.month); st.dirty = false; markDirty(); paint(); } else load();
    }); };
  };
  const aiDraft = async (btn) => {
    if (!st.d.shift.rows.length) return UI.toast('先に「人を足す」で、シフトに入る人を足してください。', true);
    const filled = st.d.shift.stats.filled || Object.values(st.d.shift.cells).some((r) => Object.keys(r).length);
    const m = UI.modal('AI に案を出してもらう', `<p>希望休のしるしと、時間帯ごとの必要な人数をもとに、<b>この月の下書き</b>を AI が作ります。</p>
      <ul class="small" style="padding-left:1.2em;line-height:1.8"><li>AI の案は <b>まちがうことがあります</b>。かならず人が見て、直してから保存してください。</li><li>AI には、名前を送りません（「職員1」のように番号で送ります）。職種・希望休の日・勤務の型は送ります。</li>${filled ? '<li><b>いま入っている勤務は、AI の案で入れかわります</b>（保存するまでは、元にもどせます）。</li>' : ''}</ul>
      <div class="btn-row end" style="margin-top:14px"><button class="btn" data-close>やめる</button><button class="btn btn-primary" data-close="go" autofocus>${icon('sparkle')}案を出してもらう</button></div>`);
    if ((await m.done) !== 'go') return;
    UI.busy(btn, async () => {
      const r = await api(`/shift/${st.nid}/${st.month}/draft`, { body: { rows: st.d.shift.rows, wishes: st.d.shift.wishes } });
      st.d.shift = { ...r.shift, status: st.d.shift.status }; markDirty(); paint();
      UI.modal(r.source === 'ai' ? 'AI の案を入れました' : '下書きを入れました', `<p>${esc(r.note)}</p>${r.sample ? '<p><span class="chip std">見本の返事</span></p>' : ''}<p class="small">まだ保存していません。表を見て直してから「下書きを保存」を押してください。</p><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close autofocus>表を見る</button></div>`);
    });
  };
  const context = () => {
    const sh = st.d.shift; const p = pat(); const days = daysIn(st.month); const n = nurseries.find((x) => x.id === st.nid)?.name ?? '';
    const lines = [`${n} ${monthLabel(st.month)}のシフト（${sh.status === 'fixed' ? '確定' : '下書き'}）`, `勤務の型：${sh.patterns.map((q) => `${q.short}＝${q.name}${q.off ? '' : ' ' + timeOf(q)}`).join('、')}`,
      `必要な人数：${sh.slots.map((s) => `${s.name} ${s.from}〜${s.to} 平日${s.need}人・土曜${s.needSat}人`).join('、') || 'なし'}`, `人が足りない日：${sh.cover.filter((c) => c.state === 'short').map((c) => c.day + '日').join('、') || 'なし'}`, '（行＝人、左から 1 日〜。空きは「・」）'];
    sh.rows.forEach((r, i) => lines.push(`職員${i + 1}（${r.job || '職種なし'}）：${Array.from({ length: days }, (_x, d) => p.get(cellOf(r.id, d + 1))?.short ?? '・').join('')}`));   // 名前は渡さない
    return lines.join('\n');
  };

  /* ---------- 操作 ---------- */
  view.addEventListener('click', async (e) => {
    const t = e.target;
    const mb = t.closest('[data-month]'); if (mb) { if (!(await leaveOk())) return; st.month = +mb.dataset.month ? addMonth(st.month, +mb.dataset.month) : S.today.slice(0, 7); st.day = 0; return load(); }
    const mode = t.closest('[data-mode]'); if (mode) { st.mode = mode.dataset.mode; return paint(); }
    const pd = t.closest('[data-pickday]'); if (pd) { st.day = +pd.dataset.pickday; paint(); $('.sh-daybtn.on', view)?.scrollIntoView({ block: 'nearest', inline: 'center' }); return; }
    const dh = t.closest('th.sh-day'); if (dh) { st.day = +dh.dataset.day; st.mode = 'day'; return paint(); }
    const pen = t.closest('[data-pen]'); if (pen) { st.pen = st.pen === pen.dataset.pen ? '' : pen.dataset.pen; $$('.sh-pen', view).forEach((b) => { const on = b.dataset.pen === st.pen; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); return; }
    const rm = t.closest('[data-rm]'); if (rm) { const r = st.d.shift.rows.find((x) => x.id === rm.dataset.rm); if (!(await UI.confirm('表から外しますか？', `「${r.name}」さんの行を、この月のシフトから外します。`, '外す', true))) return; st.d.shift.rows = st.d.shift.rows.filter((x) => x !== r); delete st.d.shift.cells[r.id]; delete st.d.shift.wishes[r.id]; recalc(st.d.shift, st.month); markDirty(); return paint(); }
    const cell = t.closest('td.sh-cell');
    if (cell && st.d.canEdit) {
      if (!st.pen) return UI.toast('先に、上の「入れる勤務」から 1 つ えらんでください。');
      const r = cell.dataset.r, d = +cell.dataset.d; const sh = st.d.shift;
      if (st.pen === '*wish') { const a = new Set(sh.wishes[r] ?? []); if (a.has(d)) a.delete(d); else a.add(d); sh.wishes[r] = [...a].sort((x, y) => x - y); }
      else { const row = (sh.cells[r] ??= {}); if (st.pen === '*clear' || row[String(d)] === st.pen) delete row[String(d)]; else row[String(d)] = st.pen; }
      recalc(sh, st.month); markDirty(); return paint();   // 人数と色を、その場で数え直す
    }
    if (t.closest('#sh-save')) return save(st.d.shift.status, t.closest('#sh-save'));
    if (t.closest('#sh-fix')) { const sd = st.d.shift.stats.shortDays; if (!(await UI.confirm('確定しますか？', `このシフトを確定して、職員の画面にも出します。${st.dirty ? '' : sd ? `（人が足りない日が ${sd}日 あります。）` : ''}あとからでも直せます。`, '確定する'))) return; return save('fixed', t.closest('#sh-fix')); }
    if (t.closest('#sh-unfix')) { if (!(await UI.confirm('下書きにもどしますか？', '職員の画面からは、このシフトが見えなくなります。', '下書きにもどす'))) return; return save('draft', t.closest('#sh-unfix')); }
    if (t.closest('#sh-add')) return addPerson();
    if (t.closest('#sh-set')) return settings();
    if (t.closest('#sh-ai')) return aiDraft(t.closest('#sh-ai'));
    if (t.closest('#sh-ask')) { if (!(await leaveOk())) return; clean(); return askAbout({ feature: st.d.canEdit ? 'shift_edit' : 'shift_view', title: `シフト ${monthLabel(st.month)}`, context: context() }); }
  }, sig);
  view.addEventListener('change', async (e) => {
    if (e.target.id === 'bz-n') { if (!(await leaveOk())) { e.target.value = st.nid; return; } st.nid = e.target.value; return load(); }
    if (e.target.id === 'sh-person') { st.person = e.target.value; paint(); }
  }, sig);
  await load();
  return () => { ac.abort(); setGuard(null); };
}
