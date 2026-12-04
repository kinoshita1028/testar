// AIに相談する：自分の相談の一覧と続き、出典つきの答え。権限のある管理者による閲覧（読むだけ）。
import { S, $, $$, esc, api, apiStream, go, UI, Shell, fmtWhen, ROLE, icon, mascot } from './core.js';
import { startersFor } from './v_home.js';
import { attachVoice } from './voice.js';

/** 答えの文を画面用にする：出典の番号をボタンに、【見出し】を太字に */
function rich(text, citations = []) {
  const has = new Set(citations.map((c) => c.n));
  return esc(text).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/^#{1,4}\s*(.+)$/gm, '<b class="msg-h">$1</b>').replace(/【([^】\n]{1,30})】/g, '<b class="msg-h">【$1】</b>').replace(/\[(\d{1,2})\]/g, (m, n) => (has.has(+n) ? `<button class="cite" data-n="${n}" aria-label="出典 ${n} を見る">${n}</button>` : ''));
}
function msgHtml(m) {
  if (m.role === 'user') return `<div class="msg user">${esc(m.content)}</div>`;
  const cites = m.citations ?? [];
  return `<div class="msg assistant" data-id="${esc(m.id ?? '')}">${rich(m.content, cites)}${cites.length ? `<div class="cites"><span class="cites-h">${icon('book')}読んだ資料</span>${cites.map((c) => `<button class="cite-row" data-n="${c.n}"><span class="cite">${c.n}</span><span><b>${esc(c.title)}</b><small>${esc(c.locator || '')}</small></span></button>`).join('')}</div>` : ''}</div>`;
}
function showCite(c, canOpen = true) {
  UI.modal('読んだ資料', `<p><b>${esc(c.title)}</b><br><span class="muted small">${esc(c.locator || '')}</span></p>
    <blockquote class="quote">${esc(c.quote)}${c.quote.length >= 240 ? '…' : ''}</blockquote>
    <p class="tiny">AI は、この部分を読んで答えました。大事なことは、元の資料でも確かめてください。</p>
    <div class="btn-row end">${canOpen ? `<button class="btn" data-close="open">${icon('file')}資料を開く</button>` : ''}<button class="btn btn-primary" data-close>とじる</button></div>`).done.then((v) => { if (v === 'open') go(`/materials/${c.materialId}`); });
}
/** 担当クラスの年齢と人数（登録があれば）。あそびのアイデアは、これに合わせて考える */
const myClassNote = () => { const mine = (S.classes ?? []).filter((c) => c.mine); if (!mine.length) return '';
  return `<br><span class="small muted">${mine.map((c) => `${esc(c.name)}${c.age || c.headcount ? `（${[c.age, c.headcount ? c.headcount + '人' : ''].filter(Boolean).map(esc).join('・')}）` : ''}`).join('、')}の担任として答えます。あそびのアイデアは、年齢と人数に合わせて考えます。</span>`; };
const privacyNote = () => `<p class="consult-note">${icon('shield')}<span>この相談は、ほかの職員には見えません。${S.auditors.length ? `法人が認めた管理者（${esc(S.auditors.join('、'))}）は、必要なときに読むことがあります。` : ''}</span></p>`;

