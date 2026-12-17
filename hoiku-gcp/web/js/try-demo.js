// この作業環境の試用画面のみ。公開済みの架空アカウントで通常のログイン手順を通す。
import { $, api, go, loadMe } from './core.js';
const accounts = [
  ['staff1', '職員', 'AI相談・保育日誌・あそびば'],
  ['encho', '園長', '園の資料・シフト・給与の目安'],
  ['shunin1', '主任', '書類の確認・クラスと職員'],
  ['honbu', '本部', '各園の状況・職員台帳・書式'],
];
export async function demoView(_p, app) {
  if (!(await api('/demo').catch(() => null))?.enabled) return go('/login', { replace: true });
  document.title = '役割を選んで体験｜ほいくAI';
  app.innerHTML = `<main class="try-demo"><header><img alt="" src="/assets/sprout.svg" width="30">ほいくAI</header>
    <img class="try-art" src="/assets/nursery.png" alt="">
    <h1>どの役割で試しますか？</h1>
    <p>役割を選ぶと、みほん福祉会のデモに入れます。<br>別の役割を試すには、右上の名前からログアウトしてください。</p>
    <div class="try-grid">${accounts.map(([id, role, work]) => `<button type="button" data-demo="${id}"><b>${role}</b><span>${work}</span></button>`).join('')}</div>
    <div role="status" id="try-state"></div>
    <p class="try-note">ホームの「AI接続テスト」で実際のAIに切り替えられます。最初の回答と画像は見本です。入力内容は試用環境に保存されます。架空の名前や資料でお試しください。</p>
    <p><a class="btn" href="/play">こもれびのもり</a> <a class="btn" href="/play/atelier">にじいろひろば</a></p><a href="/o/mihon">通常のログイン画面へ</a>
  </main>`;
  const area = $('.try-grid', app),
    status = $('#try-state', app);
  area.onclick = async (event) => {
    const button = event.target.closest('button[data-demo]');
    if (!button || button.disabled) return;
    const chosen = accounts.find((a) => a[0] === button.dataset.demo);
    if (!chosen) return;
    const toggle = (busy) => area.querySelectorAll('button').forEach((b) => (b.disabled = busy));
    toggle(true);
    status.textContent = chosen[1] + 'のホームを開いています…';
    try {
      const demo = await api('/org/mihon');
      if (!demo.aiSample || demo.aiReal || demo.name !== 'みほん福祉会（デモ）')
        throw new Error('見本用の環境を確認できませんでした。');
      await api('/login', {
        body: { orgCode: 'mihon', loginId: chosen[0], password: 'hoiku-demo', personal: false },
      });
      if (!(await loadMe()))
        throw new Error(
          'ログイン状態を確認できません。通常のブラウザで開き、Cookieの利用を許可してからお試しください。',
        );
      await go('/', { replace: true });
    } catch (error) {
      status.textContent = error.message;
      toggle(false);
    }
  };
}
