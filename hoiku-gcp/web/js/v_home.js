// 役割と個人設定から入口を選ぶ。必須の連絡は、並べ替え・非表示の対象外。
import { taskIcon } from './portal-art.js';
import { S, $, $$, esc, api, go, store, UI, Shell, navItems, isLeader, isHq, unlocked, fmtDate, fmtWhen, statusChip, ROLE, icon, mascot, burst, reduceMotion, can, homeEntries, loadPortal, linkAttrs } from './core.js';
import { noticeBoard, bindNoticeBoard, linksSection, calendarSection, mountCalendar, customizeHome } from './v_portal.js';
import { confetti } from './icons.js';

const SAY = ['きょうも いっしょに がんばろ〜！', 'こまったら きいてね', 'おちゃ のんだ？', 'いいこと あるよ', 'えへへ、くすぐったい'];
const STARTERS = {
  staff: ['あしたは雨。室内でできる あそびを教えて', '今年度の避難訓練はいつ？担当は？', 'かみつきがあったとき、保護者にどう伝える？'],
  leader: ['今年度の避難訓練はいつ？担当は？', '保護者から苦情があったときの、はじめの対応は？', '地震のとき、園児をどこへ避難させる？'],
  hq: ['法人の保育方針で、大切にしていることは？', '災害時の、本部への連絡の手順は？'],
};
export const startersFor = () => { const q = S.me.prefs?.quickQuestions; return (unlocked('quick_questions') && q?.length ? q : STARTERS[isHq() ? 'hq' : isLeader() ? 'leader' : 'staff']); };

