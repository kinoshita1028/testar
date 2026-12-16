// はじめの設定（F10）：導入のときに することを、7 つの段で順番に進める。本部の人（代表管理者）が使う。運営者が となりで手伝うこともある。
// 各段の中身は、もとからある画面（保存先・園とアカウント・機能と権限・書類ボタン・資料・デザイン）へ行って行う。
// ここは「いま どこまで済んだか」を見せて、次にすることへ案内するだけ。途中でやめても、続きから進められる。
import { S, $, $$, esc, api, go, UI, icon, can, addEntry, fmtWhen, themePicker, bindThemePicker, applyTheme, THEMES } from './core.js';

addEntry({ key: 'setup', feature: 'setup', roles: ['hq'], title: 'はじめの設定', sub: '導入のときに することを、順番に進めます', icon: 'flag', color: 'orange', path: '/setup' });

const KEEP = 'hoiku_setup_open';
const remember = (k) => { try { sessionStorage.setItem(KEEP, k); } catch { /* 覚えられなくても、進められる */ } };
const recall = () => { try { return sessionStorage.getItem(KEEP) || ''; } catch { return ''; } };

const CHIP = { done: '<span class="chip ok">済み</span>', later: '<span class="chip submitted">あとで</span>', todo: '<span class="chip draft">まだ</span>' };
const yes = (ok, label) => `<span class="su-tick ${ok ? 'on' : ''}">${ok ? icon('check') : icon('x')}${esc(label)}</span>`;
const nav = (path, label, primary, ic = 'next') => `<button class="btn ${primary ? 'btn-primary' : ''}" data-su-go="${esc(path)}">${icon(ic)}${esc(label)}</button>`;

