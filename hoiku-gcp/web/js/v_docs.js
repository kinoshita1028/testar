// 書類：業務 → 書類 → ひな形を選ぶ → メモを書く → 足りない所だけ AI が聞く → 欄ごとに整える → 確かめる → 保存先へ（か、ファイルで受け取る）。
// 書いた中身は保存先の「下書き」に、できあがったファイルは「完成書類」に置く（ひな形の原本は書きかえない）。
import { S, $, $$, esc, api, go, setGuard, UI, Shell, isLeader, isHq, fmtDate, fmtWhen, statusChip, icon, mascot } from './core.js';
import { confetti } from './icons.js';
import { attachVoice } from './voice.js';
import { askAbout, askButtonHtml, checkBeforeSend, aiNotice } from './ask.js';

const docRow = (d, who) => `<button class="item" data-id="${d.id}"><span class="ti" style="background:var(--cr-green)">${icon('doc')}</span><span class="body"><span class="t">${esc(d.title)} ${statusChip(d)}${d.saved ? '<span class="chip ok">保存先にあり</span>' : ''}</span><span class="m">${who ? `${esc(d.writer)}${d.nursery ? '・' + esc(d.nursery) : ''}・` : ''}${esc(fmtWhen(d.updated_at))}</span></span>${icon('next')}</button>`;