export async function consultListView(_p, view) {
  const arch = new URLSearchParams(location.search).get('a') === '1';
  const d = await api(`/conversations${arch ? '?archived=1' : ''}`);
  view.innerHTML = `<button class="btn btn-primary btn-lg btn-block" id="new">${icon('plus')}あたらしく相談する</button>${privacyNote()}
    <section class="section"><h3 class="section-title">${icon('history')}${arch ? 'しまった相談' : 'これまでの相談'}</h3>
    ${d.conversations.length ? `<div class="list">${d.conversations.map((c) => `<button class="item" data-id="${c.id}"><span class="ti" style="background:var(--cr-indigo)">${icon('chat')}</span><span class="body"><span class="t">${esc(c.title || '（相談）')}</span><span class="m">${esc(fmtWhen(c.updated_at))}</span></span>${icon('next')}</button>`).join('')}</div>` : UI.empty(arch ? 'しまった相談は ありません' : 'まだ相談は ありません', arch ? '' : '上のボタンから、なんでも聞いてみてください。')}
    <p class="entry-foot"><button class="linklike" id="arch">${arch ? 'これまでの相談にもどる' : 'しまった相談を見る'}</button></p></section>`;
  $('#new').onclick = () => go('/consult/new');
  $('#arch').onclick = () => go(arch ? '/consult' : '/consult?a=1');
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/consult/${b.dataset.id}`); });
}

export async function consultNewView() {
  const d = await api('/conversations', { method: 'POST' });
  await go(`/consult/${d.conversation.id}`, { replace: true });
}

export async function consultChatView({ id }, view) {
  const d = await api(`/conversations/${id}`);
  let busy = false; const cites = new Map();
  const keep = (m) => { for (const c of m.citations ?? []) cites.set(`${m.id}:${c.n}`, c); };
  d.messages.forEach(keep);
  Shell.title(d.conversation.title || 'AIに相談');
  view.innerHTML = `${privacyNote()}
    <div class="chat" id="chat">${d.messages.map(msgHtml).join('')}</div>
    <div id="starters" class="starters" ${d.messages.length ? 'hidden' : ''}><div class="consult-hello">${mascot('moko', 'wave')}<p><b>モコです。なんでも聞いてね。</b><br><span class="small muted">園の資料に書いてあることは、資料を読んで答えます。${S.aiReal ? '' : '<br>（いまは AI のキーが未設定のため、見本の返事になります）'}</span>${myClassNote()}</p></div>
      ${startersFor().map((s) => `<button class="starter" data-q="${esc(s)}">${icon('bulb')}<span>${esc(s)}</span></button>`).join('')}</div>
    <div class="chat-tools"><button class="linklike" id="rename">${icon('edit')}名前を変える</button><button class="linklike" id="stash">${icon('archive')}${d.conversation.archived ? '一覧にもどす' : 'しまう'}</button></div>
    <form class="composer" id="composer"><button type="button" class="btn btn-icon" id="mic" aria-label="声で入力" hidden>${icon('mic')}</button><textarea class="input" id="q" rows="1" placeholder="相談したいことを書く" aria-label="相談したいこと"></textarea><button class="btn btn-primary btn-icon" id="send" aria-label="送る">${icon('send')}</button></form>`;
  const chat = $('#chat'), q = $('#q');
  const scroll = () => window.scrollTo({ top: document.body.scrollHeight });
  const grow = () => { q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 180) + 'px'; };
  q.addEventListener('input', grow);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(min-width:720px)').matches) { e.preventDefault(); $('#composer').requestSubmit(); } });
  attachVoice($('#mic'), q, grow);

  async function send(text) {
    if (busy || !text.trim()) return; busy = true; $('#send').disabled = true; $('#starters').hidden = true;
    chat.insertAdjacentHTML('beforeend', msgHtml({ role: 'user', content: text }) + `<div class="msg assistant live"><span class="status"><span class="typing"><span></span><span></span><span></span></span> <span id="st">モコが読んでいます…</span></span><span class="live-text"></span></div>`);
    const live = chat.lastElementChild, out = $('.live-text', live); let acc = ''; scroll();
    try {
      await apiStream(`/conversations/${id}/messages`, { text }, (ev, data) => {
        if (ev === 'status') { const st = $('#st', live); if (st) st.textContent = data.text; }
        else if (ev === 'delta') { $('.status', live)?.remove(); acc += data.text; out.textContent = acc; scroll(); }
        else if (ev === 'done') { keep(data.message); live.outerHTML = msgHtml(data.message); scroll(); }
        else if (ev === 'error') { live.outerHTML = `<div class="msg assistant err">${esc(data.message)}</div>`; }
      });
      if (!d.messages.length && !d.conversation.title) Shell.title(text.replace(/\s+/g, ' ').slice(0, 28));
      d.messages.push({});
    } catch (e) { live.outerHTML = `<div class="msg assistant err">${esc(e.message)}</div>`; }
    busy = false; $('#send').disabled = false;
  }
  $('#composer').onsubmit = (e) => { e.preventDefault(); const t = q.value; q.value = ''; grow(); send(t); };
  $('#starters').onclick = (e) => { const s = e.target.closest('[data-q]'); if (s) send(s.dataset.q); };
  chat.onclick = (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    const c = cites.get(`${b.closest('.msg').dataset.id}:${b.dataset.n}`); if (c) showCite(c);
  };
  $('#rename').onclick = async () => {
    const m = UI.modal('相談の名前', `<form id="rf"><input class="input" id="rt" maxlength="60" value="${esc($('#page-title').textContent)}" autofocus><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary">決める</button></div></form>`);
    $('#rf', m.el).onsubmit = async (e) => { e.preventDefault(); const t = $('#rt', m.el).value.trim(); if (!t) return; try { await api(`/conversations/${id}`, { method: 'PATCH', body: { title: t } }); Shell.title(t); m.close(); } catch (er) { UI.error(er); } };
  };
  $('#stash').onclick = async () => { try { await api(`/conversations/${id}`, { method: 'PATCH', body: { archived: !d.conversation.archived } }); UI.toast(d.conversation.archived ? '一覧にもどしました' : 'しまいました'); go('/consult'); } catch (e) { UI.error(e); } };
  const first = sessionStorage.getItem('hoiku_q'); sessionStorage.removeItem('hoiku_q');
  if (first && !d.messages.length) send(first); else if (d.messages.length) scroll(); else if (matchMedia('(min-width:720px)').matches) q.focus();
}