/** それぞれの段の中身（説明・いまのようす・行き先のボタン） */
const BODY = {
  storage(s) {
    const f = s.facts;
    return `<p>書類・相談・資料の中身は、法人の Google ドライブ か OneDrive の 1 つのフォルダ（保存先）に置きます。</p>
      ${f.trial ? `<div class="notice warn small">${icon('alert')}<div><b>いまは試用モードです（保存先が つながっていません）。</b><br>ためしに使うあいだは、このままでも進められます。本番で使う前に、かならず つないでください。</div></div>`
        : `<div class="notice ok small">${icon('check')}<div><b>つながっています。</b>${f.folderName ? `<br>保存先のフォルダ：${esc(f.folderName)}` : ''}</div></div>`}
      ${!f.trial && f.left ? `<div class="notice warn small">${icon('alert')}<div><b>試用中に置いたものが ${f.left} 件、まだ ほいくAI の中に残っています。</b><br>保存先の画面で「保存先へ移す」を押してください。0 件になると、この段が「済み」になります。</div></div>` : ''}
      <div class="btn-row">${nav('/connect', f.trial ? '保存先をつなぐ画面へ' : '保存先の画面を見る', f.trial, 'link')}${f.trial && s.status !== 'later' ? `<button class="btn" data-su-mark="later">あとでつなぐ（試用モードで進める）</button>` : ''}</div>`;
  },
  people(s) {
    const f = s.facts; const ns = f.nurseries;
    return `<p>園を登録して、園ごとに「共有アカウント」（主任用と職員用を 1 つずつ）を作ります。園長と本部の人は、1 人ずつ登録します。</p>
      ${ns.length ? `<ul class="plain su-nur">${ns.map((n) => `<li><b>${esc(n.name)}</b><span class="su-ticks">${yes(n.chief, '主任用')}${yes(n.staff, '職員用')}${yes(n.director, '園長')}</span></li>`).join('')}</ul>
        <p class="tiny">本部の人：${f.hq} 人。${ns.some((n) => !n.chief || !n.staff) ? '共有アカウントが まだの園は、「園」の一覧で その園を押すと作れます。' : ''}</p>`
        : `<div class="notice small">${icon('bulb')}<div>まだ園が ありません。はじめに、園を登録してください。</div></div>`}
      <div class="btn-row">${nav('/people?t=nurseries', '園と共有アカウント', !ns.length || ns.some((n) => !n.chief || !n.staff), 'home')}${nav('/people', '園長・本部の人を登録する', false, 'users')}${can('labor') ? nav('/staff', '職員台帳（Excel）を取り込む', false, 'upload') : ''}</div>
      <p class="tiny">「園長・本部の人を登録する」の画面では、Excel や CSV の表から まとめて登録することも できます。パスワードは、作ったときに 1 回だけ画面に出ます。</p>`;
  },
  features(s) {
    return `<p>職員・主任・園長が使える機能を、役割ごとに決められます。はじめの決まりのままでも使えます。</p>
      <p class="tiny">${s.facts.changedRoles ? `いま、${s.facts.changedRoles} つの役割で、はじめの決まりから変えています。` : 'いまは、はじめの決まりのままです（職員＝相談・書類・あそびば・シフトを見る／園長・主任＝それに加えて AI 検索・シフトづくり・園の運営など）。'}</p>
      <div class="btn-row">${nav('/access', '機能と権限の画面へ', false, 'shield')}${nav('/settings', '段階解放など、法人の設定へ', false, 'settings')}</div>`;
  },
  docs(s) {
    const f = s.facts;
    return `<p>書類は「業務 → 書類 → ひな形」の順に選びます。はじめから入っている標準のひな形を使うか、園の Excel・Word をひな形として入れるかを選べます（あとから足せます）。</p>
      <p class="tiny">いま：書類ボタン ${f.buttons} こ・法人のひな形（書式） ${f.templates} 件。</p>
      <div class="btn-row">${f.buttons ? '' : `<button class="btn btn-primary" id="su-std">${icon('doc')}標準のひな形を使う</button>`}${nav('/docset', '書類ボタンの設定へ', false, 'layout')}${nav('/templates', '自分のひな形を入れる', false, 'upload')}</div>`;
  },
  aifolders(s) {
    const f = s.facts;
    return `<p>AI が相談や検索のときに読んでよいのは、ここで決めたフォルダの中だけです。見てよい人の範囲（法人のみんな・園長と主任・本部だけ・園ごと）も決めます。</p>
      ${f.trial ? `<div class="notice small">${icon('bulb')}<div>試用モードのあいだは、「資料」の画面で登録したものを AI が読みます（いま ${f.materials} 件）。保存先をつないだあとで、フォルダを決めてください。</div></div>`
        : `<p class="tiny">いま、AI が見てよいフォルダは ${f.folders} か所です。${f.folders ? '' : 'このままだと、AI は資料を見られません。'}</p>`}
      <div class="btn-row">${f.trial ? nav('/materials', '資料を登録する', false, 'folder') : nav('/connect', 'AI が見てよいフォルダを決める', !f.folders, 'folder')}${f.trial ? '' : nav('/materials', '資料の画面を見る', false, 'folder')}</div>
      <p class="tiny">子どもや保護者の名前が入った資料は、置く場所と見てよい人を、よく確かめてください。</p>`;
  },
  design(s) {
    const cur = THEMES.some((t) => t.key === s.facts.theme) ? s.facts.theme : 'current';
    return `<p>法人の はじめの見た目を 3 つから選びます。ボタンの場所と はたらきは同じで、見た目だけが変わります。1 人ずつ、自分の好きな見た目に変えることも できます。</p>
      <div id="su-theme">${themePicker(cur, false)}</div>`;
  },
  check(s) {
    const f = s.facts; const st = f.storage, ai = f.ai;
    const res = (c, okText) => (!c ? '<span class="muted">まだ ためしていません</span>' : c.ok ? `<span class="su-ok">${icon('check')}${esc(okText(c))}</span><small>${esc(fmtWhen(c.at))}</small>` : `<span class="su-ng">${icon('alert')}うまくいきませんでした</span><small>${esc(fmtWhen(c.at))}</small>`);
    return `<p>さいごに、ちゃんと動くかを確かめます。</p>
      <div class="su-checks">
        <div class="su-check"><div><b>保存先へ 試し書き</b><small>小さなファイルを置いて、読んで、消します。</small><p class="su-res" id="su-res-storage">${res(st, (c) => (c.trial ? '書けました（試用モードの置き場）' : '保存先に書けました'))}</p></div><button class="btn" id="su-try-storage">${icon('upload')}ためす</button></div>
        <div class="su-check"><div><b>AI へ 試しの質問</b><small>決まった短い質問を 1 つ送ります。</small><p class="su-res" id="su-res-ai">${res(ai, (c) => (c.sample ? '見本の返事が返りました（本物の AI には、まだ つながっていません）' : 'AI から答えが返りました'))}</p></div><button class="btn" id="su-try-ai">${icon('chat')}ためす</button></div>
      </div>
      <h4 class="su-h4">${icon('users')}役割ごとの入口</h4>
      <p class="tiny">それぞれのアカウントで入って、ホームに出る入口を確かめてください（別のブラウザか、シークレット ウィンドウを使うと、いまの画面を閉じずに確かめられます）。</p>
      <ul class="plain su-roles">${S.suRoles.map((r) => `<li><div class="su-role-h"><b>${esc(r.name)}</b>${r.accounts ? `<span class="chip ok">${r.accounts} アカウント</span>` : '<span class="chip draft">アカウントなし</span>'}</div><small>${r.features.map(esc).join('・') || '使える機能が ありません'}</small></li>`).join('')}</ul>
      <p class="tiny su-login">ログインの入口：<b id="su-url">${esc(location.origin + S.suLogin)}</b>　法人コード：<b>${esc(S.org.code)}</b></p>`;
  },
};
const LEAD = {
  storage: '中身を置く場所', people: '園・共有アカウント・園長・本部', features: 'だれが 何を使えるか', docs: '標準のひな形／自分のひな形',
  aifolders: 'AI に読ませる範囲', design: '3 つの見た目', check: '試し書き・試しの質問・入口',
};

