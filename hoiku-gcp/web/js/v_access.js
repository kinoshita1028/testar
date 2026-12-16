// 機能と権限（本部だけ）：役割ごとに使える機能を入・切し、アカウントごとに増やす・減らす。
// ここで切った機能は、メニューとホームから消え、サーバーでも使えなくなる。本部の人は、いつも全部使える。
import { $, $$, esc, api, UI, addEntry, ROLE, icon } from './core.js';

addEntry({ key: 'access', feature: 'features', roles: ['hq'], title: '機能と権限', sub: '役割ごと・アカウントごとに、使える機能を決めます', icon: 'shield', color: 'indigo', path: '/access' });

const ROLES = [['staff', '職員'], ['chief', '主任'], ['director', '園長']];
/** 登録の操作が「園長・主任から」に決まっている機能（職員に足しても、登録はできない） */
const LEADER_ONLY = ['materials', 'templates', 'people', 'connect'];
const roleLabel = (u) => (u.isShared ? '共有' : ROLE[u.role]);

export async function accessView(_p, view) {
  let d = await api('/features'); let role = 'staff';
  const feats = () => d.features.filter((f) => !f.fixed);
  const groups = () => [...new Set(feats().map((f) => f.group))];
  /** いまの入・切と、もとの決まり（base）から、「足す・外す」を作る */
  const diff = (base, on) => ({ add: on.filter((k) => !base.includes(k)), remove: base.filter((k) => !on.includes(k)) });
  const boxes = (on, base, staffLike, who = role) => groups().map((g) => `<h4 class="acc-group">${esc(g)}から使える機能</h4><div class="acc-list">${feats().filter((f) => f.group === g && (who === 'director' || !['inspection', 'allowance'].includes(f.key))).map((f) => {
    const lock = staffLike && LEADER_ONLY.includes(f.key); const changed = on.includes(f.key) !== base.includes(f.key);
    return `<label class="check acc-item ${lock ? 'locked' : ''}"><input type="checkbox" value="${f.key}" ${on.includes(f.key) ? 'checked' : ''} ${lock ? 'disabled' : ''}><span>${esc(f.label)}${changed ? '<span class="chip std">変えています</span>' : ''}${lock ? '<br><span class="hint">登録は、園長・主任から</span>' : ''}</span></label>`;
  }).join('')}</div>`).join('');

  const draw = () => {
    const changedUsers = d.users.filter((u) => u.override.add.length || u.override.remove.length).length;
    view.innerHTML = `<p class="lead-note">${icon('bulb')}使える機能を、役割ごとに決められます。切った機能は、その人のメニューとホームから消えます。本部の人は、いつも全部使えます。</p>
      <section class="card"><h2>${icon('users')}役割ごと</h2>
        <div class="seg acc-roles" role="tablist">${ROLES.map(([k, l]) => `<button class="${k === role ? 'on' : ''}" data-role="${k}">${l}</button>`).join('')}</div>
        <p class="small muted">${role === 'staff' ? '職員に入れた機能は、主任・園長にも入ります（上の役割は、下の役割の機能を使えます）。' : '主任・園長は、職員の機能に加えて、下の機能を使えます。'}</p>
        <div id="acc-role">${boxes(d.roles[role], d.defaults[role], role === 'staff')}</div>
        <div class="btn-row end"><button class="linklike" id="acc-reset">${icon('undo')}${ROLES.find(([k]) => k === role)[1]}を、はじめの決まりに戻す</button></div></section>
      <section class="section"><h3 class="section-title">${icon('user')}アカウントごと（${changedUsers ? `${changedUsers} 件 変えています` : '変えているものは ありません'}）</h3>
        <p class="small muted">1 つのアカウントだけ、機能を足したり外したりできます（例：ある園の主任にだけ「各園の状況」を見せる）。</p>
        ${d.users.length ? `<div class="list">${d.users.map((u, i) => `<button class="item" data-i="${i}"><span class="ti" style="background:var(--cr-${{ director: 'red', chief: 'orange', staff: 'sky' }[u.role]})">${icon('user')}</span><span class="body"><span class="t">${esc(u.name)}<span class="chip ${u.isShared ? 'fav' : 'std'}">${roleLabel(u)}</span>${u.override.add.length || u.override.remove.length ? '<span class="chip ok">変えています</span>' : ''}</span><span class="m">${esc(u.nursery)}${u.override.add.length ? `・足した ${u.override.add.length}` : ''}${u.override.remove.length ? `・外した ${u.override.remove.length}` : ''}</span></span>${icon('edit')}</button>`).join('')}</div>` : UI.empty('まだアカウントが ありません', '「園・クラス・職員」から登録してください。')}</section>`;
    $$('[data-role]', view).forEach((b) => { b.onclick = () => { role = b.dataset.role; draw(); }; });
    $('#acc-role').addEventListener('change', (e) => { if (e.target.matches('input[type=checkbox]')) saveRole(e.target); });
    $('#acc-reset').onclick = async () => { if (await UI.confirm('はじめの決まりに戻しますか？', `${ROLES.find(([k]) => k === role)[1]}の機能を、はじめの決まりに戻します。`, '戻す')) put({ roles: { [role]: { add: [], remove: [] } } }, '戻しました'); };
    $$('.list .item', view).forEach((b) => { b.onclick = () => editUser(d.users[+b.dataset.i]); });
  };
  const put = async (body, msg) => {
    try { d = await api('/features', { method: 'PUT', body }); UI.toast(msg); }
    catch (e) { UI.error(e); }
    draw();
  };
  const saveRole = (cb) => {
    const key = cb.value; const roles = {};
    const set = (r, on) => { const cur = d.roles[r].filter((k) => k !== key); if (on) cur.push(key); roles[r] = diff(d.defaults[r], cur); };
    set(role, cb.checked);
    // 上の役割は、下の役割の機能を使える：職員に入れたら、主任・園長にも入れる
    if (role === 'staff' && cb.checked) for (const r of ['chief', 'director']) if (!d.roles[r].includes(key)) set(r, true);
    put({ roles }, cb.checked ? '使えるようにしました' : '使えないようにしました');
  };
  const editUser = (u) => {
    const base = d.roles[u.role];
    const m = UI.modal(`${u.name} の機能`, `<p class="small muted">${esc(u.nursery)}・${roleLabel(u)}。チェックを入れた機能を使えます。「${ROLES.find(([k]) => k === u.role)?.[1] ?? ''}」の決まりとちがう所だけが、このアカウントの増減として残ります。</p>
      <form id="af">${boxes(u.features, base, u.role === 'staff', u.role)}
      <div class="btn-row end" style="margin-top:14px"><button type="button" class="btn" id="a-reset">${icon('undo')}役割の決まりに戻す</button><button class="btn btn-primary">決める</button></div></form>`, { wide: true, sticky: true });
    $('#a-reset', m.el).onclick = () => { m.close(); put({ user: { id: u.id, add: [], remove: [] } }, '役割の決まりに戻しました'); };
    $('#af', m.el).onsubmit = (e) => { e.preventDefault(); const on = $$('input[type=checkbox]', m.el).filter((x) => x.checked).map((x) => x.value); m.close(); put({ user: { id: u.id, ...diff(base, on) } }, '決めました'); };
  };
  draw();
}
