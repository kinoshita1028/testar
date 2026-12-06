// ポータルの部品：お知らせ・必須タスク（ホームの決まった場所／出す画面）、外部リンク、月のカレンダー、ホームの並べ替え、デザインの設定。
import { S, $, $$, esc, api, go, UI, addEntry, can, entriesFor, loadPortal, linkAttrs, fmtDate, ROLE, icon, THEMES, themePicker, bindThemePicker, setMyTheme, loadMe, applyTheme, isHq } from './core.js';

addEntry({ key: 'notices', when: () => S.me?.role === 'director' || can('notices_edit'), title: 'お知らせを出す', sub: 'お知らせ・必須タスクと、済みの数', icon: 'board', color: 'orange', path: '/notices', home: true });
addEntry({ key: 'links', feature: 'links_edit', title: '外部リンク', sub: 'ホームとメニューに出すリンク', icon: 'link', color: 'sky', path: '/links' });

const day = (iso) => fmtDate(iso).replace(/（.*/, '');
const daysTo = (iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(S.today + 'T00:00:00Z')) / 86400000);
const dueText = (n) => { if (!n.due) return ''; const d = daysTo(n.due); return d < 0 ? `期限をすぎています（${day(n.due)}）` : d === 0 ? '期限：きょう' : d === 1 ? '期限：あした' : `期限：${fmtDate(n.due)}`; };

/* ================= ホーム：お知らせ・必須タスク（決まった場所。隠せない） ================= */
const noticeRow = (n) => {
  const task = n.kind === 'task'; const late = task && !n.done && n.due && daysTo(n.due) < 0;
  return `<li class="nb-item ${task ? 'is-task' : ''} ${n.done ? 'is-done' : ''} ${late ? 'is-late' : ''}" data-notice="${n.id}">
    <span class="chip ${task ? 'req' : 'std'}">${task ? '必須タスク' : 'お知らせ'}</span>
    <div class="nb-body"><b>${esc(n.title)}</b>${n.body ? `<p>${esc(n.body)}</p>` : ''}<small>${esc(n.from)}から${n.due ? `・<span class="${late ? 'warn-text' : ''}">${esc(dueText(n))}</span>` : ''}</small></div>
    ${task ? `<button class="btn btn-sm ${n.done ? '' : 'btn-primary'} nb-done" data-done="${n.done ? '0' : '1'}" aria-pressed="${n.done}">${icon('check')}${n.done ? '済み（とりけす）' : '済みにする'}</button>` : ''}</li>`;
};
export function noticeBoard(portal) {
  const list = portal?.notices ?? []; const left = list.filter((n) => n.kind === 'task' && !n.done).length;
  return `<section class="section notice-board" id="notice-board" aria-label="お知らせ・必須タスク"><h3 class="section-title">${icon('board')}お知らせ・必須タスク${left ? `<span class="badge">${left}</span>` : ''}</h3>
    ${!portal ? '<p class="muted small quiet-line">お知らせを読みこめませんでした。あとで もう一度 ひらいてください。</p>' : list.length ? `<ul class="nb-list">${list.map(noticeRow).join('')}</ul>` : '<p class="muted small quiet-line">いま、お知らせは ありません。</p>'}
    ${portal?.canPost ? `<p class="nb-foot"><button class="linklike" data-go="/notices">${icon('edit')}お知らせを出す・済みの数を見る</button></p>` : ''}</section>`;
}
/** 「済みにする」を押したら、その場で書きかえる（共有アカウントは、アカウントで 1 つ） */
export function bindNoticeBoard(view, signal) {
  view.addEventListener('click', (e) => {
    const b = e.target.closest('.nb-done'); if (!b) return; const li = b.closest('[data-notice]');
    UI.busy(b, async () => {
      const done = b.dataset.done === '1';
      await api(`/notices/${li.dataset.notice}/done`, { body: { done } });
      const p = await loadPortal(true); const box = $('#notice-board', view); if (box) box.outerHTML = noticeBoard(p);
      UI.toast(done ? '済みにしました' : '済みを とりけしました');
    });
  }, { signal });
}

