// 書類：書式を選ぶ → メモを書く → AI が欄ごとに整える → 確かめる → 園の書式のままファイルで受け取る。
import { S, $, $$, esc, api, go, setGuard, UI, Shell, isLeader, isHq, fmtDate, fmtWhen, statusChip, icon, mascot } from './core.js';
import { confetti } from './icons.js';
import { attachVoice } from './voice.js';

const docRow = (d, who) => `<button class="item" data-id="${d.id}"><span class="ti" style="background:var(--cr-green)">${icon('doc')}</span><span class="body"><span class="t">${esc(d.title)} ${statusChip(d)}</span><span class="m">${who ? `${esc(d.writer)}${d.nursery ? '・' + esc(d.nursery) : ''}・` : ''}${esc(fmtWhen(d.updated_at))}</span></span>${icon('next')}</button>`;

export async function docsListView(_p, view) {
  const wide = isLeader() || isHq(); const scope = isHq() ? 'all' : new URLSearchParams(location.search).get('s') === 'all' && wide ? 'all' : 'mine';
  const d = await api(`/documents?scope=${scope}`);
  const waiting = d.documents.filter((x) => !x.mine && ['requested', 'recheck'].includes(x.status));
  view.innerHTML = `${isHq() ? '' : `<button class="btn btn-primary btn-lg btn-block" id="new">${icon('plus')}書類をつくる</button>`}
    ${wide && !isHq() ? `<div class="tabs" style="margin-top:18px"><button class="${scope === 'mine' ? 'on' : ''}" data-s="mine">自分の書類</button><button class="${scope === 'all' ? 'on' : ''}" data-s="all">園のみんなの書類</button></div>` : '<div style="height:18px"></div>'}
    ${scope === 'all' && waiting.length ? `<h3 class="section-title">${icon('stamp')}確認待ち<span class="badge">${waiting.length}</span></h3><div class="list">${waiting.map((x) => docRow(x, true)).join('')}</div><h3 class="section-title" style="margin-top:26px">${icon('doc')}すべて</h3>` : ''}
    ${d.documents.length ? `<div class="list">${d.documents.map((x) => docRow(x, scope === 'all')).join('')}</div>` : UI.empty('まだ書類は ありません', isHq() ? '園の人が書類を作ると、ここに出ます。' : '上のボタンから、つくってみましょう。')}`;
  $('#new')?.addEventListener('click', () => go('/docs/new'));
  $$('.tabs button', view).forEach((b) => { b.onclick = () => go(`/docs?s=${b.dataset.s}`, { replace: true }); });
  $$('.item', view).forEach((b) => { b.onclick = () => go(`/docs/${b.dataset.id}`); });
}