function hello() {
  const h = new Date().getHours(); const greet = h < 11 ? 'おはようございます' : h < 17 ? 'こんにちは' : 'おつかれさまです';
  const u = S.me; const buddy = (unlocked('buddy') && u.prefs?.buddy) || 'mojapo';
  return `<div class="hello"><div><h2>${greet}、<br>${esc(u.name)}さん</h2><div class="muted small hello-meta"><span class="nw">${esc(fmtDate(S.today))}</span>・<wbr><span class="nw">${esc(ROLE[u.role])}</span>・<wbr><span class="nw">${esc(isHq() ? S.org.name : u.nurseryName)}</span></div></div>
    <div class="hello-art"><svg class="scene" viewBox="0 0 760 168" preserveAspectRatio="xMaxYMax slice" aria-hidden="true" focusable="false"><use href="#scene-hello"/></svg>
      <span class="hello-say" id="say">${SAY[0]}</span>
      <button class="hello-buddy" id="buddy" aria-label="なかまを つつく"><span class="m-wrap">${mascot(buddy, 'wave')}</span></button></div></div>`;
}
function askCard(title, lead, placeholder) {
  return `<section class="entry">
    <div class="ask-head"><h2 class="entry-title">${icon('chat')}${esc(title)}</h2>
      <button class="linklike" data-go="/consult">${icon('history')}相談の履歴を見る${icon('next')}</button></div>
    <form id="ask" class="entry-form"><textarea class="input" id="ask-q" rows="3" placeholder="${esc(placeholder)}" aria-label="${esc(title)}"></textarea>
      <div class="send-line"><p class="entry-lead">${esc(lead)}</p>
        <button class="btn btn-primary">${icon('send')}${title === '資料から確認する' ? '確認する' : '相談する'}</button></div></form>
    <div class="entry-chips">${startersFor().map((s) => `<button class="starter" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
  </section>`;
}

function trialNote() {
  const trial = S.storage?.trial;
  if (!trial && !S.aiSample) return '';
  const message = `${trial ? '<b>試用中：保存先がつながっていません</b>' : ''}${S.aiSample ? '<span>AIの回答は「見本の返事」です。</span>' : ''}`;
  const detail = trial ? `現在は運営側のデータベースに保存しています。実際の業務で使う前に、${isHq() ? 'Google ドライブか OneDrive をつないでください。' : '本部の方が保存先をつなぎます。'}` : '';
  return `<details class="trial-info"><summary>${icon('alert')}<span>${message}</span>${icon('down')}</summary>
    <p>${detail}${S.aiSample ? '見本の返事には実際のAIを使っていません。' : ''}</p></details>`;
}

function shortcut(e, favorite, search, counts = {}) {
  const labels = {
    consult: search ? ['資料から確認する', 'AIで行事や手順を検索'] : ['AIに相談する', '保育の悩みや遊びの相談'],
    docs_new: ['書類をつくる', 'メモから園の書式に記入'],
    play: ['あそびば', '子どもと一緒に遊ぶ'],
    shift: can('shift_edit') ? ['シフトを管理', '勤務表を確認・編集'] : ['シフトを見る', '今月の勤務を確認'],
    staff: ['職員台帳', '労務・職員情報を管理'],
    people_hq: ['園・クラス・職員', counts.nurseries != null ? `${counts.nurseries}園・職員${counts.staff}人` : '所属とアカウントを管理'],
    people: ['クラスと職員', counts.classes != null ? `${counts.classes}クラス・職員${counts.staff}人` : 'クラスや職員を管理'],
    materials: ['資料', counts.materials != null ? `AIが参照する資料 ${counts.materials}件` : 'AIが参照する資料を登録'],
    org_status: ['各園の状況', '書類やタスクを集計'],
    docs_hq: ['園の書類', '各園の書類を確認'],
    payroll: ['給与の目安', 'シフトから支給額を試算'],
  };
  const [title, sub] = labels[e.key] ?? [e.title, e.sub];
  const key = e.key === 'consult' && search ? 'search' : e.key;
  const action = e.key === 'consult' && !isHq() ? 'data-ask' : `data-go="${esc(e.path)}"`;
  return `<button class="shortcut" data-key="${esc(e.key)}" ${action}>
    <span class="task-art">${taskIcon(key, icon(e.icon || 'sparkle'))}</span>
    ${favorite ? `<span class="star" role="img" aria-label="お気に入り">${icon('sparkle')}</span>` : ''}
    ${icon('next')}<b>${esc(title)}</b><small>${esc(sub || '')}</small></button>`;
}

function homeStart(items, role) {
  const title = { staff: '今日は何をしますか？', leader: '園の運営と保育', hq: '法人と各園の管理' }[role];
  return `<div class="home-start">
    <div class="home-heading"><div><h2>${title}</h2>
      <time datetime="${esc(S.today)}">${icon('calendar')}${esc(S.today.slice(0, 4))}年${esc(fmtDate(S.today))}</time>
    </div><img src="/assets/nursery.png" alt=""></div>
    ${items.length ? `<section class="shortcuts" aria-label="仕事の入口">${items.join('')}</section>` : ''}
    ${(can('inspection') || can('allowance') || can('contracts')) && !S.me.isShared ? `<div class="lab-tools">${[['contracts','雇用契約'],['inspection','監査対応'],['allowance','処遇改善・加算']].filter(([key])=>can(key)).map(([key,label])=>`<button class="btn btn-sm" data-go="/${key}">${label}</button>`).join('')}</div>` : ''}
    ${S.lab ? `<div class="lab-tools"><button class="btn btn-sm" data-go="/lab">AI接続テスト　${({openai:'OpenAI 使用中',gemini:'Gemini 使用中'})[S.lab.active]||'見本から切り替える'}</button></div>` : ''}
    ${trialNote()}
  </div>`;
}
const docItem = (d, who) => `<button class="item" data-go="/docs/${d.id}"><span class="ti" style="background:var(--cr-green)">${icon('doc')}</span><span class="body"><span class="t">${esc(d.title)} ${statusChip({ status: d.status, statusLabel: { draft: '下書き', returned: '差し戻し', requested: '確認待ち', recheck: '再確認待ち' }[d.status] })}</span><span class="m">${who ? esc(d.writer) + (d.nursery ? '・' + esc(d.nursery) : '') + '・' : ''}${esc(fmtWhen(d.updated_at))}</span></span>${icon('next')}</button>`;
const convItem = (c) => `<button class="item" data-go="/consult/${c.id}"><span class="ti" style="background:var(--cr-indigo)">${icon('chat')}</span><span class="body"><span class="t">${esc(c.title || '（相談）')}</span><span class="m">${esc(fmtWhen(c.updated_at))}</span></span>${icon('next')}</button>`;

/** これからの行事（園長・主任）：年間計画の資料から読み取った、この先 6 週間の予定 */
function eventsCard(d) {
  if (!Array.isArray(d.events)) return '';
  const head = `<h3 class="section-title">${icon('calendar')}これからの行事</h3>`;
  if (!d.events.length) return `<section class="section">${head}<p class="muted small quiet-line">${d.hasPlan ? 'この先 6 週間に、年間計画の行事は見つかりませんでした。' : '年間計画（日付と行事の表）を資料に登録すると、ここに これからの行事が出ます。'}${d.hasPlan ? '' : ` <button class="linklike" data-go="/materials">資料を登録する</button>`}</p></section>`;
  const days = (iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(S.today + 'T00:00:00Z')) / 86400000);
  const soon = (n) => (n === 0 ? 'きょう' : n === 1 ? 'あした' : `あと ${n} 日`);
  return `<section class="section">${head}<div class="ev-list">${d.events.map((e) => { const n = days(e.date); const q = `${fmtDate(e.date).replace(/（.*/, '')}の「${e.name}」に向けて、いまから準備しておくことを教えて。担当や手順が資料にあれば、それも教えて。`;
    return `<div class="ev ${n <= 7 ? 'near' : ''}"><div class="ev-date"><b>${esc(fmtDate(e.date))}</b><small>${soon(n)}</small></div>
      <div class="ev-body"><b>${esc(e.name)}</b><small>${e.person ? `担当：${esc(e.person)}` : '担当：資料に書かれていません'}${e.note ? `・${esc(e.note)}` : ''}</small>
        <button class="linklike ev-src" data-go="/materials/${e.materialId}">${icon('book')}<span>${esc(e.materialTitle)}</span></button></div>
      <button class="btn btn-sm ev-ask" data-q="${esc(q)}">${icon('chat')}準備を AI に相談</button></div>`; }).join('')}</div>
    <p class="tiny ev-foot">年間計画の資料から、日付のある行を読み取っています。変更があったときは、資料のファイルを入れ替えてください。</p></section>`;
}
/** 園長・主任：まだ整っていないものがあれば、次にすることを知らせる */
function leaderTodo(c) {
  const todo = [];
  if (!c.classes) todo.push(['/people?t=classes', '今年度のクラスを登録する（年齢・人数・担任）']);
  if (c.staff <= 1) todo.push(['/people', '職員を登録する']);
  if (!c.materials) todo.push(['/materials', '資料を登録する（年間計画・マニュアルなど）']);
  return todo.length ? `<div class="notice small home-todo">${icon('bulb')}<div><b>はじめの準備</b><br>${todo.map(([p, t]) => `<button class="linklike" data-go="${p}">・${esc(t)}</button>`).join('<br>')}</div></div>` : '';
}

function unlockCard(unlocks) {
  const open = unlocks.filter((u) => u.open).length;
  return `<section class="section"><h3 class="section-title">${icon('sparkle')}つかうほど ひらく</h3>
    <div class="card unlocks"><p class="small muted" style="margin-top:0">毎日の仕事に使うものは、はじめから全部使えます。使っていくと、便利なことや あそびが少しずつ ふえます（${open} / ${unlocks.length}）。</p>
      <ul>${unlocks.map((u) => `<li class="${u.open ? 'open' : ''}"><span class="ul-ic" aria-hidden="true"></span><span class="ul-body"><b>${esc(u.title)}</b><small>${u.open ? 'ひらきました' : esc(u.hint) + `（いま ${u.have} / ${u.need}）`}</small><span class="ul-bar"><i style="width:${Math.round((u.have / u.need) * 100)}%"></i></span></span></li>`).join('')}</ul></div></section>`;
}
/** 新しく開いた機能があれば、いちどだけお祝いする */
function celebrateNew(unlocks) {
  // 見たしるしは、サーバー（アカウントの設定）に置く。端末の中だけだと、ログアウトで消えて、入り直すたびに出てしまう。
  const key = `hoiku_unl_${S.me.id}`; const onServer = Array.isArray(S.me.prefs?.seenUnlocks) ? S.me.prefs.seenUnlocks : [];
  const seen = new Set([...(store.get(key) || '').split(',').filter(Boolean), ...onServer]);
  const fresh = unlocks.filter((u) => u.open && !seen.has(u.key));
  const openKeys = unlocks.filter((u) => u.open).map((u) => u.key);
  store.set(key, openKeys.join(','));
  if (openKeys.some((k) => !onServer.includes(k))) {
    S.me.prefs = { ...(S.me.prefs ?? {}), seenUnlocks: openKeys };
    api('/prefs', { method: 'PUT', body: { seenUnlocks: openKeys } }).catch(() => { /* 置けなくても、ホームは止めない */ });
  }
  if (!fresh.length || S.org.settings.unlockAll) return;
  const m = UI.modal('あたらしく ひらきました！', `<div class="cele"><div class="cele-art" id="cele-art">${mascot('piyo', 'cheer')}${mascot('mojapo', 'cheer')}</div>
    <ul class="cele-list">${fresh.map((u) => `<li>${icon('sparkle')}<b>${esc(u.title)}</b></li>`).join('')}</ul>
    <div class="btn-row end"><button class="btn btn-primary" data-close autofocus>やったー</button></div></div>`);
  if (!reduceMotion()) confetti($('#cele-art', m.el), 26);
}

export async function homeView(_p, view) {
  // お知らせ・リンク・自分の並べ替えは、ホームを開くたびに取り直す（取れなくても、ホームは出す）
  const [d, portal] = await Promise.all([api('/home'), loadPortal(true).catch(() => null)]); S.unlocks = d.unlocks;
  const role = isHq() ? 'hq' : isLeader() ? 'leader' : 'staff';
  const prefs = S.me.prefs?.home ?? {}; const hidden = new Set(prefs.hidden ?? []); const show = (k) => !hidden.has(k); const favs = new Set(prefs.fav ?? []);
  const askShown = role !== 'hq' && can('consult');
  const search = role === 'leader' && can('ai_search');
  const items = homeEntries().map((e) => shortcut(e, favs.has(e.key), search, d.counts));
  let html = homeStart(items.slice(0, 4), role);
  let primary = '';
  let followUp = '';
  if (askShown) primary = search
    ? askCard('資料から確認する', '園や法人の資料から出典つきで答えます。', '例：今年度の避難訓練はいつ？ 担当は誰？')
    : askCard('AIに相談する', '資料を参照したときは出典も表示します。', '例：雨の日に3歳児クラスでできる室内遊びを教えて');
  if (role === 'staff') {
    if (d.pinnedTemplates.length && can('docs')) followUp += `<section class="section"><h3 class="section-title">${icon('edit')}よく使う書式</h3><div class="pins">${d.pinnedTemplates.map((t) => `<button class="btn" data-go="/docs/new?t=${t.id}">${icon('doc')}${esc(t.name)}</button>`).join('')}</div></section>`;
  } else if (role === 'leader') {
    followUp += leaderTodo(d.counts) + (show('sec:events') ? eventsCard(d) : '');
    if (can('docs')) followUp += `<section class="section"><h3 class="section-title">${icon('stamp')}確認待ちの書類${d.reviews.length ? `<span class="badge">${d.reviews.length}</span>` : ''}</h3>${d.reviews.length ? `<div class="list">${d.reviews.map((r) => docItem(r, true)).join('')}</div>` : `<p class="muted small quiet-line">いま、確認を待っている書類はありません。</p>`}</section>`;
  } else {
    const c = d.counts; const todo = [];
    if (!c.nurseries) todo.push(['/people?t=nurseries', '園を登録する（そのあと、クラスと職員）']);
    if (c.nurseries && c.classes === 0) todo.push(['/people?t=classes', '今年度のクラスを登録する（年齢・人数・担任）']);
    if (c.staff <= 1) todo.push(['/people', '職員を登録する']);
    if (!c.materials) todo.push(['/materials', '資料を登録する（年間計画・マニュアルなど）']);
    if (!c.templates) todo.push(['/templates', '書式を登録する（園の日誌など）']);
    // 相談履歴を読める人は、代表管理者が決めるまで だれもいない
    if (S.me.isOwner && c.auditors === 0) todo.push(['/settings', '相談履歴を読める人を決める（設定のいちばん下）']);
    primary = `<section class="entry"><h2 class="entry-title">${icon('folder')}資料と書式を整える</h2><p class="entry-lead">各園のAI相談に使う資料や、書類作成に使う書式を登録します。</p>
      ${todo.length ? `<div class="notice small">${icon('bulb')}<div><b>はじめの準備</b><br>${todo.map(([p, t]) => `<button class="linklike" data-go="${p}">・${esc(t)}</button>`).join('<br>')}</div></div>` : ''}
      <div class="hq-rows">
        <div class="hq-row"><span class="ti" style="background:var(--cr-brown)">${icon('folder')}</span><div><b>資料　${c.materials} 件</b><small>${c.failedMaterials ? `<span class="warn-text">読み取れなかった資料が ${c.failedMaterials} 件あります</span>` : 'AI が読んで、相談に答えるときに使います'}</small></div><button class="btn btn-primary" data-go="/materials">資料へ</button></div>
        <div class="hq-row"><span class="ti" style="background:var(--cr-blue)">${icon('layout')}</span><div><b>書式　${c.templates} 件</b><small>${c.unpublished ? `<span class="warn-text">まだ「使えるようにする」になっていない書式が ${c.unpublished} 件あります</span>` : '園の Excel・Word に、そのまま記入します'}</small></div><button class="btn btn-primary" data-go="/templates">書式へ</button></div>
      </div></section>`;
    if (d.reviews.length) followUp += `<section class="section"><h3 class="section-title">${icon('stamp')}園長・主任からの確認待ち<span class="badge">${d.reviews.length}</span></h3><div class="list">${d.reviews.map((r) => docItem(r, true)).join('')}</div></section>`;
  }
  html += `<div class="home-panels">${primary}${noticeBoard(portal)}</div>${followUp}`;
  if (items.length > 4) html += `<section class="shortcuts more-work" aria-label="その他の仕事">${items.slice(4).join('')}</section>`;
  html += `<p class="home-custom"><button class="linklike" id="home-custom">${icon('settings')}ホームを並べ替える</button></p>`;
  if (show('sec:links')) html += linksSection(portal);
  if (show('sec:calendar')) html += calendarSection();
  const cont = [...(d.drafts ?? []).map((x) => docItem(x)), ...(role === 'hq' ? [] : d.conversations.map(convItem))];
  if (role !== 'hq' && cont.length && show('sec:recent')) html += `<section class="section"><h3 class="section-title">${icon('history')}つづきから</h3><div class="list">${cont.join('')}</div></section>`;
  // 園庭の仕掛けと電車は、仕事を邪魔しないよう同じ場所にまとめる。
  html += `<div class="garden">${hello()}</div>`;
  html += `<div class="home-train" id="train" role="button" tabindex="0" aria-label="でんしゃ。おすと はしります"><div class="ht-track"></div><div class="ht-cars"><span class="ht-loco">${mascot('piyo', '')}</span><span class="ht-car c2">${mascot('mimi', '')}</span><span class="ht-car c3">${mascot('moko', '')}</span></div></div>`;
  if (!S.org.settings.unlockAll) html += unlockCard(d.unlocks);
  view.innerHTML = html;

  // 画面の入れ物（view）は使い回すので、ほかの画面へ行くときに この聞き耳を外す（外さないと、戻るたびに重なって 2 回動く）
  const ac = new AbortController();
  view.addEventListener('click', (e) => {
    if (e.target.closest('[data-ask]')) {
      const input = $('#ask-q', view);
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: 'center' });
      return;
    }
    const g = e.target.closest('[data-go]'); if (g) { g.classList.add('tapped'); return go(g.dataset.go); }
    const s = e.target.closest('[data-q]'); if (s) return ask(s.dataset.q);
  }, { signal: ac.signal });
  bindNoticeBoard(view, ac.signal);
  if (show('sec:calendar')) mountCalendar(view, ac.signal);
  $('#home-custom').onclick = async () => { if (await customizeHome(role === 'leader')) go('/', { replace: true, force: true }); };
  $('#ask')?.addEventListener('submit', (e) => { e.preventDefault(); const q = $('#ask-q').value.trim(); if (q) ask(q); else $('#ask-q').focus(); });
  $('#ask-q')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('#ask').requestSubmit(); });
  let n = 0;
  $('#buddy').onclick = (e) => { n = (n + 1) % SAY.length; $('#say').textContent = SAY[n]; const m = $('#buddy .mascot'); m.classList.remove('poke'); void m.getBoundingClientRect(); m.classList.add('poke'); burst(e.clientX, e.clientY, 10); };
  const train = $('#train'); const toot = () => { train.classList.remove('run'); void train.offsetWidth; train.classList.add('run'); };
  train.onclick = toot; train.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toot(); } };
  celebrateNew(d.unlocks);
  return () => ac.abort();
}
function ask(q) { sessionStorage.setItem('hoiku_q', q); go('/consult/new'); }

/** メニュー（スマホの 4 つめのタブ）：全部の行き先と、本部が足した外部リンク */
export async function menuView(_p, view) {
  const items = navItems().filter((i) => i.id !== 'home');
  const seen = new Set(); const portal = await loadPortal().catch(() => null); const links = portal?.links ?? [];
  view.innerHTML = `<div class="list menu-list">${items.filter((i) => !seen.has(i.path) && seen.add(i.path)).map((i) => `<button class="item" data-go="${i.path}"><span class="ti" style="background:var(--cr-${i.color})">${icon(i.icon)}</span><span class="body"><span class="t">${esc(i.label)}</span><span class="m">${esc(i.sub ?? '')}</span></span>${icon('next')}</button>`).join('')}</div>
    ${links.length ? `<section class="section"><h3 class="section-title">${icon('link')}リンク</h3><div class="list menu-list">${links.map((l) => `<a class="item ext-item" ${linkAttrs(l)}><span class="ti" style="background:var(--cr-${esc(l.color || 'sky')})">${icon(l.icon || 'link')}</span><span class="body"><span class="t">${esc(l.name)}</span><span class="m">べつの画面で ひらきます</span></span>${icon('external')}</a>`).join('')}</div></section>` : ''}
    <div class="section"><button class="btn btn-block" id="out">${icon('user')}デザインの切りかえ・ログアウト</button></div>`;
  $$('[data-go]', view).forEach((b) => { b.onclick = () => go(b.dataset.go); });
  $('#out').onclick = Shell.who;
}
