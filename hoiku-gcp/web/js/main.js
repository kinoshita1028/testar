// 入口：絵の部品を読みこみ、ページの道すじを決めて、最初の画面を出す。
import { S, route, render, go, can } from './core.js';
import { orgView, loginView, firstView, mailLoginView } from './v_login.js';
import { homeView, menuView } from './v_home.js';
import { consultListView, consultNewView, consultChatView, auditListView, auditOpenView } from './v_consult.js';
import { docsListView, docNewView, docView } from './v_docs.js';
import { docSetView, docButtonView } from './v_docset.js';
import { materialsView, materialView, templatesView, templateView, peopleView, settingsView, usageView } from './v_manage.js';
import { playView } from './v_play.js';
import { connectView } from './v_connect.js';
import { accessView } from './v_access.js';
import { noticesView, linksView } from './v_portal.js';
import { shiftView } from './v_shift.js';
import { staffView } from './v_staff.js';
import { payrollView, statusView } from './v_payroll.js';
import { setupView, withSetup } from './v_setup.js';

const need = (ok, view) => async (p, el) => (ok() ? view(p, el) : go('/', { replace: true }));
const notStaff = () => S.me.role !== 'staff';
const hq = () => S.me.role === 'hq';

import { books, operationsView } from './v_operations.js';
import { labView } from './v_lab.js';
import { demoView } from './try-demo.js';
for (const [kind,[title]] of Object.entries(books)) route('/'+kind,need(()=>can(kind)&&!S.me.isShared,(_p,view)=>operationsView(kind,view)),{title});
route('/lab', need(()=>!!S.lab,labView), { title:'AI接続テスト' });
route('/demo', demoView, { public: true });
route('/login', orgView, { public: true });
route('/login/mail', mailLoginView, { public: true });
route('/o/:code', loginView, { public: true });
route('/play', playView, { public: true });
route('/play/:game', playView, { public: true });
route('/first', firstView, { bare: true });
route('/', withSetup(homeView), { title: '' });   // 代表管理者の はじめてのログインは、はじめの設定へ案内する
route('/menu', menuView, { title: 'メニュー' });
route('/consult', consultListView, { title: 'AIに相談' });
route('/consult/new', consultNewView, { title: 'AIに相談' });
route('/consult/:id', consultChatView, { title: 'AIに相談' });
route('/docs', docsListView, { title: '書類' });
route('/docs/new', docNewView, { title: '書類をつくる' });
route('/docs/:id', docView, { title: '書類' });
route('/docset', need(hq, docSetView), { title: '書類ボタンの設定' });
route('/docset/b/:id', need(hq, docButtonView), { title: '書類ボタンの設定' });
route('/materials', materialsView, { title: '資料' });
route('/materials/:id', materialView, { title: '資料' });
route('/connect', need(() => notStaff() && can('connect'), connectView), { title: 'ドライブ連携' });
route('/templates', need(() => notStaff() && can('templates'), templatesView), { title: '書式' });
route('/templates/:id', need(notStaff, templateView), { title: '書式' });
route('/people', need(() => notStaff() && can('people'), peopleView), { title: '園・クラス・職員' });
route('/settings', settingsView, { title: '設定' });
route('/usage', need(hq, usageView), { title: '利用のようす' });
route('/access', need(() => can('features'), accessView), { title: '機能と権限' });
route('/notices', need(() => S.me.role === 'director' || can('notices_edit'), noticesView), { title: 'お知らせ・必須タスク' });
route('/links', need(() => can('links_edit'), linksView), { title: '外部リンク' });
route('/shift', need(() => can('shift_view'), shiftView), { title: 'シフト' });
route('/staff', need(() => can('labor'), staffView), { title: '職員台帳' });
route('/payroll', need(() => can('payroll') && !S.me.isShared, payrollView), { title: '給与の目安' });
route('/status', need(() => can('org_status'), statusView), { title: '各園の状況' });
route('/setup', need(() => can('setup'), setupView), { title: 'はじめの設定' });
route('/audit', need(() => S.me.canAudit, auditListView), { title: '相談履歴' });
route('/audit/:id', need(() => S.me.canAudit, auditOpenView), { title: '相談履歴' });

async function boot() {
  try { const r = await fetch('/assets/sprite.svg'); document.getElementById('sprite').outerHTML = (await r.text()).replace('<svg', '<svg id="hoiku-sprite" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"'); }
  catch { /* 絵が出なくても、仕事はできる */ }
  const h = new Date().getHours(); document.documentElement.dataset.daypart = h < 11 ? 'morning' : h < 17 ? 'day' : 'evening';
  await render();
}
boot();