/* ---------- 相談履歴（権限を付与された管理者だけ） ---------- */
export async function auditListView(_p, view) {
  const sp = new URLSearchParams(location.search); const f = { q: sp.get('q') ?? '', n: sp.get('n') ?? '', u: sp.get('u') ?? '', from: sp.get('from') ?? '', to: sp.get('to') ?? '' };
  const PAGE = 50;
  const query = (offset) => `/audit/conversations?q=${encodeURIComponent(f.q)}&nurseryId=${encodeURIComponent(f.n)}&userId=${encodeURIComponent(f.u)}&from=${encodeURIComponent(f.from)}&to=${encodeURIComponent(f.to)}&limit=${PAGE}&offset=${offset}`;
  const [d, ns, us] = await Promise.all([api(query(0)), api('/nurseries'), api('/users').catch(() => ({ users: [] }))]);
  const people = us.users.filter((u) => !f.n || u.nursery_id === f.n);
  const row = (c) => `<button class="item" data-id="${c.id}"><span class="ti" style="background:var(--cr-gray)">${icon('chat')}</span><span class="body"><span class="t">${esc(c.title || '（相談）')}</span><span class="m">${esc(c.user_name)}（${esc(ROLE[c.role])}・${esc(c.nursery)}）・${esc(fmtWhen(c.updated_at))}・${c.messages} 通</span></span>${icon('next')}</button>`;
  const total = d.total ?? d.conversations.length; let shown = d.conversations.length;
  const any = f.q || f.n || f.u || f.from || f.to;
  view.innerHTML = `<div class="notice warn small">${icon('shield')}<div><b>法人から権限を付与された人だけが見られる画面です。</b><br>一覧を見たこと・相談を開いたことは、だれが・いつ したかが記録されます。職員の指導や安全のために必要なときだけ使ってください。</div></div>
    <form id="f" class="audit-filter">
      <div class="field af-q"><label for="q">ことば</label><input class="input" id="q" placeholder="例：けが、保護者" value="${esc(f.q)}"></div>
      <div class="field"><label for="n">園</label><select class="input" id="n"><option value="">すべての園</option>${ns.nurseries.map((n) => `<option value="${n.id}" ${n.id === f.n ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="u">人</label><select class="input" id="u"><option value="">すべての人</option>${people.map((u) => `<option value="${u.id}" ${u.id === f.u ? 'selected' : ''}>${esc(u.name)}（${esc(u.nursery || '本部')}・${esc(u.login_id)}）</option>`).join('')}</select></div>
      <div class="field"><label for="from">いつから</label><input class="input" type="date" id="from" value="${esc(f.from)}" max="${esc(S.today)}"></div>
      <div class="field"><label for="to">いつまで</label><input class="input" type="date" id="to" value="${esc(f.to)}" max="${esc(S.today)}"></div>
      <div class="af-go"><button class="btn btn-primary">${icon('search')}さがす</button>${any ? `<button type="button" class="linklike" id="clear">条件を消す</button>` : ''}</div>
    </form>
    <p class="muted small" id="count">${total} 件${total > shown ? `（新しい順に ${shown} 件を表示）` : ''}</p>
    ${d.conversations.length ? `<div class="list" id="alist">${d.conversations.map(row).join('')}</div>` : UI.empty('相談は 見つかりませんでした', any ? '条件を変えて、もう一度さがしてください。' : '')}
    <div class="section" id="more-wrap" ${total > shown ? '' : 'hidden'}><button class="btn btn-block" id="more">${icon('down')}つづきを見る</button></div>`;
  const apply = (over = {}) => { const v = { q: $('#q').value.trim(), n: $('#n').value, u: $('#u').value, from: $('#from').value, to: $('#to').value, ...over }; go('/audit?' + new URLSearchParams(Object.entries(v).filter(([, x]) => x)).toString(), { replace: true }); };
  $('#f').onsubmit = (e) => { e.preventDefault(); apply(); };
  $('#n').onchange = () => apply({ u: '' });       // 園を変えたら、人の一覧もその園の人だけにする
  $('#clear')?.addEventListener('click', () => go('/audit', { replace: true }));
  const ac = new AbortController();     // view は使い回すので、画面を出るときに外す
  view.addEventListener('click', (e) => { const b = e.target.closest('#alist .item'); if (b) go(`/audit/${b.dataset.id}`); }, { signal: ac.signal });
  $('#more').onclick = (e) => UI.busy(e.currentTarget, async () => {
    const r = await api(query(shown)); $('#alist').insertAdjacentHTML('beforeend', r.conversations.map(row).join('')); shown += r.conversations.length;
    $('#count').textContent = `${r.total} 件${r.total > shown ? `（新しい順に ${shown} 件を表示）` : ''}`; $('#more-wrap').hidden = !(r.total > shown) || !r.conversations.length;
  });
  return () => ac.abort();
}
export async function auditOpenView({ id }, view) {
  const d = await api(`/audit/conversations/${id}`); const c = d.conversation; const cites = new Map();
  d.messages.forEach((m) => (m.citations ?? []).forEach((x) => cites.set(`${m.id}:${x.n}`, x)));
  view.innerHTML = `<div class="notice warn small">${icon('shield')}<div><b>${esc(c.user_name)}</b> さん（${esc(ROLE[c.role])}・${esc(c.nursery)}）の相談です。読むだけで、書きかえはできません。開いたことは記録されました。</div></div>
    <div class="chat">${d.messages.map(msgHtml).join('')}</div>`;
  $('.chat', view).onclick = (e) => { const b = e.target.closest('[data-n]'); if (!b) return; const x = cites.get(`${b.closest('.msg').dataset.id}:${b.dataset.n}`); if (x) showCite(x); };
}
