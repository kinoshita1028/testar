// 入口：絵の部品を読みこみ、ページの道すじを決めて、最初の画面を出す。
import { S, route, render, go } from './core.js';
import { orgView, loginView, firstView } from './v_login.js';
import { homeView, menuView } from './v_home.js';
import { consultListView, consultNewView, consultChatView, auditListView, auditOpenView } from './v_consult.js';
import { docsListView, docNewView, docView } from './v_docs.js';
import { materialsView, materialView, templatesView, templateView, peopleView, settingsView, usageView } from './v_manage.js';
import { playView } from './v_play.js';
import { connectView } from './v_connect.js';

const need = (ok, view) => async (p, el) => (ok() ? view(p, el) : go('/', { replace: true }));
const notStaff = () => S.me.role !== 'staff';
const hq = () => S.me.role === 'hq';

route('/login', orgView, { public: true });
route('/o/:code', loginView, { public: true });
route('/play', playView, { public: true });
route('/play/:game', playView, { public: true });
route('/first', firstView, { bare: true });
route('/', homeView, { title: '' });
route('/menu', menuView, { title: 'メニュー' });
route('/consult', consultListView, { title: 'AIに相談' });
route('/consult/new', consultNewView, { title: 'AIに相談' });
route('/consult/:id', consultChatView, { title: 'AIに相談' });
route('/docs', docsListView, { title: '書類' });
route('/docs/new', docNewView, { title: '書類をつくる' });
route('/docs/:id', docView, { title: '書類' });
route('/materials', materialsView, { title: '資料' });
route('/materials/:id', materialView, { title: '資料' });
route('/connect', need(notStaff, connectView), { title: 'ドライブ連携' });
route('/templates', need(notStaff, templatesView), { title: '書式' });
route('/templates/:id', need(notStaff, templateView), { title: '書式' });
route('/people', need(notStaff, peopleView), { title: '園・クラス・職員' });
route('/settings', settingsView, { title: '設定' });
route('/usage', need(hq, usageView), { title: '利用のようす' });
route('/audit', need(() => S.me.canAudit, auditListView), { title: '相談履歴' });
route('/audit/:id', need(() => S.me.canAudit, auditOpenView), { title: '相談履歴' });

async function boot() {
  try { const r = await fetch('/assets/sprite.svg'); document.getElementById('sprite').outerHTML = (await r.text()).replace('<svg', '<svg id="hoiku-sprite" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"'); }
  catch { /* 絵が出なくても、仕事はできる */ }
  const h = new Date().getHours(); document.documentElement.dataset.daypart = h < 11 ? 'morning' : h < 17 ? 'day' : 'evening';
  await render();
}
boot();