/* ================= ホーム：外部リンク ================= */
export function linksSection(portal) {
  const ls = portal?.links ?? []; if (!ls.length) return '';
  return `<section class="section home-links"><h3 class="section-title">${icon('link')}リンク</h3><div class="link-chips">${ls.map((l) => `<a class="link-chip" ${linkAttrs(l)}><span class="ti" style="background:var(--cr-${esc(l.color || 'sky')})">${icon(l.icon || 'link')}</span><span class="lc-name">${esc(l.name)}</span>${icon('external')}</a>`).join('')}</div>
    <p class="tiny">リンクは、べつの画面（新しいタブ）で ひらきます。</p></section>`;
}

/* ================= ホーム：月のカレンダー（行事と、お知らせ・タスクの期限） ================= */
export const calendarSection = () => `<section class="section home-cal" id="home-cal"><h3 class="section-title">${icon('calendar')}カレンダー</h3><div class="cal" id="cal">${UI.loading()}</div></section>`;
const KIND = { event: '行事', task: '必須タスク', notice: 'お知らせ' };
function calendarHtml(d) {
  const [y, m] = d.month.split('-').map(Number); const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const by = {}; for (const it of d.items) (by[it.date] ??= []).push(it);
  const cells = []; for (let i = 0; i < first; i++) cells.push('<div class="cal-cell cal-blank" aria-hidden="true"></div>');
  for (let n = 1; n <= days; n++) {
    const iso = `${d.month}-${String(n).padStart(2, '0')}`; const its = by[iso] ?? []; const dow = (first + n - 1) % 7;
    cells.push(`<div class="cal-cell ${iso === d.today ? 'today' : ''} ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''} ${its.length ? 'has' : ''}"${its.length ? ` title="${esc(its.map((x) => x.title).join('、'))}"` : ''}>
      <span class="cal-num">${n}</span>${its.slice(0, 3).map((x) => `<span class="cal-dot k-${x.kind}"><i aria-hidden="true"></i><em>${esc(x.title)}</em></span>`).join('')}${its.length > 3 ? `<span class="cal-more">ほか ${its.length - 3}</span>` : ''}</div>`);
  }
  const list = d.items.length ? `<ul class="cal-list">${d.items.map((x) => `<li class="k-${x.kind} ${x.done ? 'is-done' : ''}"><span class="cal-when">${esc(fmtDate(x.date))}</span><span class="cal-kind">${KIND[x.kind]}</span><span class="cal-what">${esc(x.title)}${x.note ? `<small>${esc(x.note)}</small>` : ''}${x.done ? '<small>済み</small>' : ''}</span></li>`).join('')}</ul>`
    : '<p class="muted small quiet-line">この月には、行事も 期限も ありません。</p>';
  return `<div class="cal-head"><button class="btn btn-sm btn-icon" data-cal="-1" aria-label="前の月">${icon('back')}</button><b aria-live="polite">${y}年 ${m}月</b><button class="btn btn-sm btn-icon" data-cal="1" aria-label="次の月">${icon('next')}</button>
      <button class="btn btn-sm" data-cal="0">今月</button></div>
    <div class="cal-grid" role="group" aria-label="${y}年${m}月">${'日月火水木金土'.split('').map((w, i) => `<div class="cal-dow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('')}${cells.join('')}</div>
    <p class="cal-legend tiny"><span class="cal-dot k-event"><i></i>行事</span><span class="cal-dot k-task"><i></i>必須タスクの期限</span><span class="cal-dot k-notice"><i></i>お知らせの期限</span></p>${list}`;
}
export function mountCalendar(view, signal) {
  const box = $('#cal', view); if (!box) return; let month = '';
  const load = async (m) => { try { const d = await api('/calendar' + (m ? `?month=${m}` : '')); month = d.month; box.innerHTML = calendarHtml(d); } catch { box.innerHTML = '<p class="muted small quiet-line">カレンダーを読みこめませんでした。</p>'; } };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cal]'); if (!b || !month) return; const step = +b.dataset.cal; if (!step) return load('');
    const [y, m] = month.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + step, 1)); load(`${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`);
  }, { signal });
  load('');
}

/* ================= ホームの並べ替え・お気に入り・隠す（アカウントごと） ================= */
const SECTIONS = [['sec:links', 'リンク'], ['sec:calendar', 'カレンダー'], ['sec:recent', 'つづきから（書きかけ・さいきんの相談）']];
/** 保存したら true を返す（ホームを かき直す合図） */
export async function customizeHome(leader) {
  const prefs = S.me.prefs?.home ?? {}; const hidden = new Set(prefs.hidden ?? []); const fav = new Set(prefs.fav ?? []);
  const all = entriesFor({ home: true }); const pos = (k) => { const i = (prefs.order ?? []).indexOf(k); return i < 0 ? 999 : i; };
  let rows = all.map((e, i) => [e, pos(e.key), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([e]) => e);
  const secs = leader ? [['sec:events', 'これからの行事'], ...SECTIONS] : SECTIONS;
  const rowHtml = (e, i) => `<li class="hc-row" data-key="${esc(e.key)}"><span class="ti" style="background:var(--cr-${e.color || 'teal'})">${icon(e.icon || 'sparkle')}</span><b>${esc(e.title)}</b>
    <span class="hc-acts"><button type="button" class="btn btn-sm btn-icon hc-fav ${fav.has(e.key) ? 'on' : ''}" aria-pressed="${fav.has(e.key)}" aria-label="${esc(e.title)}を お気に入りにする" title="お気に入り（いちばん前に出します）">${icon('sparkle')}</button>
      <button type="button" class="btn btn-sm btn-icon" data-move="-1" aria-label="${esc(e.title)}を 上へ" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button><button type="button" class="btn btn-sm btn-icon" data-move="1" aria-label="${esc(e.title)}を 下へ" ${i === rows.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
      <label class="check hc-show"><input type="checkbox" ${hidden.has(e.key) ? '' : 'checked'}><span>出す</span></label></span></li>`;
  const m = UI.modal('ホームを ならべかえる', `<p class="small muted" style="margin-top:0">このアカウントだけの設定です。隠した入口も、メニューからは いつでも開けます。</p>
    <ul class="hc-list" id="hc-list"></ul>
    <h3 class="hc-h">ホームに出すもの</h3><div class="checks" id="hc-secs">${secs.map(([k, l]) => `<label class="check"><input type="checkbox" value="${k}" ${hidden.has(k) ? '' : 'checked'}><span>${esc(l)}</span></label>`).join('')}</div>
    <p class="notice small hc-note">${icon('board')}<span>「お知らせ・必須タスク」は 大事な連絡なので、隠せません。</span></p>
    <div class="btn-row end" style="margin-top:14px"><button type="button" class="btn" id="hc-reset">はじめの並びに戻す</button><button type="button" class="btn btn-primary" id="hc-save">${icon('check')}保存</button></div>`, { wide: true });
  const list = $('#hc-list', m.el); const draw = () => { list.innerHTML = rows.map(rowHtml).join(''); };
  draw();
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.hc-row'); if (!li) return; const k = li.dataset.key; const i = rows.findIndex((r) => r.key === k);
    const f = e.target.closest('.hc-fav'); const mv = e.target.closest('[data-move]');
    if (f) { if (fav.has(k)) fav.delete(k); else fav.add(k); draw(); list.querySelector(`[data-key="${CSS.escape(k)}"] .hc-fav`)?.focus(); }
    else if (mv) { const j = i + +mv.dataset.move; if (j < 0 || j >= rows.length) return; [rows[i], rows[j]] = [rows[j], rows[i]]; draw(); (list.querySelector(`[data-key="${CSS.escape(k)}"] [data-move="${mv.dataset.move}"]:not(:disabled)`) ?? list.querySelector(`[data-key="${CSS.escape(k)}"] [data-move]:not(:disabled)`))?.focus(); }
  });
  list.addEventListener('change', (e) => { const li = e.target.closest('.hc-row'); if (!li) return; if (e.target.checked) hidden.delete(li.dataset.key); else hidden.add(li.dataset.key); });
  const save = async (body) => { const r = await api('/home-prefs', { method: 'PUT', body }); S.me.prefs = { ...(S.me.prefs ?? {}), home: r.home }; m.close('saved'); UI.toast('ホームを かえました'); };
  $('#hc-save', m.el).onclick = (e) => UI.busy(e.currentTarget, () => {
    for (const cb of $$('#hc-secs input', m.el)) { if (cb.checked) hidden.delete(cb.value); else hidden.add(cb.value); }
    return save({ order: rows.map((r) => r.key), fav: rows.filter((r) => fav.has(r.key)).map((r) => r.key), hidden: [...hidden] });
  });
  $('#hc-reset', m.el).onclick = (e) => UI.busy(e.currentTarget, () => save({ order: [], fav: [], hidden: [] }));
  return (await m.done) === 'saved';
}

/* ================= 見せる相手（園・役割）をえらぶ部品（お知らせ・リンク共通） ================= */
const ROLE_KEYS = ['hq', 'director', 'chief', 'staff'];
const targetFields = (nurseries, t, roles = ROLE_KEYS) => `${nurseries ? `<div class="field"><span class="label">見せる園 <span class="hint">どれも選ばなければ、全部の園</span></span><div class="checks tg-n">${nurseries.map((n) => `<label class="check"><input type="checkbox" value="${n.id}" ${t.nurseries.includes(n.id) ? 'checked' : ''}><span>${esc(n.name)}</span></label>`).join('') || '<span class="hint">まだ園が登録されていません。</span>'}</div></div>` : ''}
  <div class="field"><span class="label">見せる役割 <span class="hint">どれも選ばなければ、みんな</span></span><div class="checks tg-r row">${roles.map((r) => `<label class="check"><input type="checkbox" value="${r}" ${t.roles.includes(r) ? 'checked' : ''}><span>${ROLE[r]}</span></label>`).join('')}</div></div>`;
const readTarget = (el) => ({ nurseries: $$('.tg-n input:checked', el).map((x) => x.value), roles: $$('.tg-r input:checked', el).map((x) => x.value) });
const targetText = (t, nurseries) => { const ns = t.nurseries.map((id) => nurseries.find((n) => n.id === id)?.name).filter(Boolean); return `${ns.length ? ns.join('・') : '全部の園'}／${t.roles.length ? t.roles.map((r) => ROLE[r]).join('・') : 'みんな'}`; };

/* ================= お知らせ・必須タスクを出す画面（本部：法人ぜんたい／園長：自分の園） ================= */
export async function noticesView(_p, view) {
  const d = await api('/notices?manage=1'); const org = d.scope === 'org';
  const card = (n) => { const task = n.kind === 'task'; const pct = n.targetCount ? Math.round((n.doneCount / n.targetCount) * 100) : 0;
    return `<div class="card nm-card ${n.closed ? 'is-closed' : ''}" data-id="${n.id}"><div class="nm-head"><span class="chip ${task ? 'req' : 'std'}">${task ? '必須タスク' : 'お知らせ'}</span>${n.closed ? '<span class="chip">おわり</span>' : ''}<b>${esc(n.title)}</b></div>
      ${n.body ? `<p class="nm-body">${esc(n.body)}</p>` : ''}
      <p class="small muted nm-meta">${esc(n.from)}から・見せる相手：${esc(targetText(n.target, d.nurseries))}${n.due ? `・${esc(dueText(n))}` : ''}</p>
      ${task ? `<div class="nm-done" role="img" aria-label="済み ${n.doneCount} / ${n.targetCount} アカウント"><span class="nm-bar"><i style="width:${pct}%"></i></span><b>済み ${n.doneCount} / ${n.targetCount}</b><small>アカウント</small></div>` : ''}
      <div class="btn-row end"><button class="btn btn-sm" data-act="edit">${icon('edit')}直す</button><button class="btn btn-sm" data-act="${n.closed ? 'open' : 'close'}">${n.closed ? 'もう一度 出す' : 'おわりにする'}</button><button class="btn btn-sm btn-danger" data-act="del">${icon('trash')}消す</button></div></div>`; };
  view.innerHTML = `<p class="lead-note">${icon('bulb')}${org ? '全部の園、えらんだ園、えらんだ役割に向けて出せます。' : 'あなたの園の人に向けて出せます。'}ホームの決まった場所に出ます。必須タスクは、見た人が「済み」を押せて、ここで済みの数が分かります（みんなで使うアカウントは、1 つと数えます）。</p>
    <div class="btn-row" style="margin-bottom:18px"><button class="btn btn-primary btn-lg" id="nm-new">${icon('plus')}あたらしく出す</button></div>
    ${d.notices.length ? d.notices.map(card).join('') : UI.empty('まだ 出したものは ありません', '「あたらしく出す」から、お知らせ や 必須タスクを出せます。')}`;
  const reload = () => go('/notices', { replace: true, force: true });
  const form = (n) => {
    const t = n?.target ?? { nurseries: [], roles: [] }; const own = n && n.from !== '本部';   // 園から出したものは、その園の中だけ
    const m = UI.modal(n ? 'お知らせを直す' : 'あたらしく出す', `<form id="nf">
      <div class="field"><span class="label">種類</span><div class="checks row"><label class="check"><input type="radio" name="kind" value="notice" ${n?.kind === 'task' ? '' : 'checked'}><span>お知らせ</span></label><label class="check"><input type="radio" name="kind" value="task" ${n?.kind === 'task' ? 'checked' : ''}><span>必須タスク<span class="hint">（「済み」を押してもらう）</span></span></label></div></div>
      <div class="field"><label for="nf-t">題名</label><input class="input" id="nf-t" maxlength="80" required value="${esc(n?.title ?? '')}" autofocus></div>
      <div class="field"><label for="nf-b">本文 <span class="hint">短い連絡だけ。子どもや保護者の名前は書かないでください</span></label><textarea class="input" id="nf-b" rows="4" maxlength="1000">${esc(n?.body ?? '')}</textarea></div>
      <div class="field"><label for="nf-d">期限 <span class="hint">なくても出せます</span></label><input class="input" id="nf-d" type="date" value="${esc(n?.due ?? '')}"></div>
      ${targetFields(org && !own ? d.nurseries : null, t, org && !own ? ROLE_KEYS : ['director', 'chief', 'staff'])}
      <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">${n ? '保存' : '出す'}</button></div></form>`, { sticky: true });
    $('#nf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
      const body = { kind: $('[name=kind]:checked', m.el).value, title: $('#nf-t', m.el).value, body: $('#nf-b', m.el).value, due: $('#nf-d', m.el).value || null, ...readTarget(m.el) };
      await api(n ? `/notices/${n.id}` : '/notices', { method: n ? 'PUT' : 'POST', body }); m.close(); UI.toast(n ? '保存しました' : '出しました'); reload();
    }); };
  };
  $('#nm-new').onclick = () => form(null);
  view.onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const n = d.notices.find((x) => x.id === b.closest('[data-id]').dataset.id); const act = b.dataset.act;
    if (act === 'edit') return form(n);
    if (act === 'del' && !(await UI.confirm('消しますか？', `「${n.title}」を消します。済みの記録も消えます。`, '消す', true))) return;
    UI.busy(b, async () => {
      if (act === 'del') await api(`/notices/${n.id}`, { method: 'DELETE' }); else await api(`/notices/${n.id}`, { method: 'PUT', body: { closed: act === 'close' } });
      UI.toast(act === 'del' ? '消しました' : act === 'close' ? 'おわりにしました' : 'もう一度 出しました'); reload();
    });
  };
  return () => { view.onclick = null; };
}

