// AIに相談する：自分の相談の一覧（さがす・消す）と続き、出典つきの答え、写真・ファイルの添付、絵をつくる。権限のある管理者による閲覧（読むだけ）。
import { S, $, $$, esc, api, apiStream, go, can, UI, Shell, fmtWhen, ROLE, icon, mascot, store } from './core.js';
import { startersFor } from './v_home.js';
import { attachVoice } from './voice.js';
import { takeContext, checkBeforeSend, aiNotice, AI_NOTICE } from './ask.js';

const ATTACH_MAX = 10 * 1024 * 1024, ATTACH_PER_MESSAGE = 4;
const ATTACH_ACCEPT = 'image/jpeg,image/png,image/gif,image/webp,.pdf,.xlsx,.docx,.txt,.md,.csv';
const IMAGE_NOTE = 'AI がつくった絵は、思ったとおりにならないことや、実在のものに似てしまうことがあります。おたよりなどに使う前に、中身を確かめてください。実在の人や、キャラクターの絵は たのまないでください。';

/** 答えの文を画面用にする：出典の番号をボタンに、【見出し】を太字に */
function rich(text, citations = []) {
  const has = new Set(citations.map((c) => c.n));
  return esc(text).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/^#{1,4}\s*(.+)$/gm, '<b class="msg-h">$1</b>').replace(/【([^】\n]{1,30})】/g, '<b class="msg-h">【$1】</b>').replace(/\[(\d{1,2})\]/g, (m, n) => (has.has(+n) ? `<button class="cite" data-n="${n}" aria-label="出典 ${n} を見る">${n}</button>` : ''));
}
/** 添付（写真は小さく見せる。文書は名前だけ）。files=false（管理者の閲覧）のときは、名前だけ */
function attachHtml(list, files) {
  if (!list?.length) return '';
  return `<div class="msg-atts">${list.map((a) => (a.kind === 'image' && files
    ? `<img class="msg-img" src="/api/attachments/${esc(a.id)}" alt="添付した写真：${esc(a.name)}" loading="lazy">`
    : files ? `<a class="att-chip" href="/api/attachments/${esc(a.id)}?name=${encodeURIComponent(a.name)}" download>${icon('file')}<span>${esc(a.name)}</span></a>`
      : `<span class="att-chip">${icon(a.kind === 'image' ? 'camera' : 'file')}<span>${esc(a.name)}</span></span>`)).join('')}</div>`;
}
function msgHtml(m, files = true) {
  if (m.role === 'user') return `<div class="msg user">${attachHtml(m.attachments, files)}${esc(m.content)}</div>`;
  const cites = m.citations ?? [];
  const pics = (m.images ?? []).map((g) => (files
    ? `<div class="msg-gen"><img class="msg-img gen" src="/api/images/${esc(g.id)}" alt="AI がつくった絵${m.sample ? '（見本）' : ''}" loading="lazy"><a class="linklike" href="/api/images/${esc(g.id)}" download="e-${esc(g.id)}">${icon('file')}絵を保存する</a><p class="tiny">${esc(IMAGE_NOTE)}</p></div>`
    : `<p class="small muted">（つくった絵が 1 枚あります。絵は、本人の画面でだけ見られます）</p>`)).join('');
  return `<div class="msg assistant" data-id="${esc(m.id ?? '')}">${m.sample ? `<span class="sample-tag">${icon('alert')}見本の返事</span>` : ''}${rich(m.content, cites)}${pics}${cites.length ? `<div class="cites"><span class="cites-h">${icon('book')}読んだ資料</span>${cites.map((c) => `<button class="cite-row" data-n="${c.n}"><span class="cite">${c.n}</span><span><b>${esc(c.title)}</b><small>${esc(c.locator || '')}</small></span></button>`).join('')}</div>` : ''}</div>`;
}
function showCite(c, canOpen = true) {
  UI.modal('読んだ資料', `<p><b>${esc(c.title)}</b><br><span class="muted small">${esc(c.locator || '')}</span></p>
    ${c.quote ? `<blockquote class="quote">${esc(c.quote)}${c.quote.length >= 240 ? '…' : ''}</blockquote>` : ''}
    <p class="tiny">AI は、この${c.quote ? '部分' : '資料'}を読んで答えました。大事なことは、元の資料でも確かめてください。</p>
    <div class="btn-row end">${canOpen ? `<button class="btn" data-close="open">${icon('file')}資料を開く</button>` : ''}<button class="btn btn-primary" data-close>とじる</button></div>`).done.then((v) => { if (v === 'open') go(`/materials/${c.materialId}`); });
}
/** 担当クラスの年齢と人数（登録があれば）。あそびのアイデアは、これに合わせて考える */
const myClassNote = () => { const mine = (S.classes ?? []).filter((c) => c.mine); if (!mine.length) return '';
  return `<br><span class="small muted">${mine.map((c) => `${esc(c.name)}${c.age || c.headcount ? `（${[c.age, c.headcount ? c.headcount + '人' : ''].filter(Boolean).map(esc).join('・')}）` : ''}`).join('、')}の担任として答えます。あそびのアイデアは、年齢と人数に合わせて考えます。</span>`; };
