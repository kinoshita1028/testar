import { S, $, $$, esc, UI, api, loadMe, addEntry, go } from './core.js';

addEntry({
  key: 'lab',
  title: 'AI接続テスト',
  sub: 'OpenAI・Geminiの切り替え',
  icon: 'settings',
  color: 'teal',
  path: '/lab',
  when: () => !!S.lab,
});
const names = { openai: 'OpenAI', gemini: 'Gemini' };
export async function labView(_p, view) {
  if (!window.isSecureContext) {
    view.textContent = 'HTTPS で開いてください。';
    return;
  }
  const lab = await api('/lab');
  const active = lab.active;
  const refresh = async () => {
    if (await loadMe()) await go('/lab', { replace: true });
  };
  view.innerHTML = `<div class="lab-panel"><div class="card"><h2>今使うAI　${names[active] || '見本の返事'}</h2>
    <p>テスト用の架空のデータだけでお試しください。接続後は、このログインで扱う相談、参照資料、添付や書類のメモが選んだ提供元に送られ、利用料がかかります。</p>
    <p>キーは試用サーバーのメモリ内で最長30分間使えます。ログアウト・再起動で消えます。相談履歴と書類は試用環境に残ります。</p>
    <div class="btn-row"><button class="btn" data-switch="" ${!active ? 'disabled' : ''}>見本に戻す</button><button class="btn btn-primary" data-home>ホームで試す</button></div></div>
    ${Object.entries(names)
      .map(([id, name]) => {
        const item = lab.clients.find((x) => x.provider === id);
        return `<section class="card" data-id="${id}"><h2>${name} ${active === id ? '・使用中' : ''}</h2>
      ${
        item
          ? `<p>${esc(item.model)}　${new Date(item.expires).toLocaleTimeString('ja-JP')}まで<br>画像用　${esc(item.image || '未設定')}</p>
      <div class="btn-row"><button class="btn btn-primary" data-switch="${id}" ${active === id ? 'disabled' : ''}>${name}に切り替える</button><button class="btn" data-erase="${id}">キーを消す</button></div>`
          : ''
      }
      <details ${item ? '' : 'open'}><summary>${item ? '設定を変更' : '接続する'}</summary>
      <form autocomplete="off"><label class="field">テスト用APIキー<input class="input" type="password" autocomplete="new-password" required maxlength="512" data-key></label>
      <button type="button" class="btn" data-list>モデル一覧を取得</button>
      <label class="field">相談・書類用モデルID<input class="input" required list="models-${id}" name="model" placeholder="一覧から選ぶか、直接入力"></label>
      <label class="field">画像生成用モデルID（任意）<input class="input" list="models-${id}" name="image" placeholder="画像を試す場合のみ"></label>
      <datalist id="models-${id}"></datalist>
      <p class="small">接続テストでは固定の短い文を2回送信します。画像生成は個別にお試しください。</p>
      <button class="btn btn-primary">接続をテストして使う（有料）</button><p role="status"></p></form></details></section>`;
      })
      .join('')}</div>`;
  $('[data-home]', view).onclick = () => go('/');
  for (const button of $$('[data-switch],[data-erase]', view))
    button.onclick = () =>
      UI.busy(button, async () => {
        await api('/lab/' + (button.hasAttribute('data-erase') ? 'erase' : 'switch'), {
          body: { provider: button.dataset.erase ?? button.dataset.switch },
        });
        await refresh();
      });
  for (const card of $$('[data-id]', view)) {
    const provider = card.dataset.id,
      form = $('form', card),
      status = $('[role=status]', card),
      key = $('[data-key]', card);
    const list = $('[data-list]', card);
    list.onclick = () =>
      UI.busy(list, async () => {
        status.textContent = 'モデルを確認中…';
        try {
          const { models } = await api('/lab/models', { body: { provider, key: key.value } });
          $('datalist', card).innerHTML = models.map((m) => `<option value="${esc(m)}"></option>`).join('');
          status.textContent = models.length + '件取得しました。用途に合ったモデルを選んでください。';
          form.elements.model.focus();
        } catch (e) {
          status.textContent = e.message;
        }
      });
    form.onsubmit = (e) => {
      e.preventDefault();
      UI.busy(e.submitter, async () => {
        status.textContent = '相談と書類の応答を確認中…';
        try {
          const req = api('/lab/test', {
            body: { provider, key: key.value, ...Object.fromEntries(new FormData(form)) },
          });
          key.value = '';
          await req;
          await refresh();
          UI.toast('相談と書類用JSONの応答を確認しました');
        } catch (e) {
          status.textContent = e.message;
        }
      });
    };
  }
}