export async function setupView(_p, view) {
  let d = await api('/setup');
  if (S.setup) S.setup.auto = false;
  let open = recall(); if (!d.steps.some((s) => s.key === open)) open = (d.steps.find((s) => s.status === 'todo') ?? d.steps.find((s) => s.status === 'later') ?? d.steps[0]).key;

  const sync = (nd) => { d = nd; if (S.setup) S.setup.open = !d.finished && !d.dismissed; };
  const draw = () => {
    S.suRoles = d.roles; S.suLogin = d.loginPath;
    const pct = Math.round((d.done / d.total) * 100);
    view.innerHTML = `<p class="lead-note">${icon('bulb')}導入のときに することを、上から順に進めます。途中でやめても、つづきから始められます。それぞれの段は、あとから何度でも やり直せます。</p>
      <div class="su-progress" role="group" aria-label="進みぐあい"><div class="su-bar" aria-hidden="true"><i style="width:${pct}%"></i></div><b>${d.total} つのうち ${d.done} つ 済み</b></div>
      ${d.finished ? `<div class="notice ok">${icon('check')}<div><b>はじめの設定は、全部 済みました。</b><br>園のみなさんに、ログインの入口とアカウントを伝えてください。設定は、あとからいつでも変えられます。<div class="btn-row" style="margin-top:10px"><button class="btn btn-primary" data-su-go="/">${icon('home')}ホームへ</button></div></div></div>` : ''}
      <ol class="plain su-steps">${d.steps.map((s) => `<li class="su-step is-${s.status} ${s.key === open ? 'open' : ''}" data-step="${s.key}">
        <button class="su-head" aria-expanded="${s.key === open}" aria-controls="su-b-${s.key}"><span class="su-no" aria-hidden="true">${s.status === 'done' ? icon('check') : s.no}</span><span class="su-t"><b>${s.no}. ${esc(s.title)}</b><small>${esc(LEAD[s.key])}</small></span>${CHIP[s.status]}</button>
        ${s.key === open ? `<div class="su-body" id="su-b-${s.key}">${BODY[s.key](s)}
          <div class="su-foot">${s.status === 'done' ? `<button class="linklike" data-su-mark="todo">${icon('undo')}「まだ」に戻す</button>` : `<button class="btn btn-primary" data-su-mark="done">${icon('check')}この段は 済み${s.no < d.total ? '。つぎへ' : ''}</button>`}</div></div>` : ''}</li>`).join('')}</ol>
      <div class="su-end"><button class="btn" data-su-go="/">${icon('home')}${d.finished ? 'ホームへ' : 'あとで続ける（ホームへ）'}</button>
        ${d.finished ? '' : `<label class="check su-hide"><input type="checkbox" id="su-dismiss" ${d.dismissed ? 'checked' : ''}><span>ホームに「はじめの設定の つづき」を出さない</span></label>`}</div>`;
    if (open === 'design') bindThemePicker($('#su-theme', view), async (t) => { await api('/theme/org', { method: 'PUT', body: { theme: t } }); S.org.settings.theme = t; applyTheme(); const step = d.steps.find((s) => s.key === 'design'); step.facts.theme = t; if (step.status !== 'done') await mark('design', 'done', false); });
  };
  const mark = async (step, status, advance = true) => {
    sync(await api('/setup', { method: 'PUT', body: { step, status } }));
    if (advance && status !== 'todo') { const i = d.steps.findIndex((s) => s.key === step); const next = d.steps.slice(i + 1).find((s) => s.status !== 'done') ?? d.steps.find((s) => s.status !== 'done'); if (next) open = next.key; }
    remember(open); draw();
  };
  const tryCheck = (kind, btn) => UI.busy(btn, async () => {
    const r = await api(`/setup/check/${kind}`, { method: 'POST' }); sync(r.setup); draw();
    if (r.check.ok) UI.toast(kind === 'storage' ? '書けました' : r.check.sample ? '見本の返事が返りました' : `AI の答え：${r.reply.slice(0, 40)}`);
    else UI.toast(r.message || 'うまくいきませんでした。', true);
  });

  const ac = new AbortController();
  view.addEventListener('click', (e) => {
    const g = e.target.closest('[data-su-go]'); if (g) { remember(open); return go(g.dataset.suGo); }
    const m = e.target.closest('[data-su-mark]'); if (m) return UI.busy(m, () => mark(open, m.dataset.suMark));
    const h = e.target.closest('.su-head'); if (h) { const k = h.parentElement.dataset.step; open = open === k ? '' : k; remember(open); return draw(); }
    if (e.target.closest('#su-try-storage')) return tryCheck('storage', e.target.closest('button'));
    if (e.target.closest('#su-try-ai')) return tryCheck('ai', e.target.closest('button'));
    const std = e.target.closest('#su-std'); if (std) return UI.busy(std, async () => { await api('/doc-settings'); sync(await api('/setup')); draw(); UI.toast('標準のひな形を 入れました'); });
  }, { signal: ac.signal });
  view.addEventListener('change', async (e) => {
    if (e.target.id !== 'su-dismiss') return;
    try { sync(await api('/setup', { method: 'PUT', body: { dismissed: e.target.checked } })); UI.toast(e.target.checked ? 'ホームには 出しません（メニューの「はじめの設定」から開けます）' : 'ホームに 出します'); } catch (er) { UI.error(er); }
  }, { signal: ac.signal });
  draw();
  return () => ac.abort();
}

/**
 * ホームに かぶせる：代表管理者が はじめて入ったときは、はじめの設定へ案内する（1 回だけ）。
 * まだ途中の法人では、本部の人のホームのいちばん上に「つづき」を出す。
 */
export const withSetup = (home) => async (p, view) => {
  if (S.setup?.auto && can('setup')) { S.setup.auto = false; return go('/setup', { replace: true }); }
  const cleanup = await home(p, view);
  if (S.setup?.open && can('setup') && !$('.home-setup', view)) {
    const note = document.createElement('div'); note.className = 'notice small home-setup';
    note.innerHTML = `${icon('flag')}<div><b>はじめの設定が、まだ途中です</b><br>保存先・園とアカウント・書類のひな形などを、順番に整えられます。<br><button class="linklike" data-go="/setup">${icon('next')}はじめの設定の つづきへ</button></div>`;
    const start = $('.home-start', view); if (start) start.after(note); else view.prepend(note);
  }
  return cleanup;
};
