import { S, $, $$, api, addEntry, esc, go, can, UI } from './core.js';
import { myNurseries, trialNote } from './v_shift.js';

export const books = {
  contracts: ['雇用契約', '入職・更新・退職と誓約書の期限', 'doc'],
  inspection: ['監査対応', '必要書類と確認項目の進み具合', 'shield'],
  allowance: ['処遇改善・加算', '基準と配分予定額を照合', 'chart'],
};
for (const [key, [title, sub, icon]] of Object.entries(books))
  addEntry({ key, feature: key, title, sub, icon, color: 'teal', path: '/' + key, when: () => !S.me.isShared });
const yen = (n) => Number(n).toLocaleString('ja-JP') + '円';
const options = (items, value) =>
  items
    .map((x) => `<option value="${esc(x.id)}" ${value === x.id ? 'selected' : ''}>${esc(x.name)}</option>`)
    .join('');
const choices = (list, value) =>
  options(
    list.map((id) => ({ id, name: id })),
    value,
  );
export async function operationsView(kind, view) {
  const ns = await myNurseries(),
    [title, sub] = books[kind],
    isC = kind === 'contracts',
    isI = kind === 'inspection';
  if (!ns.length) {
    view.innerHTML = UI.empty('園が未登録です', '園・クラス・職員で園を登録してください。');
    return;
  }
  const n = ns.find((x) => x.id === new URLSearchParams(location.search).get('n')) || ns[0];
  const path = '/operations/' + kind + '/' + n.id;
  let { rows, states, staff, version, docs } = await api(path);
  const closed = (r) => r.status === states.at(-1),
    late = (r) => !closed(r) && r.due < S.today;
  const summary = (r) =>
    isC
      ? `${esc(r.person)}　${esc(r.action)}　${esc(r.start)} 〜 ${esc(r.end || '無期')}`
      : isI
        ? `確認 ${r.done.length} / ${r.checks.length} 件`
        : `${esc(r.municipality)}　試算 ${yen(r.total)}　差額 ${yen(r.balance)}`;
  view.innerHTML = `<div class="ops"><div class="btn-row">${Object.entries(books)
    .filter(([k]) => can(k))
    .map(
      ([k, [name]]) =>
        `<button class="btn btn-sm ${k === kind ? 'btn-primary' : ''}" data-book="${k}">${name}</button>`,
    )
    .join('')}</div>
    <div class="card"><h2>${title}</h2><p>${sub}。園ごとに管理します。</p>
    <div class="btn-row"><select class="input" aria-label="園" id="op-n">${options(ns, n.id)}</select><button class="btn btn-primary" id="op-add">＋ 新しく登録</button>
    <a class="btn" href="/api${path}/excel" download>Excelで出す</a>${can('docs') ? '<button class="btn" id="op-doc">書類をつくる</button>' : ''}</div>
    <p class="small" id="op-count"></p><div class="btn-row"><input class="input" type="search" id="op-q" aria-label="台帳を検索" placeholder="件名・担当者などで探す">
    <select class="input" id="op-filter" aria-label="進み具合"><option value="">すべて</option>${choices(['期限超過', ...states])}</select></div></div>
    <div id="op-rows" class="list"></div>${trialNote(S.storage.trial)}<p class="tiny">保存ごとに法人の保存先に新しい版を作ります。以前の版は残ります。</p></div>`;
  const switchTo = (k) => go('/' + k + '?n=' + $('#op-n', view).value);
  for (const e of $$('[data-book]', view)) e.onclick = () => switchTo(e.dataset.book);
  $('#op-n', view).onchange = () => switchTo(kind);
  $('#op-doc', view)?.addEventListener('click', () => go('/docs/new'));
  function draw() {
    const q = $('#op-q', view).value.trim(),
      filter = $('#op-filter', view).value;
    $('#op-count', view).textContent =
      `全${rows.length}件　${states.at(-1)} ${rows.filter(closed).length}件　期限超過 ${rows.filter(late).length}件`;
    const visible = rows.filter(
      (r) =>
        (!filter || (filter === '期限超過' ? late(r) : r.status === filter)) &&
        Object.values(r).join(' ').includes(q),
    );
    const list = $('#op-rows', view);
    list.innerHTML =
      visible
        .map(
          (
            r,
          ) => `<div class="item"><button class="op-row" data-row="${esc(r.id)}"><b>${esc(r.title)}</b><span>${summary(r)}</span>
      <span class="${late(r) ? 'warn-text' : ''}">${esc(r.status)}・${esc(r.owner)}　${late(r) ? '期限超過' : '期限'} ${esc(r.due)}</span>
      ${r.checker ? `<small>${esc(r.checker)}　${esc(r.checked)} 確認</small>` : ''}</button>
      ${r.docId && can('docs') ? `<button class="btn btn-sm" data-doc="${esc(r.docId)}">関連書類</button>` : ''}</div>`,
        )
        .join('') ||
      UI.empty(
        rows.length ? '該当する項目がありません' : 'まだ登録がありません',
        rows.length ? '検索条件を変更してください。' : '「新しく登録」から始めてください。',
      );
    for (const b of $$('[data-row]', list)) b.onclick = () => edit(rows.find((r) => r.id === b.dataset.row));
    for (const b of $$('[data-doc]', list)) b.onclick = () => go('/docs/' + b.dataset.doc);
  }
  $('#op-filter', view).onchange = $('#op-q', view).oninput = draw;
  $('#op-add', view).onclick = () => edit({});
  function edit(r) {
    if (isC && !staff.length && !r.id) {
      UI.toast('先に職員台帳にこの園の職員を登録してください。');
      return;
    }
    const input = (name, label, type = 'text', value = r[name] ?? '', attrs = 'required') =>
      `<label class="field">${label}<input class="input" name="${name}" type="${type}" value="${esc(value)}" ${attrs} ${type === 'number' ? 'min="0" step="' + (name === 'rate' ? '0.01' : '1') + '"' : ''}></label>`;
    const select = (name, label, opts) =>
      `<label class="field">${label}<select class="input" name="${name}">${opts}</select></label>`;
    const fields = isC
      ? `${select(
          'staffId',
          '職員',
          options(
            staff.map((x) => ({ ...x, name: x.name + ' ' + x.no })),
            r.staffId,
          ),
        )}
      ${select('action', '手続き', choices(['入職', '更新', '退職', '誓約書', 'その他'], r.action))}
      ${input('start', '契約開始', 'date', r.start || S.today)}${input('end', '契約終了（無期は空欄）', 'date', r.end, '')}`
      : isI
        ? `<label class="field op-wide">確認項目（1行に1件）<textarea class="input" name="checks" rows="4" required>${esc((r.checks || ['必要書類の準備', '記載内容の照合', '提出前の確認']).join('\n'))}</textarea></label><div id="op-checks" class="op-wide"></div>`
        : `<div class="op-wide"><p>試算のための簡易式です。制度の適用可否は自治体の最新要項で確認してください。</p>
      <details><summary>Excel・CSVから数値を取り込む</summary><p>列名は「基準額」「対象人数」「加算率」「配分予定額」です。加算率は5%の場合、数値の5を入力します。</p><p><a href="/allowance-example.csv" download>入力例のCSVをダウンロード</a></p><input class="input" type="file" accept=".xlsx,.csv" id="op-file"><div id="op-preview"></div></details></div>
      ${input('municipality', '自治体')}${input('basis', '根拠資料・ページ')}${input('updated', '基準改定日', 'date')}${input('unit', '基準額（円）', 'number')}${input('count', '対象人数', 'number')}${input('rate', '加算率（％）', 'number')}${input('planned', '配分予定額（円）', 'number')}<output id="op-sum" class="op-wide" aria-live="polite"></output>`;
    const m = UI.modal(
      title + '　' + n.name,
      `<form id="ops-form"><div class="op-grid">${input('title', '件名')}${input('owner', '担当者', 'text', r.owner || S.me.name)}
      ${input('due', isC ? '手続き期限' : '期限', 'date')}${select('status', '進み具合', choices(states, r.status))}${fields}
      ${can('docs') ? select('docId', '関連書類（任意）', options([{ id: '', name: '選択なし' }, ...docs.map((x) => ({ id: x.id, name: x.title }))], r.docId)) : ''}
      <label class="field op-wide">メモ・差額の理由<textarea class="input" name="note" maxlength="1200">${esc(r.note)}</textarea></label>
      <label class="op-wide" id="op-confirm"><input type="checkbox" name="confirmed"> 内容と根拠を確認しました</label></div>
      <div class="btn-row end">${r.id ? '<button type="button" class="btn btn-danger" id="op-remove">台帳から外す</button>' : ''}<button type="button" class="btn" data-close>やめる</button><button class="btn btn-primary">保存する</button></div></form>`,
      { sticky: true, wide: true },
    );
    const form = $('#ops-form', m.el),
      f = form.elements,
      pending = new Set(r.done || []);
    function update() {
      $('#op-confirm', form).hidden = f.status.value !== states.at(-1);
      if (isI) {
        $('#op-checks', form).innerHTML = f.checks.value
          .split('\n')
          .map((t) => t.trim())
          .filter(Boolean)
          .map(
            (t) =>
              `<label><input type="checkbox" name="done" value="${esc(t)}" ${pending.has(t) ? 'checked' : ''}> ${esc(t)}</label>`,
          )
          .join('');
      } else if (!isC) {
        const total = Math.floor(
          (Number(f.unit.value) * Number(f.count.value) * Math.round(Number(f.rate.value) * 100)) / 10000,
        );
        $('#op-sum', form).textContent =
          '基準額 × 人数 × 加算率（円未満切り捨て）　試算 ' +
          yen(total) +
          '　差額 ' +
          yen(total - Number(f.planned.value));
      }
    }
    form.oninput = (e) => {
      if (e.target.name !== 'confirmed') f.confirmed.checked = false;
      if (e.target.name === 'done') {
        if (e.target.checked) pending.add(e.target.value);
        else pending.delete(e.target.value);
        return;
      }
      update();
    };
    update();
    const file = $('#op-file', form);
    if (file)
      file.onchange = async () => {
        const box = $('#op-preview', form);
        box.textContent = '';
        if (!file.files[0]) return;
        const data = new FormData();
        data.append('file', file.files[0]);
        try {
          const { options: items } = await api(path + '/import', { form: data });
          box.innerHTML = items
            .map(
              (x, i) =>
                `<button type="button" class="btn btn-sm" data-ix="${i}">${esc(x.title)}　試算 ${yen(x.total)} を反映</button>`,
            )
            .join('');
          for (const el of $$('[data-ix]', box))
            el.onclick = () => {
              const x = items[el.dataset.ix];
              for (const k of ['unit', 'count', 'rate', 'planned']) f[k].value = x[k];
              if (!f.title.value) f.title.value = x.title;
              f.confirmed.checked = false;
              update();
            };
        } catch (e) {
          box.textContent = e.message;
        }
      };
    async function save(changes) {
      const next = await api(path, { method: 'PUT', body: { ...changes, id: r.id, version } });
      rows = next.rows;
      version = next.version;
      m.close();
      draw();
      UI.toast('台帳を更新しました');
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      const data = new FormData(form);
      UI.busy(e.submitter, () =>
        save({ ...Object.fromEntries(data), confirmed: f.confirmed.checked, done: data.getAll('done') }),
      );
    };
    $('#op-remove', form)?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      if (await UI.confirm('台帳から外しますか？', '以前の版と関連書類は残ります。', '外す', true))
        UI.busy(b, () => save({ remove: true }));
    });
  }
  draw();
}