/* ================= 外部リンクを足す画面（本部） ================= */
const ICON_LABEL = { link: 'リンク', external: '外のページ', calendar: 'カレンダー', mail: 'メール', folder: 'フォルダ', doc: '書類', chart: 'グラフ', users: '人', board: 'けいじばん', book: '本', home: 'いえ', search: 'さがす', shield: 'たて', bulb: 'ひらめき', sparkle: 'きらきら' };
const COLOR_LABEL = { blue: 'あお', teal: 'あおみどり', green: 'みどり', orange: 'オレンジ', pink: 'ピンク', purple: 'むらさき', brown: 'ちゃいろ', gray: 'グレー', indigo: 'あい色', sky: 'そら色', yellow: 'きいろ', red: 'あか' };
export async function linksView(_p, view) {
  const d = await api('/links?manage=1');
  view.innerHTML = `<p class="lead-note">${icon('bulb')}よく使う外のページ（勤怠・連絡帳・自治体のページなど）を、ホームとメニューに出せます。見せる園と役割を選べます。登録できるのは https:// から始まる URL だけで、新しいタブで開きます。</p>
    <div class="btn-row" style="margin-bottom:18px"><button class="btn btn-primary btn-lg" id="lk-new">${icon('plus')}リンクを足す</button></div>
    ${d.links.length ? `<div class="lk-list">${d.links.map((l) => `<div class="card lk-card" data-id="${l.id}"><div class="lk-head"><span class="ti" style="background:var(--cr-${esc(l.color)})">${icon(l.icon)}</span><div><b>${esc(l.name)}</b><small class="lk-url">${esc(l.url)}</small><small class="muted">見せる相手：${esc(targetText(l.target, d.nurseries))}</small></div></div>
      <div class="btn-row end"><a class="btn btn-sm" ${linkAttrs(l)}>${icon('external')}開いてみる</a><button class="btn btn-sm" data-act="edit">${icon('edit')}直す</button><button class="btn btn-sm btn-danger" data-act="del">${icon('trash')}消す</button></div></div>`).join('')}</div>` : UI.empty('まだ リンクは ありません', '「リンクを足す」から登録できます。')}`;
  const reload = async () => { await loadPortal(true).catch(() => {}); go('/links', { replace: true, force: true }); };
  const form = (l) => {
    const m = UI.modal(l ? 'リンクを直す' : 'リンクを足す', `<form id="lf">
      <div class="field"><label for="lf-n">名前</label><input class="input" id="lf-n" maxlength="40" required value="${esc(l?.name ?? '')}" autofocus placeholder="例：勤怠システム"></div>
      <div class="field"><label for="lf-u">URL <span class="hint">https:// から始まるもの</span></label><input class="input" id="lf-u" type="url" inputmode="url" maxlength="500" required pattern="https://.+" value="${esc(l?.url ?? '')}" placeholder="https://"></div>
      <div class="lf-two"><div class="field"><label for="lf-i">絵</label><select class="input" id="lf-i">${d.icons.map((k) => `<option value="${k}" ${(l?.icon ?? 'link') === k ? 'selected' : ''}>${ICON_LABEL[k] ?? k}</option>`).join('')}</select></div>
        <div class="field"><label for="lf-c">色</label><select class="input" id="lf-c">${d.colors.map((k) => `<option value="${k}" ${(l?.color ?? 'sky') === k ? 'selected' : ''}>${COLOR_LABEL[k] ?? k}</option>`).join('')}</select></div>
        <div class="field"><label for="lf-s">並び順 <span class="hint">小さい数が先</span></label><input class="input" id="lf-s" type="number" min="0" max="999" value="${l?.sort ?? 0}"></div></div>
      ${targetFields(d.nurseries, l?.target ?? { nurseries: [], roles: [] })}
      <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">${l ? '保存' : '足す'}</button></div></form>`, { sticky: true });
    $('#lf', m.el).onsubmit = (e) => { e.preventDefault(); UI.busy(e.submitter, async () => {
      const body = { name: $('#lf-n', m.el).value, url: $('#lf-u', m.el).value, icon: $('#lf-i', m.el).value, color: $('#lf-c', m.el).value, sort: +$('#lf-s', m.el).value || 0, ...readTarget(m.el) };
      await api(l ? `/links/${l.id}` : '/links', { method: l ? 'PUT' : 'POST', body }); m.close(); UI.toast(l ? '保存しました' : '足しました'); reload();
    }); };
  };
  $('#lk-new').onclick = () => form(null);
  view.onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const l = d.links.find((x) => x.id === b.closest('[data-id]').dataset.id);
    if (b.dataset.act === 'edit') return form(l);
    if (!(await UI.confirm('消しますか？', `「${l.name}」のリンクを消します。`, '消す', true))) return;
    UI.busy(b, async () => { await api(`/links/${l.id}`, { method: 'DELETE' }); UI.toast('消しました'); reload(); });
  };
  return () => { view.onclick = null; };
}

