/**
 * ほいくAI — 入口（Webアプリの表示・画面からの呼び出し・スプレッドシートのメニュー）
 */

/** Webアプリを開いたとき */
function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    Db.reset(); Auth.reset(); Settings.reset();
    if (p.page === 'print') return Print.page(p);
    return Page.app();
  } catch (err) {
    return Page.error(err);
  }
}

/**
 * 画面からの呼び出しはすべてここを通ります（権限の確認と、エラーのそろえ方を一か所に）
 * 返り値は JSON 文字列：{ ok: true, data } または { ok: false, error, code }
 */
function api(action, payload) {
  var started = Date.now();
  try {
    Db.reset(); Auth.reset(); Settings.reset();
    payload = payload || {};
    if (action === 'register.request') return ok_(Master.requestAccess(payload));
    if (action === 'register.facilities') return ok_(Page.publicFacilities());
    var ctx = Auth.context();
    var h = Handlers_()[action];
    if (!h) throw new AppError('この操作は見つかりませんでした（' + action + '）。アプリを開き直してください。');
    return ok_(h(payload, ctx));
  } catch (e) {
    var isApp = e instanceof AppError || e.name === 'AppError';
    if (!isApp) console.error(action + ': ' + (e && e.stack || e));
    return JSON.stringify({
      ok: false, code: isApp ? e.code : 'ERROR',
      error: isApp ? e.message : '思わぬエラーが起きました。少し待ってからもう一度お試しください。（' + (e && e.message || e) + '）'
    });
  } finally {
    if (Date.now() - started > 20000) console.warn('slow api ' + action + ' ' + (Date.now() - started) + 'ms');
  }
}

function ok_(data) {
  return JSON.stringify({ ok: true, data: data === undefined ? null : data });
}

function Handlers_() {
  return {
    'boot': function (p, ctx) { return Page.boot(ctx); },
    'home.counts': function (p, ctx) { return Records.counts(ctx); },
    'prefs.save': Master.savePrefs,

    'records.list': Records.list,
    'records.get': Records.get,
    'records.save': Records.save,
    'records.status': Records.setStatus,
    'records.delete': Records.remove,
    'records.review': Records.review,
    'records.refs': Records.suggestRefs,
    'records.doc': Exporter.toDoc,
    'records.pdf': Exporter.toPdf,

    'ai.draft': Generate.draft,
    'ai.refine': Generate.refine,
    'ai.transcribe': Generate.transcribe,
    'ai.extract': Generate.extract,

    'consult.list': Consult.list,
    'consult.get': Consult.get,
    'consult.send': Consult.send,
    'consult.rename': Consult.rename,
    'consult.delete': Consult.remove,

    'templates.list': Templates.list,
    'templates.get': Templates.get,
    'templates.save': Templates.save,
    'templates.default': Templates.setDefault,
    'templates.duplicate': Templates.duplicate,
    'templates.delete': Templates.remove,
    'templates.boxes': Templates.saveBoxes,
    'templates.bg.save': Templates.saveBackground,
    'templates.bg': Templates.background,
    'templates.ai': Templates.aiPropose,

    'materials.list': Materials.list,
    'materials.get': Materials.get,
    'materials.save': Materials.save,
    'materials.delete': Materials.remove,

    'master.load': Master.load,
    'master.facility': Master.saveFacility,
    'master.class': Master.saveClass,
    'master.child': Master.saveChild,
    'master.user': Master.saveUser,
    'master.delete': Master.remove,
    'master.ai': Master.aiImport,
    'master.bulk': Master.bulkSave,

    'history.list': Restore.list,
    'history.restore': Restore.apply,
    'trash.list': Restore.trash,
    'trash.restore': Restore.undelete,

    'audit.search': Audit.search,
    'audit.detail': Audit.detail,
    'audit.export': Audit.exportSheet,

    'dash.overview': Dashboard.overview,
    'dash.incidents': Dashboard.incidents,
    'dash.analyze': Dashboard.analyze,

    'settings.get': AppSettings.get,
    'settings.save': AppSettings.save,
    'settings.key': AppSettings.setKey,
    'settings.test': AppSettings.test
  };
}