export async function docsListView(_p, view) {
  const wide = isLeader() || isHq(); const scope = isHq() ? 'all' : new URLSearchParams(location.search).get('s') === 'all' && wide ? 'all' : 'mine';
  const d = await api(`/documents?scope=${scope}`);
  const waiting = d.documents.filter((x) => !x.mine && ['requested', 'recheck'].includes(x.status));
  view.innerHTML = `<button class="btn btn-primary btn-lg btn-block" id="new">${icon('plus')}書類をつくる</button>
    ${wide && !isHq() ? `<div class="tabs" style="margin-top:18px"><button class="${scope === 'mine' ? 'on' : ''}" data-s="mine">自分の書類</button><button class="${scope === 'all' ? 'on' : ''}" data-s="all">園のみんなの書類</button></div>` : '<div style="height:18px"></div>'}
    ${scope === 'all' && waiting.length ? `<h3 class="section-title">${icon('stamp')}確認待ち<span class="badge">${waiting.length}</span></h3><div class="list">${waiting.map((x) => docRow(x, true)).join('')}</div><h3 class="section-title" style="margin-top:26px">${icon('doc')}すべて</h3>` : ''}
    ${d.documents.length ? `<div class="list">${d.documents.map((x) => docRow(x, scope === 'all')).join('')}</div>` : UI.empty('まだ書類は ありません', '上のボタンから、つくってみましょう。')}`;
  $('#new')?.addEventListener('click', () => go('/docs/new'));
  $$('.tabs button', view).forEach((b) => { b.onclick = () => go(`/docs?s=${b.dataset.s}`, { replace: true }); });
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/docs/${b.dataset.id}`); });
}

const KIND = { xlsx: 'Excel', docx: 'Word' };
const optChips = (b) => `${b.fileKind ? `<span class="chip">${KIND[b.fileKind] ?? ''}</span>` : '<span class="chip draft">ひな形なし</span>'}${b.standard ? '<span class="chip">標準</span>' : ''}${b.needReview ? '<span class="chip submitted">確認あり</span>' : ''}${b.needGrounding ? '<span class="chip recheck">裏付けチェック</span>' : ''}`;
const steps = (n) => `<ol class="doc-steps" aria-label="すすみ具合">${['業務を選ぶ', '書類を選ぶ', 'ひな形を確認'].map((t, i) => `<li class="${i + 1 === n ? 'on' : i + 1 < n ? 'done' : ''}"><span>${i + 1}</span>${t}</li>`).join('')}</ol>`;

/** 業務カテゴリー → 書類 → ひな形の確認、の順で選ぶ（D01）。よく使う書類は「お気に入り」に置ける。 */
export async function docNewView(_p, view) {
  const q = new URLSearchParams(location.search);
  const bid = q.get('b') ?? (q.get('t') ? `tpl:${q.get('t')}` : '');
  if (bid) return confirmStep(bid, view);
  const d = await api('/doc-menu'); const cid = q.get('c') ?? '';
  const cat = d.categories.find((c) => c.id === cid) ?? null;
  const path = []; for (let c = cat; c; c = d.categories.find((x) => x.id === c.parentId) ?? null) path.unshift(c);
  const kids = d.categories.filter((c) => (c.parentId ?? '') === (cat?.id ?? ''));
  const here = d.buttons.filter((b) => (b.categoryId ?? '') === (cat?.id ?? ''));
  const countIn = (id) => { const ids = new Set([id]); for (let grew = true; grew;) { grew = false; for (const c of d.categories) if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) { ids.add(c.id); grew = true; } } return d.buttons.filter((b) => ids.has(b.categoryId)).length; };
  const btnRow = (b) => `<div class="doc-pick"><button class="pick" data-b="${esc(b.id)}">${icon('doc')}<span><b>${esc(b.name)}</b><small>${esc(b.note || (b.templateName && b.templateName !== b.name ? b.templateName : String(b.id).startsWith('tpl:') ? '園の書式' : ''))}</small><span class="doc-chips">${optChips(b)}</span></span></button>
    <button class="doc-fav ${b.fav ? 'on' : ''}" data-fav="${esc(b.id)}" aria-pressed="${b.fav ? 'true' : 'false'}" aria-label="${b.fav ? 'お気に入りから外す' : 'お気に入りに入れる'}：${esc(b.name)}" title="お気に入り">${b.fav ? '★' : '☆'}</button></div>`;
  const favs = d.buttons.filter((b) => b.fav);
  if (!d.buttons.length) { view.innerHTML = UI.empty('まだ使える書類が ありません', d.canManage ? '「書類ボタンの設定」から、書類を足してください。' : '本部の人が書類を用意すると、ここに出ます。') + (d.canManage ? `<div class="btn-row" style="justify-content:center"><button class="btn btn-primary" id="to-set">書類ボタンの設定</button></div>` : ''); $('#to-set')?.addEventListener('click', () => go('/docset')); return; }
  view.innerHTML = `${steps(cat && !kids.length ? 2 : 1)}
    ${cat ? `<nav class="doc-crumbs" aria-label="いまの場所"><button class="linklike" data-c="">すべての業務</button>${path.map((c, i) => `<span aria-hidden="true">›</span>${i === path.length - 1 ? `<b>${esc(c.name)}</b>` : `<button class="linklike" data-c="${c.id}">${esc(c.name)}</button>`}`).join('')}</nav>` : ''}
    ${!cat && favs.length ? `<h3 class="section-title">★ お気に入り</h3><div class="pick-list">${favs.map(btnRow).join('')}</div>` : ''}
    ${kids.length ? `<h3 class="section-title">${icon('folder')}${cat ? esc(cat.name) + ' の中' : 'どの業務の書類ですか？'}</h3><div class="pick-list">${kids.map((c) => `<button class="pick" data-c="${c.id}">${icon('folder')}<span><b>${esc(c.name)}</b><small>書類 ${countIn(c.id)} 件</small></span>${icon('next')}</button>`).join('')}</div>` : ''}
    ${here.length ? `<h3 class="section-title">${icon('doc')}${cat ? '書類をえらぶ' : 'そのほかの書類（園の書式）'}</h3><div class="pick-list">${here.map(btnRow).join('')}</div>` : ''}
    ${cat && !kids.length && !here.length ? UI.empty('ここには、まだ書類が ありません') : ''}
    ${d.canManage ? `<p class="entry-foot"><button class="linklike" id="to-set">${icon('settings')}書類ボタンの設定（本部）</button></p>` : ''}`;
  $('#to-set')?.addEventListener('click', () => go('/docset'));
  view.onclick = async (e) => {
    const fav = e.target.closest('[data-fav]');
    if (fav) { try { await api('/doc-favorites', { method: 'PUT', body: { id: fav.dataset.fav, on: !fav.classList.contains('on') } }); UI.toast(fav.classList.contains('on') ? 'お気に入りから外しました' : 'お気に入りに入れました'); go(location.pathname + location.search, { replace: true }); } catch (er) { UI.error(er); } return; }
    const c = e.target.closest('[data-c]'); if (c) return go(c.dataset.c ? `/docs/new?c=${c.dataset.c}` : '/docs/new');
    const b = e.target.closest('[data-b]'); if (b) return go(`/docs/new?b=${encodeURIComponent(b.dataset.b)}`);
  };
  return () => { view.onclick = null; };
}

/** ひな形の確認（D01 の 3 つめ）。ひな形が決まっていない書類は、確かめてから新しく作る（D02）。 */
async function confirmStep(bid, view) {
  const d = await api(`/doc-buttons/${encodeURIComponent(bid)}`); const b = d.button; const t = d.template;
  const mine = S.classes.find((c) => c.mine) ?? S.classes[0]; let rows = null;
  const start = (layout) => (e) => UI.busy(e.currentTarget, async () => {
    const r = await api('/documents', { body: { buttonId: bid, date: $('#date', view).value, classId: $('#cls', view)?.value || null, ...(layout ? { layout: { rows: layout() } } : {}) } });
    if (r.same?.length) {
      const m = UI.modal('同じ日の書類が あります', `<p>この日の同じ書類が、もう作られています。</p><div class="list">${r.same.map((s) => `<button class="item" data-close="${s.id}"><span class="body"><span class="t">${esc(s.title)}</span><span class="m">これを ひらく</span></span>${icon('next')}</button>`).join('')}</div><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close="new">新しく つくる</button></div>`);
      const v = await m.done;
      if (v && v !== 'new') { await api(`/documents/${r.id}`, { method: 'DELETE' }).catch(() => {}); return go(`/docs/${v}`, { replace: true }); }
    }
    go(`/docs/${r.id}`, { replace: true });
  });
  const when = `<div class="row" style="margin-top:16px"><div class="field"><label for="date">日付</label><input class="input" type="date" id="date" value="${esc(S.today)}" required></div>
      ${S.classes.length ? `<div class="field"><label for="cls">クラス</label><select class="input" id="cls"><option value="">（クラスなし）</option>${S.classes.map((c) => `<option value="${c.id}" ${d.needsClass && c.id === mine?.id ? 'selected' : ''}>${esc(c.name)}${c.age ? `（${esc(c.age)}）` : ''}</option>`).join('')}</select></div>` : ''}</div>`;
  const opts = `<ul class="doc-opts">
      <li>${icon('folder')}できあがったら：${b.saveDir ? `保存先の「完成書類／${esc(b.saveDir)}」に置きます` : '置くフォルダを選ぶか、ダウンロードします'}</li>
      <li>${icon('stamp')}園長・主任への確認：${b.needReview ? '<b>要ります</b>（確認のあとで保存されます）' : '要りません（自分で確かめて保存）'}</li>
      <li>${icon('search')}裏付けチェック：${b.needGrounding ? '<b>あり</b>（メモにない数字・名前・発言に印が付きます）' : 'なし'}</li>
      ${b.questions.length ? `<li>${icon('chat')}足りないときに AI が聞くこと：${esc(b.questions.join('、'))}</li>` : ''}</ul>`;
  const head = `${steps(3)}<nav class="doc-crumbs"><button class="linklike" id="back-pick">${icon('back')}書類をえらび直す</button></nav>`;
  const draw = () => {
    if (t) {
      view.innerHTML = `${head}<div class="card"><h2>${icon('layout')}${esc(b.name)}</h2>${b.note ? `<p class="muted">${esc(b.note)}</p>` : ''}
        <div class="doc-tpl"><b>ひな形：${esc(t.name)}</b><span class="chip">${KIND[t.kind]}</span><span class="chip">${t.source === 'std' ? '標準のひな形' : '法人のひな形'}</span>
          <a class="btn btn-sm" href="/api/doc-buttons/${encodeURIComponent(bid)}/template" download>${icon('file')}ひな形を見る</a></div>
        <details class="autos" open><summary>このひな形の欄（${t.autos.length + t.texts.length}）</summary><dl>
          ${t.autos.length ? `<div><dt>自動で入る</dt><dd>${esc(t.autos.join('、'))}</dd></div>` : ''}
          ${t.texts.filter((x) => x.ai).length ? `<div><dt>AI が整える</dt><dd>${esc(t.texts.filter((x) => x.ai).map((x) => x.label).join('、'))}</dd></div>` : ''}
          ${t.texts.filter((x) => !x.ai).length ? `<div><dt>自分で書く</dt><dd>${esc(t.texts.filter((x) => !x.ai).map((x) => x.label).join('、'))}</dd></div>` : ''}</dl></details>
        ${opts}${when}
        <button class="btn btn-primary btn-lg btn-block" id="start">${icon('next')}このひな形で 書きはじめる</button>
        <p class="tiny muted" style="margin-top:10px">ひな形の原本は書きかえません。記入したものは、別のファイルとして作ります。</p></div>`;
      $('#start', view).onclick = start(null);
    } else if (!rows) {
      view.innerHTML = `${head}<div class="card"><h2>${icon('layout')}${esc(b.name)}</h2>${b.note ? `<p class="muted">${esc(b.note)}</p>` : ''}
        <div class="notice warn">${icon('alert')}<div><b>この書類には、まだ ひな形が決まっていません。</b><br>AI に見出しと欄を考えてもらって、新しく作りますか？（出てきた案は、直してから使えます）</div></div>
        <div class="btn-row"><button class="btn btn-primary btn-lg" id="propose" style="flex:1">${icon('sparkle')}AI に考えてもらう</button></div>
        <p class="tiny muted" style="margin-top:10px">園の Excel・Word のひな形を使いたいときは、本部の人に「書類ボタンの設定」で ひな形を決めてもらってください。</p></div>`;
      $('#propose', view).onclick = (e) => UI.busy(e.currentTarget, async () => { const r = await api(`/doc-buttons/${encodeURIComponent(bid)}/propose`, { method: 'POST' }); rows = r.layout.rows; if (r.layout.sample) UI.toast('（見本）決まった形の案を出しました'); draw(); });
    } else {
      view.innerHTML = `${head}<div class="card"><h2>${icon('layout')}${esc(b.name)}：見出しと欄の案</h2>
        <p class="small muted">これでよければ、このまま進んでください。名前を直す・消す・足す こともできます。「長い文」に印を付けた欄は、AI がメモから整えます。</p>
        <div class="doc-rows" id="rows">${rows.map((r, i) => `<div class="doc-row"><input class="input" data-i="${i}" value="${esc(r.label)}" maxlength="30" aria-label="見出し ${i + 1}"><label class="check"><input type="checkbox" data-l="${i}" ${r.long ? 'checked' : ''}>長い文</label><button class="btn btn-ghost btn-icon" data-del="${i}" aria-label="この欄を消す">${icon('trash')}</button></div>`).join('')}</div>
        <div class="btn-row"><button class="btn btn-sm" id="add-row">${icon('plus')}欄を足す</button><button class="btn btn-sm" id="again">${icon('sparkle')}案を出し直す</button></div>
        ${opts}${when}
        <button class="btn btn-primary btn-lg btn-block" id="start">${icon('next')}この形で 書きはじめる</button></div>`;
      const read = () => $$('#rows .doc-row', view).map((el) => ({ label: $('input.input', el).value.trim(), long: $('input[type=checkbox]', el).checked })).filter((r) => r.label);
      $('#rows', view).onclick = (e) => { const x = e.target.closest('[data-del]'); if (x) { rows = read(); rows.splice(+x.dataset.del, 1); if (!rows.length) rows = [{ label: '内容', long: true }]; draw(); } };
      $('#add-row', view).onclick = () => { rows = [...read(), { label: '', long: false }]; draw(); $$('#rows input.input', view).pop()?.focus(); };
      $('#again', view).onclick = () => { rows = null; draw(); $('#propose', view)?.click(); };
      $('#start', view).onclick = (e) => { if (!read().length) return UI.toast('欄を 1 つ以上 入れてください', true); return start(read)(e); };
    }
    $('#back-pick', view).onclick = () => go('/docs/new');
  };
  draw();
}

export async function docView({ id }, view) {
  let d = (await api(`/documents/${id}`)).document;
  let dirty = false; let stopVoice = null;
  const editable = () => d.mine && ['draft', 'returned', 'done', 'confirmed'].includes(d.status);
  const textFields = () => d.fields.filter((f) => f.kind === 'text');
  const collect = () => { const vals = {}; for (const f of textFields()) { const el = $(`[data-f="${CSS.escape(f.key)}"]`, view); if (el) vals[f.key] = el.dataset.seg !== undefined ? (el.dataset.val ?? '') : el.value; } return vals; };
  const memoVal = () => $('#memo', view)?.value ?? d.memo;

  function flagHtml(key) {
    const fl = d.flags.filter((x) => x.key === key && !x.resolved); if (!fl.length) return '';
    return `<div class="flags">${fl.map((x) => `<div class="flag"><span class="flag-t">${icon('alert')}たしかめてね：<span class="mark-check">${esc(x.phrase)}</span><small>${esc(x.reason)}</small></span>${editable() ? `<button class="btn btn-sm" data-ok="${esc(key)}" data-phrase="${esc(x.phrase)}">このままでよい</button>` : ''}</div>`).join('')}</div>`;
  }
  function fieldHtml(f) {
    const v = d.vals[f.key] ?? ''; const ro = editable() ? '' : 'disabled';
    let input;
    if (f.choices?.length) input = `<div class="seg" data-f="${esc(f.key)}" data-seg data-val="${esc(v)}">${f.choices.map((c) => `<button type="button" class="${c === v ? 'on' : ''}" data-c="${esc(c)}" ${ro}>${esc(c)}</button>`).join('')}</div>`;
    else if (f.input === 'area') input = `<textarea class="input" data-f="${esc(f.key)}" rows="3" ${ro}>${esc(v)}</textarea>`;
    else input = `<input class="input ${f.input === 'number' ? 'num' : ''}" data-f="${esc(f.key)}" ${f.input === 'number' ? 'inputmode="numeric"' : ''} value="${esc(v)}" ${ro}>`;
    return `<div class="field" data-field="${esc(f.key)}"><label>${esc(f.label)}${f.ai ? `<span class="hint">AI が整える欄</span>` : ''}</label>${input}${flagHtml(f.key)}</div>`;
  }
  function draw() {
    const autos = d.fields.filter((f) => f.kind === 'auto'); const open = d.flags.filter((x) => !x.resolved).length;
    Shell.title(d.title);
    const tplNote = d.templateSource === 'std' ? '標準のひな形' : d.templateSource === 'adhoc' ? 'この書類のために作った形' : '';
    const head = `<div class="doc-head"><div><b>${esc(d.templateName)}</b>${tplNote ? ` <span class="chip">${tplNote}</span>` : ''}<br><span class="muted small">${esc(fmtDate(d.doc_date))}${d.class_name ? '・' + esc(d.class_name) : ''}・${esc(d.writer)}</span></div>${statusChip(d)}</div>`;
    let note = '';
    if (d.status === 'returned') note = `<div class="notice warn">${icon('alert')}<div><b>${esc(d.reviewer)} さんから、差し戻しがありました。</b><br>${esc(d.review_comment)}</div></div>`;
    else if (d.status === 'confirmed') note = `<div class="notice ok">${icon('check')}<div><b>${esc(d.reviewer)} さんが確認しました。</b>${d.review_comment ? '<br>' + esc(d.review_comment) : ''}${d.mine ? '<br><span class="small">直して保存すると、もう一度 確認をお願いすることになります。</span>' : ''}</div></div>`;
    else if (d.status === 'requested' || d.status === 'recheck') note = d.mine ? `<div class="notice">${icon('stamp')}<div>園長・主任の確認を待っています。直したいときは「書き直す」を押してください。</div></div>` : '';
    if (d.finalPath) note += `<div class="notice ok small">${icon('folder')}<div>できあがった書類は、保存先の「${esc(d.finalPath)}」にあります。${S.storage?.trial ? '<br>（試用中：保存先がつながっていないので、アプリの中に置いています）' : ''}</div></div>`;
    const memo = d.mine ? `<div class="card input-panel"><h2>${icon('edit')}きょうのメモ</h2>
        <p class="small muted" style="margin-top:0">思いついた順に、短く書くだけで大丈夫です。AI は、ここに書いたことだけを使って欄を整えます（書いていない出来事や、子どもの言葉を足しません）。${d.asks ? '足りないことがあるときだけ、AI が質問します。' : ''}</p>
        <textarea class="input" id="memo" rows="6" placeholder="例：いつ・どこで・何があったか を、短く書きます。&#10;（日誌なら）天気は晴れ。出席16人、欠席2人。午前は園庭でどんぐり拾い。" ${editable() ? '' : 'disabled'}>${esc(d.memo)}</textarea>
        ${editable() ? `<div class="btn-row" style="margin-top:12px"><button class="btn btn-icon" id="mic" aria-label="声で入力" hidden>${icon('mic')}</button><button class="btn btn-primary btn-lg" id="draft" style="flex:1">${icon('sparkle')}AI で欄を整える</button></div>` : ''}</div>` : '';
    const body = `<div class="card"><h2>${icon('doc')}書類の中身</h2>
        ${autos.length ? `<details class="autos"><summary>自動で入るところ（${autos.length}）</summary><dl>${autos.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(d.auto[f.key] ?? '')}</dd></div>`).join('')}</dl></details>` : ''}
        ${open ? `<div class="notice warn small" id="flag-note">${icon('alert')}<div><b>「たしかめてね」が ${open} か所あります。</b><br>メモに書かれていない数字・名前・子どもの言葉が、文に入っているかもしれません。文を直すか、「このままでよい」を押してください。</div></div>` : ''}
        ${d.needGrounding ? `<p class="tiny muted" id="ground-note">${icon('search')}この書類は「裏付けチェック」つきです。ただし、この見はりは完全ではありません（見のがしがあります）。自分の目でも読んで確かめてください。</p>` : ''}
        ${textFields().map(fieldHtml).join('')}</div>`;
    let review = '';
    if (d.canReview) review = `<div class="card"><h2>${icon('stamp')}確認する</h2><div class="field"><label for="rc">ひとこと <span class="hint">差し戻すときは、直してほしいところを書いてください</span></label><textarea class="input" id="rc" rows="2"></textarea></div>
        <div class="btn-row"><button class="btn btn-danger" data-act="return" style="flex:1">差し戻す</button><button class="btn btn-primary btn-lg" data-act="confirm" style="flex:2">${icon('stamp')}確認した</button></div></div>`;
    const dl = `<a class="btn ${d.status === 'draft' || d.status === 'returned' ? '' : 'btn-primary'}" id="dl" href="/api/documents/${d.id}/file" download>${icon('file')}${d.fileKind === 'xlsx' ? 'Excel' : 'Word'}で受け取る</a>`;
    let bar = '';
    if (d.mine) {
      // D05：確認依頼は書類ごとのオプション。要らない書類は「できあがり」（本人の確認だけ）、要る書類は「確認をお願いする」。
      if (['draft', 'returned'].includes(d.status)) bar = `<button class="btn" data-act="save">${icon('check')}下書きを保存</button>${d.needReview ? `<button class="btn btn-primary" data-act="request">${icon('stamp')}確認をお願いする</button>` : `<button class="btn btn-primary" data-act="finish">${icon('check')}できあがり</button>`}`;
      else if (d.status === 'done') bar = `<button class="btn" data-act="save">直して保存</button>${dl}`;
      else if (['requested', 'recheck'].includes(d.status)) bar = `<button class="btn" data-act="reopen">${icon('undo')}書き直す</button>${dl}`;
      else bar = `<button class="btn" data-act="save">保存</button>${dl}`;
    } else bar = dl;
    view.innerHTML = `${head}${note}${memo}${body}${review}
      <div class="actionbar"><span class="save-state" id="ss"></span>${bar}</div>
      <p class="entry-foot"><button class="linklike" id="doc-print">印刷・PDF保存（確認用）</button>　${askButtonHtml('ask-doc')}${d.mine && ['draft', 'returned', 'done'].includes(d.status) ? ` <button class="linklike danger" id="del">${icon('trash')}この書類を消す</button>` : ''}</p>`;
    $('#doc-print',view).onclick=()=>{
      if (dirty || d.flags.some(f=>!f.resolved)) return UI.toast(dirty?'先に保存してください。':'未確認の内容を確認してください。');
      const paper=document.createElement('article'); paper.id='print-copy';
      paper.innerHTML=`<h1>${esc(d.title)}</h1><p>${esc(d.templateName)}　${esc(d.statusLabel)}　${esc(d.doc_date)}</p>${d.fields.map(f=>`<section><h2>${esc(f.label)}</h2><div>${esc((f.kind==='auto'?d.auto:d.vals)[f.key]||'')}</div></section>`).join('')}`;
      document.body.append(paper);
      const close=()=>paper.remove();
      window.addEventListener('afterprint',close,{once:true});
      window.print();
      if (!window.matchMedia('print').matches) close();
    };
    $('#ask-doc', view)?.addEventListener('click', () => { const cur = d.mine ? collect() : d.vals;   // E04：この書類のことを AI に相談（中身を文脈として渡す）
      askAbout({ feature: 'docs', title: d.title, context: `書類「${d.title}」（${d.templateName}・${d.statusLabel}）\n【メモ】\n${memoVal()}\n【欄】\n${textFields().map((f) => `${f.label}：${cur[f.key] ?? ''}`).join('\n')}` }); });
    stopVoice = attachVoice($('#mic', view), $('#memo', view));
    $('#dl')?.addEventListener('click', (e) => { if (dirty || d.flags.some((x) => !x.resolved)) { e.preventDefault(); UI.toast(dirty ? '先に「保存」を押してください' : '「たしかめてね」を先に片づけてください', true); } });
  }
  const mark = () => { if (!dirty) { dirty = true; const s = $('#ss', view); if (s) s.textContent = 'まだ保存していません'; } };
  // A04：中断するときは、下書きを保存するかを聞く。保存した下書きは、あとで「書類」やホームから再開できる。
  setGuard(async () => {
    if (!dirty || !d.mine) return true;
    const m = UI.modal('下書きを保存しますか？', `<p>書きかけの内容が、まだ保存されていません。下書きを保存しておくと、あとで続きから書けます。</p>
      <div class="stack" style="margin-top:14px"><button class="btn btn-primary btn-lg btn-block" data-close="save" autofocus>${icon('check')}下書きを保存して はなれる</button><button class="btn btn-block btn-danger" data-close="drop">保存しないで はなれる</button><button class="btn btn-block" data-close>もどって 続きを書く</button></div>`);
    const v = await m.done;
    if (v === 'drop') return true;
    if (v !== 'save') return false;
    try { const ok = await save(true); if (ok) UI.toast('下書きを保存しました'); return true; } catch (e) { UI.error(e); return false; }
  });

  async function save(quiet) {
    if (!d.mine) return true;
    const r = await api(`/documents/${d.id}`, { method: 'PUT', body: { memo: memoVal(), vals: collect(), flags: d.flags, version: d.version } });
    dirty = false;
    if (r.copied) { UI.toast(r.message); await go(`/docs/${r.id}`, { replace: true, force: true }); return false; }
    const back = d.status === 'done' && r.status === 'draft';
    d = { ...d, memo: memoVal(), vals: collect(), version: r.version, status: r.status, statusLabel: r.statusLabel, flags: r.flags, openFlags: r.flags.filter((x) => !x.resolved).length };
    if (!quiet) UI.toast(back ? '直したので、下書きに戻しました。もう一度「できあがり」を押してください' : '下書きを保存しました'); const s = $('#ss', view); if (s) s.textContent = '保存しました';
    return true;
  }
  async function act(action, btn) {
    await UI.busy(btn, async () => {
      if (action === 'save') { await save(); draw(); return; }
      if (['finish', 'request'].includes(action)) {
        if (!(await save(true))) return;
        if (d.flags.some((x) => !x.resolved)) { draw(); $('#flag-note', view)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return UI.toast('「たしかめてね」を先に片づけてください', true); }
        if (!Object.values(d.vals).some((v) => String(v).trim())) return UI.toast('まだ何も書かれていません', true);
      }
      const body = { action }; if (['confirm', 'return'].includes(action)) body.comment = $('#rc', view).value.trim();
      // A03：置くフォルダが書類ごとに決まっていなければ、ここで選ぶ（か、ダウンロードだけ）
      if (['finish', 'request'].includes(action) && !d.fixedDir) { const where = await pickFolder(); if (!where) return; Object.assign(body, where); }
      const r = await api(`/documents/${d.id}/status`, { body });
      d = (await api(`/documents/${d.id}`)).document; draw();
      if (action === 'finish') finished(r.saved);
      else if (action === 'confirm' && r.saved) UI.toast(r.saved.conflict ? '確認しました。同じ名前のファイルがあったので、別の名前で保存先に置きました' : '確認しました。保存先に置きました');
      else UI.toast({ request: '確認をお願いしました', reopen: '書き直せるようにしました', confirm: '確認しました', return: '差し戻しました' }[action] ?? r.statusLabel);
      if (['confirm', 'return'].includes(action)) go('/docs?s=all', { force: true });
    });
  }
  /** 完成書類を置くフォルダを選ぶ。戻り値：{ saveDir } か { downloadOnly: true }。やめたら null */
  async function pickFolder() {
    const f = await api('/doc-folders').catch(() => ({ folders: [] }));
    const m = UI.modal('できあがった書類を、どこに置きますか？', `<p class="small muted">保存先の「完成書類」の中の、フォルダを選んでください。${S.storage?.trial ? '（試用中：保存先がつながっていないので、アプリの中に置きます）' : ''}</p>
      <div class="pick-list" id="pf">${f.folders.map((n) => `<button class="pick" data-dir="${esc(n)}">${icon('folder')}<span><b>${esc(n)}</b></span></button>`).join('')}</div>
      <div class="field" style="margin-top:12px"><label for="pf-new">新しいフォルダの名前</label><div class="btn-row"><input class="input" id="pf-new" maxlength="60" placeholder="例：${esc(d.buttonName || '書類')}" style="flex:1"><button class="btn btn-primary" id="pf-ok">ここに置く</button></div></div>
      <div class="btn-row end" style="margin-top:8px"><button class="btn" data-close="dl">${icon('file')}保存先には置かない（ダウンロードだけ）</button></div>`);
    $('#pf', m.el).onclick = (e) => { const b = e.target.closest('[data-dir]'); if (b) m.close('dir:' + b.dataset.dir); };
    $('#pf-ok', m.el).onclick = () => { const n = $('#pf-new', m.el).value.trim(); if (!n) return UI.toast('フォルダの名前を入れてください', true); m.close('dir:' + n); };
    const v = await m.done;
    return v === 'dl' ? { downloadOnly: true } : typeof v === 'string' && v.startsWith('dir:') ? { saveDir: v.slice(4) } : null;
  }
  function finished(saved) {
    const where = saved ? `<p class="notice ok small">${icon('folder')}<span>保存先の「${esc(saved.path)}」に置きました。${saved.conflict ? '<br><b>同じ名前のファイルが先にあったので、上書きせずに別の名前で置きました。</b>' : ''}</span></p>` : '<p class="small muted">保存先には置いていません。下のボタンから、ファイルを受け取ってください。</p>';
    const m = UI.modal('できあがり！', `<div class="cele"><div class="cele-art" id="cele-art">${mascot('piyo', 'cheer')}${mascot('moko', 'cheer')}</div><p>おつかれさまでした。ひな形に、そのまま記入しました。</p>${where}
      <div class="stack"><a class="btn btn-primary btn-lg btn-block" href="/api/documents/${d.id}/file" download>${icon('file')}${d.fileKind === 'xlsx' ? 'Excel' : 'Word'}で受け取る</a><button class="btn btn-block" data-close>とじる</button></div></div>`);
    confetti($('#cele-art', m.el), 24);
  }

  const ac = new AbortController();     // view は使い回すので、画面を出るときに外す（前にひらいた書類の聞き耳が残ると、押したことが 2 回分になる）
  view.addEventListener('input', (e) => { if (e.target.closest('[data-f], #memo')) mark(); }, { signal: ac.signal });
  view.addEventListener('click', async (e) => {
    const seg = e.target.closest('.seg [data-c]');
    if (seg && editable()) { const box = seg.closest('.seg'); const on = box.dataset.val === seg.dataset.c; box.dataset.val = on ? '' : seg.dataset.c; $$('button', box).forEach((b) => b.classList.toggle('on', !on && b === seg)); return mark(); }
    const ok = e.target.closest('[data-ok]');
    if (ok) { d.vals = collect(); d.memo = memoVal(); d.flags = d.flags.map((x) => (x.key === ok.dataset.ok && x.phrase === ok.dataset.phrase ? { ...x, resolved: true } : x)); mark(); const y = window.scrollY; draw(); window.scrollTo(0, y); $('#ss', view).textContent = 'まだ保存していません'; return; }
    const a = e.target.closest('[data-act]'); if (a) return act(a.dataset.act, a);
    if (e.target.closest('#draft')) return runDraft(e.target.closest('#draft'));
    if (e.target.closest('#del')) { if (await UI.confirm('この書類を消しますか？', '消すと、元にもどせません。', '消す', true)) { try { await api(`/documents/${d.id}`, { method: 'DELETE' }); dirty = false; UI.toast('消しました'); go('/docs', { force: true }); } catch (er) { UI.error(er); } } }
  }, { signal: ac.signal });
  async function runDraft(btn) {
    const memo = memoVal().trim(); if (memo.length < 5) { $('#memo', view).focus(); return UI.toast('メモを書いてください（短くて大丈夫です）', true); }
    const cur = collect(); const has = textFields().some((f) => f.ai && String(cur[f.key] ?? '').trim());
    if (has && !(await UI.confirm('もう一度 整えますか？', 'AI が整える欄は、新しい文に置きかわります（自分で書いた ほかの欄は そのままです）。', '整える'))) return;
    stopVoice?.();
    if (!(await aiNotice())) return;                 // E05：はじめてのときは、AI の提供元に送られることを知らせる
    if (!(await checkBeforeSend(memo))) return;      // B04：名前と病気・住所などが いっしょにあるときは警告（止めない）
    await UI.busy(btn, async () => {
      btn.innerHTML = `<span class="typing"><span></span><span></span><span></span></span> ととのえています…`;
      let r = await api(`/documents/${d.id}/draft`, { body: { memo } });
      if (r.questions?.length) {   // D04：足りない項目だけを聞く。答えたら下書きを作る（分からないものは空のままでよい）
        const m = UI.modal('すこしだけ 教えてください', `<p class="small muted">メモから分からなかったことだけ、聞いています。分からないときは、空のままで大丈夫です。</p>
          <form id="qf">${r.questions.map((x, i) => `<div class="field"><label for="q${i}">${esc(x.question)}</label><input class="input" id="q${i}" data-q="${esc(x.key)}" maxlength="200" autocomplete="off" ${i ? '' : 'autofocus'}></div>`).join('')}
          <div class="btn-row end"><button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary btn-lg">${icon('sparkle')}これで下書きを作る</button></div></form>`, { sticky: true });
        $('#qf', m.el).onsubmit = (e) => { e.preventDefault(); m.close(JSON.stringify(Object.fromEntries($$('[data-q]', m.el).map((el) => [el.dataset.q, el.value.trim()])))); };
        const ans = await m.done; if (!ans) return;
        const answers = JSON.parse(ans);
        if (!(await checkBeforeSend(Object.values(answers).join('\n')))) return;
        r = await api(`/documents/${d.id}/draft`, { body: { memo, answers, skipQuestions: true } });
      }
      for (const k of r.soft ?? []) if (String(cur[k] ?? '').trim()) delete r.vals[k];   // 自分で入れた数字や天気は、上書きしない
      d.memo = r.memo ?? memo; d.vals = { ...cur, ...r.vals }; d.flags = [...d.flags.filter((x) => !(x.key in r.vals)), ...r.flags]; dirty = true;
      draw(); $('#ss', view).textContent = 'まだ保存していません';
      for (const k of Object.keys(r.vals)) $(`[data-f="${CSS.escape(k)}"]`, view)?.classList.add('filled-ai');
      $('[data-field]', view)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      UI.toast(r.flags.length ? `整えました。「たしかめてね」が ${r.flags.length} か所あります` : r.aiReal ? '整えました。読んで確かめてください' : '（見本の返事）整えました。読んで確かめてください');
      await save(true).catch(() => {});
    });
    if (document.contains(btn)) btn.innerHTML = `${icon('sparkle')}AI で欄を整える`;
  }
  draw();
  return () => { stopVoice?.(); ac.abort(); };
}