/* ================= 設定の「デザイン」（自分のアカウント／本部は法人の初期設定と、選ばれている数） ================= */
export async function designSettings(box) {
  if (!box) return;
  box.innerHTML = `<div class="card" id="design-card"><h2>${icon('sparkle')}デザイン</h2><p class="small muted" style="margin-top:0">ボタンの場所と はたらきは同じで、見た目だけが かわります。このアカウントだけの設定で、押すと すぐに かわります。</p>
    <div id="dz-mine">${themePicker(S.me.theme || '', true)}</div>
    ${isHq() ? `<h3>法人の初期設定 <span class="hint">ログインの前の画面と、自分で選んでいない人の見た目</span></h3><div id="dz-org">${themePicker(S.org.settings.theme || 'current', false)}</div><div id="dz-stats" class="dz-stats"></div>` : ''}</div>`;
  if (!isHq()) return bindThemePicker($('#dz-mine', box));
  bindThemePicker($('#dz-mine', box), async (t) => { await setMyTheme(t); stats(); });
  const stats = async () => { try { const s = await api('/theme/stats');
    $('#dz-stats', box).innerHTML = `<h3>えらばれている数</h3><div class="table-wrap"><table class="tbl"><tr><th>デザイン</th><th>いま使っているアカウント</th><th>切りかえた回数</th></tr>
      ${THEMES.map((t) => `<tr><td><b>${esc(t.label)}</b>${s.org === t.key ? ' <span class="chip std">初期設定</span>' : ''}</td><td>${s.accounts[t.key] + (s.org === t.key ? s.accounts.default : 0)}${s.org === t.key && s.accounts.default ? `<small class="muted">（うち 初期設定のまま ${s.accounts.default}）</small>` : ''}</td><td>${s.switches[t.key]} 回</td></tr>`).join('')}
      <tr><td>初期設定に戻した</td><td>—</td><td>${s.switches.default} 回</td></tr></table></div>`; } catch { /* 数が出せなくても、切りかえは使える */ } };
  bindThemePicker($('#dz-org', box), async (t) => { await api('/theme/org', { method: 'PUT', body: { theme: t } }); await loadMe(); applyTheme(); $('#dz-mine', box).innerHTML = themePicker(S.me.theme || '', true); stats(); });
  stats();
}