/** 画面の組み立て */
var Page = (function () {
  function url() {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  }

  function output(t, title) {
    return t.evaluate()
      .setTitle(title || APP_NAME)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  function publicFacilities() {
    return Db.all('facilities').filter(function (f) { return !f.deleted && f.active !== false; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); })
      .map(function (f) { return { id: f.id, name: f.name }; });
  }

  /** 画面を開いたときに最初に渡す情報 */
  function boot(ctx) {
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted && ctx.facilities.indexOf(f.id) >= 0; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
    var fids = facs.map(function (f) { return f.id; });
    var classes = Db.all('classes').filter(function (c) { return !c.deleted && c.active !== false && fids.indexOf(c.facilityId) >= 0; })
      .sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
    var docTypes = {};
    Object.keys(DOC_TYPES).forEach(function (k) {
      var d = DOC_TYPES[k];
      docTypes[k] = { label: d.label, perClass: d.perClass, dateKey: d.dateKey, printStyle: d.printStyle, fields: d.fields };
    });
    var s = Settings.all();
    return {
      state: 'ok',
      app: { name: APP_NAME, version: APP_VERSION, url: url(), corpName: s.corpName || '' },
      user: {
        email: ctx.email, name: ctx.name, role: ctx.role, roleLabel: ctx.roleLabel, facilityId: ctx.facilityId,
        classIds: ctx.classIds, facilities: ctx.facilities, auditor: ctx.auditor, can: ctx.can, prefs: ctx.prefs
      },
      facilities: facs.map(function (f) { return { id: f.id, name: f.name, kind: f.kind, director: f.director, tel: f.tel, address: f.address }; }),
      classes: classes.map(function (c) { return { id: c.id, facilityId: c.facilityId, name: c.name, age: c.age, count: c.count }; }),
      templates: Templates.visible(ctx).map(function (t) { return Templates.withDefaults(t); }),
      builtins: Object.keys(DOC_TYPES).map(function (k) { return Templates.builtin(k); }),
      docTypes: docTypes,
      roles: ROLE_DEFS,
      statuses: STATUS_DEFS,
      materialCategories: Materials.CATEGORIES,
      papers: PAPERS,
      settings: {
        aiReady: Ai.hasKey(), useAudioAI: Settings.bool('useAudioAI'), maskNames: Settings.bool('maskNames'),
        consultNotice: s.consultNotice || ''
      },
      counts: Records.counts(ctx),
      setup: ctx.role === 'admin' ? AppSettings.checklist() : null,
      today: U.today()
    };
  }

  function app() {
    var data;
    try {
      data = boot(Auth.context());
    } catch (e) {
      var code = e && e.code;
      if (code === 'NOT_REGISTERED' || code === 'PENDING' || code === 'STOPPED') {
        data = { state: 'register', code: code, message: e.message, email: Auth.email(), facilities: safe(publicFacilities, []), app: { name: APP_NAME, url: url() } };
      } else if (code === 'NO_LOGIN') {
        data = { state: 'nologin', message: e.message, app: { name: APP_NAME, url: url() } };
      } else if (code === 'NO_DB') {
        data = { state: 'setup', message: e.message, app: { name: APP_NAME, url: url() } };
      } else {
        throw e;
      }
    }
    var t = HtmlService.createTemplateFromFile('index');
    t.bootJson = U.safeJsonForHtml(data);
    return output(t);
  }

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  function error(err) {
    var msg = err && err.message ? err.message : String(err);
    console.error(err && err.stack || err);
    var html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<div style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:24px;line-height:1.8">' +
      '<h2 style="font-size:20px">開けませんでした</h2><p>' + String(msg).replace(/[<>&]/g, '') + '</p>' +
      '<p style="color:#666;font-size:14px">しばらくしてから開き直してください。続くときは管理者にこの画面をお知らせください。</p></div>';
    return HtmlService.createHtmlOutput(html).setTitle(APP_NAME).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  return { app: app, boot: boot, error: error, output: output, url: url, publicFacilities: publicFacilities };
})();

/** 印刷画面 */
var Print = {
  page: function (p) {
    var ctx = Auth.context();
    var data = { mode: p.mode || 'sheet', url: Page.url(), papers: PAPERS };
    if (p.id) {
      var rec = Records.get({ id: p.id }, ctx);
      data.record = rec;
      data.facility = Db.get('facilities', rec.facilityId) || {};
      data.className = Records.className(rec.classId);
      data.printStyle = (DOC_TYPES[rec.docType] || {}).printStyle || 'form';
      data.docLabel = (DOC_TYPES[rec.docType] || {}).label;
      data.template = rec.template;
      data.canSaveBoxes = !rec.template.builtin && (rec.template.facilityId === 'ALL' ? ctx.can.manageCorp : ctx.can.manageTemplates);
      Logs.op(ctx, '印刷画面を開く', rec.id, rec.title + '（' + data.mode + '）', rec.facilityId);
    } else if (p.template) {
      var tpl = Templates.get({ id: p.template }, ctx);
      data.template = tpl;
      data.mode = 'test';
      data.facility = Db.get('facilities', tpl.facilityId) || {};
      data.canSaveBoxes = !!tpl.canEdit;
    } else {
      throw new AppError('印刷するものが指定されていません。');
    }
    var t = HtmlService.createTemplateFromFile('print');
    t.dataJson = U.safeJsonForHtml(data);
    return Page.output(t, '印刷 - ' + APP_NAME);
  }
};

/** 管理者の設定 */
var AppSettings = (function () {
  function get(p, ctx) {
    Auth.assert(ctx.can.settings, '設定を変えられるのは管理者です。');
    var s = Settings.all();
    var key = Props.get('OPENAI_API_KEY') || '';
    var out = { values: {}, defs: SETTING_DEFS, apiKey: key ? '設定済み（…' + key.slice(-4) + '）' : '', dbUrl: '', folderUrl: '', appUrl: Page.url() };
    SETTING_DEFS.forEach(function (d) { out.values[d[0]] = s[d[0]]; });
    try { out.dbUrl = Db.ss().getUrl(); } catch (e) { /* なし */ }
    try { out.folderUrl = Folders.root().getUrl(); } catch (e2) { /* なし */ }
    out.checklist = checklist();
    return out;
  }

  function save(p, ctx) {
    Auth.assert(ctx.can.settings, '設定を変えられるのは管理者です。');
    var before = {}, after = {};
    SETTING_DEFS.forEach(function (d) {
      if (p.values && p.values[d[0]] !== undefined && U.str(p.values[d[0]]) !== U.str(Settings.get(d[0]))) {
        before[d[0]] = Settings.get(d[0]);
        after[d[0]] = U.str(p.values[d[0]]);
        Settings.set(d[0], p.values[d[0]]);
      }
    });
    if (Object.keys(after).length) Logs.op(ctx, '設定を変更', '設定', JSON.stringify({ before: before, after: after }));
    return get(p, ctx);
  }

  function setKey(p, ctx) {
    Auth.assert(ctx.can.settings, 'APIキーを設定できるのは管理者です。');
    var key = U.str(p.key).trim();
    if (!key) {
      Props.del('OPENAI_API_KEY');
      Logs.op(ctx, 'APIキーを削除', '設定', '');
      return get(p, ctx);
    }
    if (!/^sk-[A-Za-z0-9_\-]{10,}$/.test(key)) throw new AppError('APIキーの形が正しくないようです（sk- で始まる文字列です）。');
    Props.set('OPENAI_API_KEY', key);
    Logs.op(ctx, 'APIキーを設定', '設定', '末尾 ' + key.slice(-4));
    return get(p, ctx);
  }

  function test(p, ctx) {
    Auth.assert(ctx.can.settings);
    var res = Ai.chat([{ role: 'user', content: '「接続できました」とだけ返してください。' }], { maxTokens: 400 });
    Logs.ai(ctx, { feature: '接続テスト', instruction: '接続テスト', input: '', output: res.text, model: res.model, tokens: res.tokens });
    return { text: res.text, model: res.model };
  }

  /** 導入の進み具合 */
  function checklist() {
    var facs = Db.all('facilities').filter(function (f) { return !f.deleted; });
    var users = Db.all('users').filter(function (u) { return !u.deleted; });
    return [
      { key: 'key', label: 'AIのAPIキーを登録する', done: Ai.hasKey(), route: '/settings' },
      { key: 'facility', label: '園を登録する', done: facs.length > 0, route: '/master/facilities' },
      { key: 'class', label: 'クラスを登録する', done: Db.all('classes').filter(function (c) { return !c.deleted; }).length > 0, route: '/master/classes' },
      { key: 'users', label: '職員を登録する（園長・主任・保育者）', done: users.length > 1, route: '/master/users' },
      { key: 'template', label: '書式を確認する（今の用紙に合わせる）', done: Db.all('templates').filter(function (t) { return !t.deleted && t.facilityId !== 'ALL'; }).length > 0, route: '/templates' },
      { key: 'auditor', label: '利用記録を確認する人を指名する', done: users.some(function (u) { return u.auditor && Auth.roleKey(u.role) !== 'admin'; }), route: '/master/users' }
    ];
  }

  return { get: get, save: save, setKey: setKey, test: test, checklist: checklist };
})();