/** 書式・日付・クラスを選ぶ（3 つだけ。担当クラスと今日がはじめから入っている） */
export async function docNewView(_p, view) {
  if (isHq()) return go('/docs', { replace: true });
  const d = await api('/templates'); const tpls = d.templates.filter((t) => t.published);
  const pre = new URLSearchParams(location.search).get('t');
  if (!tpls.length) { view.innerHTML = UI.empty('まだ使える書式が ありません', isLeader() ? '「書式」から、園の Excel・Word の書式を登録してください。' : '園長・主任・本部の人が書式を登録すると、ここに出ます。') + (isLeader() ? `<div class="btn-row" style="justify-content:center"><button class="btn btn-primary" id="to-t">書式を登録する</button></div>` : ''); $('#to-t')?.addEventListener('click', () => go('/templates')); return; }
  const mine = S.classes.find((c) => c.mine) ?? S.classes[0];
  let tid = tpls.find((t) => t.id === pre)?.id ?? (tpls.length === 1 ? tpls[0].id : '');
  view.innerHTML = `<div class="card"><h2>${icon('edit')}どの書類を つくりますか？</h2>
    <div class="pick-list" id="tpls">${tpls.map((t) => `<button class="pick ${t.id === tid ? 'on' : ''}" data-id="${t.id}">${icon('doc')}<span><b>${esc(t.name)}</b><small>${t.kind === 'xlsx' ? 'Excel' : 'Word'}の書式${t.nursery ? '・' + esc(t.nursery) : '・法人共通'}</small></span></button>`).join('')}</div>
    <div class="row" style="margin-top:16px"><div class="field"><label for="date">日付</label><input class="input" type="date" id="date" value="${esc(S.today)}" required></div>
      <div class="field"><label for="cls">クラス</label><select class="input" id="cls"><option value="">（クラスなし）</option>${S.classes.map((c) => `<option value="${c.id}" ${c.id === mine?.id ? 'selected' : ''}>${esc(c.name)}${c.age ? `（${esc(c.age)}）` : ''}</option>`).join('')}</select></div></div>
    <button class="btn btn-primary btn-lg btn-block" id="start">${icon('next')}書きはじめる</button></div>`;
  $('#tpls').onclick = (e) => { const b = e.target.closest('.pick'); if (!b) return; tid = b.dataset.id; $$('.pick', view).forEach((x) => x.classList.toggle('on', x === b)); };
  $('#start').onclick = (e) => UI.busy(e.currentTarget, async () => {
    if (!tid) return UI.toast('書式を えらんでください', true);
    const r = await api('/documents', { body: { templateId: tid, date: $('#date').value, classId: $('#cls').value || null } });
    if (r.same?.length) {
      const m = UI.modal('同じ日の書類が あります', `<p>この日・このクラスの書類が、もう作られています。</p><div class="list">${r.same.map((s) => `<button class="item" data-close="${s.id}"><span class="body"><span class="t">${esc(s.title)}</span><span class="m">これを ひらく</span></span>${icon('next')}</button>`).join('')}</div><div class="btn-row end" style="margin-top:14px"><button class="btn btn-primary" data-close="new">新しく つくる</button></div>`);
      const v = await m.done;
      if (v && v !== 'new') { await api(`/documents/${r.id}`, { method: 'DELETE' }).catch(() => {}); return go(`/docs/${v}`, { replace: true }); }
    }
    go(`/docs/${r.id}`, { replace: true });
  });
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
    const head = `<div class="doc-head"><div><b>${esc(d.templateName)}</b><br><span class="muted small">${esc(fmtDate(d.doc_date))}${d.class_name ? '・' + esc(d.class_name) : ''}・${esc(d.writer)}</span></div>${statusChip(d)}</div>`;
    let note = '';
    if (d.status === 'returned') note = `<div class="notice warn">${icon('alert')}<div><b>${esc(d.reviewer)} さんから、差し戻しがありました。</b><br>${esc(d.review_comment)}</div></div>`;
    else if (d.status === 'confirmed') note = `<div class="notice ok">${icon('check')}<div><b>${esc(d.reviewer)} さんが確認しました。</b>${d.review_comment ? '<br>' + esc(d.review_comment) : ''}${d.mine ? '<br><span class="small">直して保存すると、もう一度 確認をお願いすることになります。</span>' : ''}</div></div>`;
    else if (d.status === 'requested' || d.status === 'recheck') note = d.mine ? `<div class="notice">${icon('stamp')}<div>園長・主任の確認を待っています。直したいときは「書き直す」を押してください。</div></div>` : '';
    const memo = d.mine ? `<div class="card input-panel"><h2>${icon('edit')}きょうのメモ</h2>
        <p class="small muted" style="margin-top:0">思いついた順に、短く書くだけで大丈夫です。AI は、ここに書いたことだけを使って欄を整えます（書いていない出来事や、子どもの言葉を足しません）。</p>
        <textarea class="input" id="memo" rows="6" placeholder="例：天気は晴れ。出席16人、欠席2人。&#10;午前は園庭でどんぐり拾い。ひろくんが「ぼうしみたい」と言っていた。&#10;給食はみんなよく食べた。午睡はよく眠れた。" ${editable() ? '' : 'disabled'}>${esc(d.memo)}</textarea>
        ${editable() ? `<div class="btn-row" style="margin-top:12px"><button class="btn btn-icon" id="mic" aria-label="声で入力" hidden>${icon('mic')}</button><button class="btn btn-primary btn-lg" id="draft" style="flex:1">${icon('sparkle')}AI で欄を整える</button></div>` : ''}</div>` : '';
    const body = `<div class="card"><h2>${icon('doc')}書類の中身</h2>
        ${autos.length ? `<details class="autos"><summary>自動で入るところ（${autos.length}）</summary><dl>${autos.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(d.auto[f.key] ?? '')}</dd></div>`).join('')}</dl></details>` : ''}
        ${open ? `<div class="notice warn small" id="flag-note">${icon('alert')}<div><b>「たしかめてね」が ${open} か所あります。</b><br>メモに書かれていない数字・名前・子どもの言葉が、文に入っているかもしれません。文を直すか、「このままでよい」を押してください。</div></div>` : ''}
        ${textFields().map(fieldHtml).join('')}</div>`;
    let review = '';
    if (d.canReview) review = `<div class="card"><h2>${icon('stamp')}確認する</h2><div class="field"><label for="rc">ひとこと <span class="hint">差し戻すときは、直してほしいところを書いてください</span></label><textarea class="input" id="rc" rows="2"></textarea></div>
        <div class="btn-row"><button class="btn btn-danger" data-act="return" style="flex:1">差し戻す</button><button class="btn btn-primary btn-lg" data-act="confirm" style="flex:2">${icon('stamp')}確認した</button></div></div>`;
    const dl = `<a class="btn ${d.status === 'draft' || d.status === 'returned' ? '' : 'btn-primary'}" id="dl" href="/api/documents/${d.id}/file" download>${icon('file')}${d.fileKind === 'xlsx' ? 'Excel' : 'Word'}で受け取る</a>`;
    let bar = '';
    if (d.mine) {
      if (['draft', 'returned'].includes(d.status)) bar = `<button class="btn" data-act="save">${icon('check')}保存</button><button class="btn" data-act="request">${icon('stamp')}確認をお願いする</button><button class="btn btn-primary" data-act="finish">${icon('check')}できあがり</button>`;
      else if (d.status === 'done') bar = `<button class="btn" data-act="save">保存</button><button class="btn" data-act="request">${icon('stamp')}確認をお願いする</button>${dl}`;
      else if (['requested', 'recheck'].includes(d.status)) bar = `<button class="btn" data-act="reopen">${icon('undo')}書き直す</button>${dl}`;
      else bar = `<button class="btn" data-act="save">保存</button>${dl}`;
    } else bar = dl;
    view.innerHTML = `${head}${note}${memo}${body}${review}
      <div class="actionbar"><span class="save-state" id="ss"></span>${bar}</div>
      ${d.mine && ['draft', 'returned', 'done'].includes(d.status) ? `<p class="entry-foot"><button class="linklike danger" id="del">${icon('trash')}この書類を消す</button></p>` : ''}`;
    stopVoice = attachVoice($('#mic', view), $('#memo', view));
    $('#dl')?.addEventListener('click', (e) => { if (dirty || d.flags.some((x) => !x.resolved)) { e.preventDefault(); UI.toast(dirty ? '先に「保存」を押してください' : '「たしかめてね」を先に片づけてください', true); } });
  }
  const mark = () => { if (!dirty) { dirty = true; const s = $('#ss', view); if (s) s.textContent = 'まだ保存していません'; } };
  setGuard(async () => { if (!dirty) return true; return UI.confirm('保存していません', '書いた内容が保存されていません。このまま はなれますか？', 'はなれる', true); });

  async function save(quiet) {
    if (!d.mine) return true;
    const r = await api(`/documents/${d.id}`, { method: 'PUT', body: { memo: memoVal(), vals: collect(), flags: d.flags, version: d.version } });
    dirty = false;
    if (r.copied) { UI.toast(r.message); await go(`/docs/${r.id}`, { replace: true, force: true }); return false; }
    d = { ...d, memo: memoVal(), vals: collect(), version: r.version, status: r.status, statusLabel: r.statusLabel, flags: r.flags, openFlags: r.flags.filter((x) => !x.resolved).length };
    if (!quiet) UI.toast('保存しました'); const s = $('#ss', view); if (s) s.textContent = '保存しました';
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
      const r = await api(`/documents/${d.id}/status`, { body });
      d = (await api(`/documents/${d.id}`)).document; draw();
      if (action === 'finish') finished();
      else UI.toast({ request: '確認をお願いしました', reopen: '書き直せるようにしました', confirm: '確認しました', return: '差し戻しました' }[action] ?? r.statusLabel);
      if (['confirm', 'return'].includes(action)) go('/docs?s=all', { force: true });
    });
  }
  function finished() {
    const m = UI.modal('できあがり！', `<div class="cele"><div class="cele-art" id="cele-art">${mascot('piyo', 'cheer')}${mascot('moko', 'cheer')}</div><p>おつかれさまでした。園の書式に、そのまま記入しました。</p>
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
    await UI.busy(btn, async () => {
      btn.innerHTML = `<span class="typing"><span></span><span></span><span></span></span> ととのえています…`;
      const r = await api(`/documents/${d.id}/draft`, { body: { memo } });
      for (const k of r.soft ?? []) if (String(cur[k] ?? '').trim()) delete r.vals[k];   // 自分で入れた数字や天気は、上書きしない
      d.memo = memo; d.vals = { ...cur, ...r.vals }; d.flags = [...d.flags.filter((x) => !(x.key in r.vals)), ...r.flags]; dirty = true;
      draw(); $('#ss', view).textContent = 'まだ保存していません';
      for (const k of Object.keys(r.vals)) $(`[data-f="${CSS.escape(k)}"]`, view)?.classList.add('filled-ai');
      $('[data-field]', view)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      UI.toast(r.flags.length ? `整えました。「たしかめてね」が ${r.flags.length} か所あります` : r.aiReal ? '整えました。読んで確かめてください' : '（見本）整えました。読んで確かめてください');
      await save(true).catch(() => {});
    });
    if (document.contains(btn)) btn.innerHTML = `${icon('sparkle')}AI で欄を整える`;
  }
  draw();
  return () => { stopVoice?.(); ac.abort(); };
}