const privacyNote = () => `<p class="consult-note">${icon('shield')}<span>${S.me?.isShared ? 'この相談は、同じアカウントを使う人どうしで見えます。' : 'この相談は、ほかの職員には見えません。'}${S.auditors.length ? `法人が認めた管理者（${esc(S.auditors.join('、'))}）は、必要なときに読むことがあります。` : ''}</span></p>`;
/** AI の様子のひとこと：見本の返事のとき／鍵がまだのとき */
const aiStateNote = () => (S.aiSample ? '<br>（いまは「見本の返事」になります。AI のキーを設定すると、本物の AI が答えます）' : S.aiReal ? '' : '<br>（AI の設定が まだ入っていません。提供元に知らせてください）');

export async function consultListView(_p, view) {
  const sp = new URLSearchParams(location.search); const arch = sp.get('a') === '1'; const q = (sp.get('q') ?? '').trim();
  const d = await api(q ? `/conversations?q=${encodeURIComponent(q)}` : `/conversations${arch ? '?archived=1' : ''}`);
  const item = (c) => `<button class="item" data-id="${c.id}"><span class="ti" style="background:var(--cr-indigo)">${icon('chat')}</span><span class="body"><span class="t">${esc(c.title || '（相談）')}</span><span class="m">${esc(fmtWhen(c.updated_at))}${q && c.archived ? '・しまった相談' : ''}</span></span>${icon('next')}</button>`;
  view.innerHTML = `<button class="btn btn-primary btn-lg btn-block" id="new">${icon('plus')}あたらしく相談する</button>${privacyNote()}
    <form id="sf" class="consult-search" role="search"><input class="input" id="sq" type="search" maxlength="80" placeholder="これまでの相談をさがす（題名・中身）" aria-label="これまでの相談をさがす" value="${esc(q)}"><button class="btn">${icon('search')}さがす</button></form>
    <section class="section"><h3 class="section-title">${icon('history')}${q ? `「${esc(q)}」が入っている相談` : arch ? 'しまった相談' : 'これまでの相談'}</h3>
    ${d.conversations.length ? `<div class="list">${d.conversations.map(item).join('')}</div>` : UI.empty(q ? '見つかりませんでした' : arch ? 'しまった相談は ありません' : 'まだ相談は ありません', q ? 'ことばを変えて、もう一度さがしてください。' : arch ? '' : '上のボタンから、なんでも聞いてみてください。')}
    <p class="entry-foot">${q ? `<button class="linklike" id="clear">さがすのを やめる</button>` : `<button class="linklike" id="arch">${arch ? 'これまでの相談にもどる' : 'しまった相談を見る'}</button>`}</p></section>`;
  $('#new').onclick = () => go('/consult/new');
  $('#sf').onsubmit = (e) => { e.preventDefault(); const v = $('#sq').value.trim(); go(v ? `/consult?q=${encodeURIComponent(v)}` : '/consult', { replace: !!q }); };
  $('#arch')?.addEventListener('click', () => go(arch ? '/consult' : '/consult?a=1'));
  $('#clear')?.addEventListener('click', () => go('/consult', { replace: true }));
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
  // ほかの画面から「この画面について AI に相談」で来たとき：まだ何も送っていない相談にだけ、その文脈を付ける
  let ctx = d.messages.length ? null : takeContext();
  const ctxTitle = d.context?.title || ctx?.title || '';
  let pending = [];     // これから送る添付（もう保存先に置いてある）
  Shell.title(d.conversation.title || 'AIに相談');
  view.innerHTML = `${privacyNote()}
    ${ctxTitle ? `<p class="consult-ctx">${icon('link')}<span>「<b>${esc(ctxTitle)}</b>」の画面について相談しています。</span></p>` : ''}
    <div class="chat" id="chat">${d.messages.map((m) => msgHtml(m)).join('')}</div>
    <div id="starters" class="starters" ${d.messages.length ? 'hidden' : ''}><div class="consult-hello">${mascot('moko', 'wave')}<p><b>モコです。なんでも聞いてね。</b><br><span class="small muted">園の資料に書いてあることは、資料を読んで答えます。${aiStateNote()}</span>${myClassNote()}</p></div>
      ${ctxTitle ? '' : startersFor().map((s) => `<button class="starter" data-q="${esc(s)}">${icon('bulb')}<span>${esc(s)}</span></button>`).join('')}</div>
    <div class="chat-tools"><button class="linklike" id="rename">${icon('edit')}名前を変える</button><button class="linklike" id="stash">${icon('archive')}${d.conversation.archived ? '一覧にもどす' : 'しまう'}</button><button class="linklike" id="del">${icon('trash')}消す</button></div>
    ${S.aiPremium ? `<div class="seg" id="model-pick" role="group" aria-label="AI のモデル" style="margin:0 0 8px"><button type="button" data-m="standard">標準</button><button type="button" data-m="premium">高性能</button><span class="hint" style="align-self:center">むずかしい相談は「高性能」で</span></div>` : ''}
    <p class="ai-note">${icon('alert')}<span>${esc(AI_NOTICE)}</span></p>
    <form class="composer" id="composer">
      ${can('attach') || can('image') ? `<div class="composer-top">${can('attach') ? `<button type="button" class="pill-btn" id="attach">${icon('camera')}写真・ファイル</button>` : ''}${can('image') ? `<button type="button" class="pill-btn" id="draw">${icon('sparkle')}絵をつくる</button>` : ''}<span class="att-list" id="att-list"></span></div>` : ''}
      <button type="button" class="btn btn-icon" id="mic" aria-label="声で入力" hidden>${icon('mic')}</button><textarea class="input" id="q" rows="1" placeholder="相談したいことを書く" aria-label="相談したいこと"></textarea><button class="btn btn-primary btn-icon" id="send" aria-label="送る">${icon('send')}</button>
      <input type="file" id="file" accept="${ATTACH_ACCEPT}" multiple hidden>
    </form>`;
  const chat = $('#chat'), q = $('#q');
  const scroll = () => window.scrollTo({ top: document.body.scrollHeight });
  const grow = () => { q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 180) + 'px'; };
  q.addEventListener('input', grow);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(min-width:720px)').matches) { e.preventDefault(); $('#composer').requestSubmit(); } });
  attachVoice($('#mic'), q, grow);

  // 上位モデルを使える人だけ「標準／高性能」を選べる（サーバーでも確かめている）。選んだものは この端末でおぼえる
  let model = S.aiPremium && store.get('hoiku_model') === 'premium' ? 'premium' : 'standard';
  const paintModel = () => $$('#model-pick button', view).forEach((b) => { b.classList.toggle('on', b.dataset.m === model); b.setAttribute('aria-pressed', String(b.dataset.m === model)); });
  $$('#model-pick button', view).forEach((b) => { b.onclick = () => { model = b.dataset.m; store.set('hoiku_model', model); paintModel(); }; }); paintModel();

  /* ---------- 添付（写真・PDF・Excel・Word・テキスト。1 つ 10MB まで） ---------- */
  const paintAtts = () => { const el = $('#att-list'); if (!el) return;
    el.innerHTML = pending.map((a, i) => `<span class="att-chip ${a.loading ? 'loading' : ''}">${icon(a.kind === 'image' ? 'camera' : 'file')}<span>${esc(a.name)}</span>${a.loading ? '<span class="tiny">よみこみ中…</span>' : `<button type="button" class="att-x" data-i="${i}" aria-label="${esc(a.name)} を取りやめる">${icon('x')}</button>`}</span>`).join(''); };
  $('#attach')?.addEventListener('click', async () => { if (await aiNotice()) $('#file').click(); });
  $('#file').onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) {
      if (pending.length >= ATTACH_PER_MESSAGE) { UI.toast(`添付は、1 回に ${ATTACH_PER_MESSAGE} つまでです。`, true); break; }
      if (f.size > ATTACH_MAX) { UI.toast(`「${f.name}」は大きすぎます（1 つ 10MB まで）。`, true); continue; }
      const slot = { name: f.name, kind: f.type.startsWith('image/') ? 'image' : 'file', loading: true }; pending.push(slot); paintAtts();
      try { const form = new FormData(); form.append('file', f); const r = await api('/attachments', { form }); Object.assign(slot, r.attachment, { loading: false }); }
      catch (er) { pending = pending.filter((x) => x !== slot); UI.error(er); }
      paintAtts();
    }
  };
  $('#att-list')?.addEventListener('click', (e) => { const b = e.target.closest('.att-x'); if (!b) return; const [a] = pending.splice(+b.dataset.i, 1); paintAtts(); if (a?.id) api(`/attachments/${a.id}`, { method: 'DELETE' }).catch(() => {}); });

  async function send(text) {
    const atts = pending.filter((a) => !a.loading && a.id);
    if (busy || (!text.trim() && !atts.length)) return false;
    if (pending.some((a) => a.loading)) { UI.toast('添付を よみこんでいます。少し待ってください。'); return false; }
    if (!(await aiNotice())) return false;                 // はじめてのときの注意（AI の提供元に送られること・免責）
    if (!(await checkBeforeSend(text))) return false;      // 個人の情報の組み合わせがあれば たずねる（送るのは止めない）
    busy = true; $('#send').disabled = true; $('#starters').hidden = true; pending = []; paintAtts();
    chat.insertAdjacentHTML('beforeend', msgHtml({ role: 'user', content: text, attachments: atts }) + `<div class="msg assistant live"><span class="status"><span class="typing"><span></span><span></span><span></span></span> <span id="st">モコが読んでいます…</span></span><span class="live-text"></span></div>`);
    const live = chat.lastElementChild, out = $('.live-text', live); let acc = ''; scroll();
    try {
      await apiStream(`/conversations/${id}/messages`, { text, model, attachments: atts.map((a) => ({ id: a.id, name: a.name })), ...(ctx ? { context: ctx } : {}) }, (ev, data) => {
        if (ev === 'status') { const st = $('#st', live); if (st) st.textContent = data.text; }
        else if (ev === 'delta') { $('.status', live)?.remove(); acc += data.text; out.textContent = acc; scroll(); }
        else if (ev === 'done') { keep(data.message); live.outerHTML = msgHtml(data.message); scroll(); }
        else if (ev === 'error') { live.outerHTML = `<div class="msg assistant err">${esc(data.message)}</div>`; }
      });
      if (!d.messages.length && !d.conversation.title) Shell.title((text || '添付').replace(/\s+/g, ' ').slice(0, 28));
      d.messages.push({}); ctx = null;
    } catch (e) { live.outerHTML = `<div class="msg assistant err">${esc(e.message)}</div>`; }
    busy = false; $('#send').disabled = false; return true;
  }
  $('#composer').onsubmit = async (e) => { e.preventDefault(); const t = q.value; q.value = ''; grow(); if (!(await send(t)) && !q.value) { q.value = t; grow(); q.focus(); } };
  $('#starters').onclick = (e) => { const s = e.target.closest('[data-q]'); if (s) send(s.dataset.q); };
  chat.onclick = (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    const c = cites.get(`${b.closest('.msg').dataset.id}:${b.dataset.n}`); if (c) showCite(c);
  };

  /* ---------- 絵をつくる（月の上限つき） ---------- */
  $('#draw')?.addEventListener('click', async () => {
    if (busy || !(await aiNotice())) return;
    let quota; try { quota = await api('/images/quota'); } catch (er) { UI.error(er); return; }
    const left = Math.min(quota.user.left, quota.org.left);
    const m = UI.modal('絵をつくる', `<form id="gf"><div class="field"><label for="gp">どんな絵にしますか</label><textarea class="input" id="gp" rows="3" maxlength="1000" placeholder="例：クリスマス会のおたよりに使う、サンタとトナカイの やさしい絵" autofocus></textarea></div>
      <p class="small ${left ? 'muted' : ''}" id="gq">${left ? `今月は、あと <b>${left}</b> 枚 つくれます（このアカウントは月 ${quota.user.limit} 枚まで）。` : quota.user.left ? '法人で 今月 つくれる絵の数に なりました。来月 また つくれます。' : `今月 つくれる絵の数（${quota.user.limit} 枚）に なりました。来月 また つくれます。`}</p>
      ${quota.sample ? `<p class="small"><span class="sample-tag">${icon('alert')}見本</span> いまは、決まった「見本の絵」が出ます。</p>` : ''}
      <p class="tiny">${esc(IMAGE_NOTE)} 入れたことばは、AI の提供元に送られます。</p>
      <div class="btn-row end" style="margin-top:12px"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary" ${left ? '' : 'disabled'}>${icon('sparkle')}つくる</button></div></form>`);
    $('#gf', m.el).onsubmit = async (e) => {
      e.preventDefault(); const prompt = $('#gp', m.el).value.trim(); if (!prompt || busy) return;
      if (!(await checkBeforeSend(prompt))) return;
      m.close(); busy = true; $('#send').disabled = true; $('#starters').hidden = true;
      chat.insertAdjacentHTML('beforeend', msgHtml({ role: 'user', content: `絵をつくる：${prompt}` }) + `<div class="msg assistant live"><span class="status"><span class="typing"><span></span><span></span><span></span></span> モコが絵を かいています…（1 分くらい かかることがあります）</span></div>`);
      const live = chat.lastElementChild; scroll();
      try {
        const r = await api(`/conversations/${id}/images`, { body: { prompt } });
        live.outerHTML = msgHtml(r.messages[1]); scroll();
        if (!d.messages.length && !d.conversation.title) Shell.title(`絵：${prompt}`.replace(/\s+/g, ' ').slice(0, 28));
        d.messages.push({}, {});
      } catch (er) { live.outerHTML = `<div class="msg assistant err">${esc(er.message)}</div>`; }
      busy = false; $('#send').disabled = false;
    };
  });

  $('#rename').onclick = async () => {
    const m = UI.modal('相談の名前', `<form id="rf"><input class="input" id="rt" maxlength="60" value="${esc($('#page-title').textContent)}" autofocus><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary">決める</button></div></form>`);
    $('#rf', m.el).onsubmit = async (e) => { e.preventDefault(); const t = $('#rt', m.el).value.trim(); if (!t) return; try { await api(`/conversations/${id}`, { method: 'PATCH', body: { title: t } }); Shell.title(t); m.close(); } catch (er) { UI.error(er); } };
  };
  $('#stash').onclick = async () => { try { await api(`/conversations/${id}`, { method: 'PATCH', body: { archived: !d.conversation.archived } }); UI.toast(d.conversation.archived ? '一覧にもどしました' : 'しまいました'); go('/consult'); } catch (e) { UI.error(e); } };
  $('#del').onclick = async () => {
    if (!(await UI.confirm('この相談を消しますか', '相談の文と、添付した写真・ファイル、つくった絵が、保存先からも消えます。元には もどせません。', '消す', true))) return;
    try { await api(`/conversations/${id}`, { method: 'DELETE' }); UI.toast('相談を消しました'); go('/consult', { replace: true }); } catch (e) { UI.error(e); }
  };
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
    <div class="chat">${d.messages.map((m) => msgHtml(m, false)).join('')}</div>`;
  $('.chat', view).onclick = (e) => { const b = e.target.closest('[data-n]'); if (!b) return; const x = cites.get(`${b.closest('.msg').dataset.id}:${b.dataset.n}`); if (x) showCite(x); };
}
