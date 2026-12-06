/**
 * ほいくAI — AIの会社（GPT・Gemini）とモデルの一覧、機能ごとのモデルの選び方
 *
 * ・一覧は 2026年11月30日時点の各社の公開情報から作りました（OpenAI・Google の公式ページと、その写し・解説記事）。
 *   新しいモデルが出たら、「アプリの設定」→「最新のモデル一覧を取得」で、コードを変えずに選べるようになります。
 * ・status：ga＝提供中 / previous＝前の版（使えるが新しい版がある） / legacy＝旧型 / preview＝お試し版 /
 *           deprecated＝終了予定（shutdown の日に使えなくなる） / alias＝いつも最新を指す別名
 * ・family：考える深さなどの指定のしかたが同じなかま（Ai.gs が使う）
 * ・APIキーはここには書きません。スクリプトのプロパティ（OPENAI_API_KEY / GEMINI_API_KEY）にだけ保存します。
 */

var AI_PROVIDERS = {
  openai: {
    key: 'openai', label: 'GPT（OpenAI）', short: 'GPT', prop: 'OPENAI_API_KEY',
    keyRe: /^sk-[A-Za-z0-9_\-]{16,}$/, keyHint: 'sk- で始まる文字列', console: 'https://platform.openai.com/api-keys',
    safe: 'gpt-6.1-terra', safeTranscribe: 'gpt-transcribe'
  },
  gemini: {
    key: 'gemini', label: 'Gemini（Google）', short: 'Gemini', prop: 'GEMINI_API_KEY',
    keyRe: /^AIza[0-9A-Za-z_\-]{30,}$/, keyHint: 'AIza で始まる文字列', console: 'https://aistudio.google.com/apikey',
    safe: 'gemini-3.8-flash', safeTranscribe: 'gemini-3.8-flash'
  }
};

/**
 * 考える深さの指定（0＝最小 1＝浅め 2＝ふつう 3＝深め）を、なかまごとの値に置きかえる表
 * efforts：OpenAI の reasoning_effort に使える値（なし＝指定しない）
 * levels：Gemini の thinkingConfig.thinkingLevel に使える値
 * budgets：Gemini 2.5 の thinkingConfig.thinkingBudget（0〜3 の順）
 * maxOut：そのなかまが一度に返せる長さの上限（トークン。モデルごとの maxOut があればそちらを使う）
 */
var AI_FAMILIES = {
  // OpenAI
  'gpt6x': { provider: 'openai', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },               // GPT-6.2 Astra/Sol・6.1 Sol・6 Astra（none は不可）
  'gpt6': { provider: 'openai', efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },        // GPT-6.1 Terra・6 Sol・6 Luna
  'gpt5x': { provider: 'openai', efforts: ['none', 'low', 'medium', 'high', 'xhigh'] },              // GPT-5.1〜5.6
  'gpt5': { provider: 'openai', efforts: ['minimal', 'low', 'medium', 'high'] },                     // GPT-5（2025年）
  'o': { provider: 'openai', efforts: ['low', 'medium', 'high'], maxOut: 100000 },                                   // o3
  'gpt4': { provider: 'openai', efforts: [], maxOut: 32768 },                                                       // GPT-4.1・4o（考える深さの指定なし）
  'otr': { provider: 'openai', transcribe: true, languagesField: 'languages[]' },                     // GPT Transcribe
  'otr-old': { provider: 'openai', transcribe: true, languagesField: 'language' },                   // GPT-4o Transcribe・Whisper
  // Gemini
  'gfl': { provider: 'gemini', levels: ['minimal', 'low', 'medium', 'high'] },                       // 3.x Flash-Lite・3.6 Flash
  'g38': { provider: 'gemini', levels: ['low', 'medium', 'high'] },                                  // 3.8 Flash（minimal は送らない）
  'g4x': { provider: 'gemini', levels: ['low', 'medium', 'high', 'xhigh'] },                         // 4 Hydrogen・4 Neon
  'g4': { provider: 'gemini', levels: ['low', 'medium', 'high'] },                                   // 4 Carbon・4 Argon・3.1 Pro
  'g25': { provider: 'gemini', budgets: [0, 1024, 4096, 8192], maxOut: 65536 },                                     // 2.5 Flash・Flash-Lite
  'g25pro': { provider: 'gemini', budgets: [128, 1024, 4096, 8192], maxOut: 65536 }                                 // 2.5 Pro（考えるのを止められない）
};

/**
 * モデルの一覧
 * tier：flagship＝高性能 / balanced＝バランス / fast＝速い・安い
 * latest：その系統でいちばん新しい
 */
var AI_MODELS = [
  // ---- GPT（OpenAI）文章・相談・読み取り ----
  { provider: 'openai', id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', tier: 'flagship', status: 'ga', latest: true, released: '2026-11-17', family: 'gpt6x', inputs: ['text', 'image', 'pdf'],
    note: 'いちばん賢いが高価（入力$8／出力$40・100万トークンあたり）。深く考えると数分かかることがある' },
  { provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', tier: 'balanced', status: 'ga', latest: true, released: '2026-11-17', family: 'gpt6x', inputs: ['text', 'image', 'pdf'],
    note: 'OpenAI がまず使うようにすすめる標準のモデル（$2／$10）' },
  { provider: 'openai', id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', tier: 'balanced', status: 'ga', latest: true, released: '2026-10-26', family: 'gpt6', inputs: ['text', 'image', 'pdf'],
    note: '速くて安く、読み取りと自然な文章が得意（$1／$5）' },
  { provider: 'openai', id: 'gpt-6-luna', label: 'GPT-6 Luna', tier: 'fast', status: 'ga', latest: true, released: '2026-09-22', family: 'gpt6', inputs: ['text', 'image', 'pdf'],
    note: 'いちばん速くて安い（$0.10／$0.50）' },
  { provider: 'openai', id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', tier: 'balanced', status: 'previous', released: '2026-09-29', family: 'gpt6x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-6-sol', label: 'GPT-6 Sol', tier: 'balanced', status: 'previous', released: '2026-09-22', family: 'gpt6', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-6-astra', label: 'GPT-6 Astra', tier: 'flagship', status: 'previous', released: '2026-09-22', family: 'gpt6x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', tier: 'flagship', status: 'legacy', released: '2026-07-09', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', tier: 'balanced', status: 'legacy', released: '2026-07-09', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', tier: 'fast', status: 'legacy', released: '2026-07-09', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.5', label: 'GPT-5.5', tier: 'flagship', status: 'legacy', released: '2026-04-23', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.4', label: 'GPT-5.4', tier: 'balanced', status: 'legacy', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', tier: 'fast', status: 'legacy', released: '2026-03-17', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.2', label: 'GPT-5.2', tier: 'balanced', status: 'legacy', family: 'gpt5x', inputs: ['text', 'image', 'pdf'] },
  { provider: 'openai', id: 'gpt-5.4-nano', label: 'GPT-5.4 nano', tier: 'fast', status: 'deprecated', shutdown: '2027-04-01', family: 'gpt5x', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  { provider: 'openai', id: 'gpt-5.1', label: 'GPT-5.1', tier: 'balanced', status: 'deprecated', shutdown: '2027-04-01', family: 'gpt5x', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-sol' },
  { provider: 'openai', id: 'gpt-5', label: 'GPT-5', tier: 'balanced', status: 'deprecated', shutdown: '2026-12-11', family: 'gpt5', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6.1-sol' },
  { provider: 'openai', id: 'gpt-5-mini', label: 'GPT-5 mini', tier: 'fast', status: 'deprecated', shutdown: '2026-12-11', family: 'gpt5', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6.1-terra' },
  { provider: 'openai', id: 'gpt-5-nano', label: 'GPT-5 nano', tier: 'fast', status: 'deprecated', shutdown: '2026-12-11', family: 'gpt5', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  { provider: 'openai', id: 'o3', label: 'o3', tier: 'flagship', status: 'deprecated', shutdown: '2026-12-11', family: 'o', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6.2-sol' },
  { provider: 'openai', id: 'gpt-4.1', label: 'GPT-4.1', tier: 'balanced', status: 'deprecated', shutdown: '2027-01-14', family: 'gpt4', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  { provider: 'openai', id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', tier: 'fast', status: 'deprecated', shutdown: '2027-01-14', family: 'gpt4', inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  { provider: 'openai', id: 'gpt-4o', label: 'GPT-4o', tier: 'balanced', status: 'deprecated', shutdown: '2027-01-14', family: 'gpt4', maxOut: 16384, inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  { provider: 'openai', id: 'gpt-4o-mini', label: 'GPT-4o mini', tier: 'fast', status: 'deprecated', shutdown: '2027-01-14', family: 'gpt4', maxOut: 16384, inputs: ['text', 'image', 'pdf'], replacement: 'gpt-6-luna' },
  // ---- GPT（OpenAI）文字起こし ----
  { provider: 'openai', id: 'gpt-transcribe', label: 'GPT Transcribe', kind: 'transcribe', tier: 'balanced', status: 'ga', latest: true, released: '2026-07-28', family: 'otr', inputs: ['audio'],
    note: 'OpenAI がすすめる文字起こし（1分あたり約0.0045ドル）' },
  { provider: 'openai', id: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe', kind: 'transcribe', tier: 'balanced', status: 'deprecated', shutdown: '2027-02-26', family: 'otr-old', inputs: ['audio'], replacement: 'gpt-transcribe' },
  { provider: 'openai', id: 'gpt-4o-mini-transcribe', label: 'GPT-4o mini Transcribe', kind: 'transcribe', tier: 'fast', status: 'deprecated', shutdown: '2027-02-26', family: 'otr-old', inputs: ['audio'], replacement: 'gpt-transcribe' },
  { provider: 'openai', id: 'whisper-1', label: 'Whisper', kind: 'transcribe', tier: 'fast', status: 'deprecated', shutdown: '2027-02-26', family: 'otr-old', inputs: ['audio'], replacement: 'gpt-transcribe' },

  // ---- Gemini（Google）すべて 文章・写真・PDF・音声に対応 ----
  { provider: 'gemini', id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', tier: 'balanced', status: 'ga', latest: true, released: '2026-09-02', family: 'g38', inputs: ['text', 'image', 'pdf', 'audio'],
    note: 'Google が新しく使うならこれとすすめる標準のモデル。無料枠あり（$0.75／$3.75、2027年1月から$1.50／$7.50）' },
  { provider: 'gemini', id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', tier: 'fast', status: 'ga', latest: true, released: '2026-07-21', family: 'gfl', inputs: ['text', 'image', 'pdf', 'audio'],
    note: 'いちばん速くて安い。無料枠あり（$0.30／$2.50）' },
  { provider: 'gemini', id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', tier: 'balanced', status: 'ga', latest: true, released: '2026-11-12', family: 'g4x', inputs: ['text', 'image', 'pdf', 'audio'], unverified: true,
    note: 'Gemini 4 の入門モデル（$1.50／$7.50）。公式ページが見つからなかったため、「最新のモデル一覧を取得」で確かめてください' },
  { provider: 'gemini', id: 'gemini-4-neon', label: 'Gemini 4 Neon', tier: 'flagship', status: 'ga', latest: true, released: '2026-11-18', family: 'g4x', inputs: ['text', 'image', 'pdf', 'audio'], paid: true,
    note: '複雑な分析が得意。有料プランのみ（$3／$15）' },
  { provider: 'gemini', id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', tier: 'flagship', status: 'ga', latest: true, released: '2026-11-10', family: 'g4', inputs: ['text', 'image', 'pdf', 'audio'], paid: true,
    note: 'いちばん賢いが遅め。有料プランのみ（2026年12月から$4／$20）' },
  { provider: 'gemini', id: 'gemini-4-argon', label: 'Gemini 4 Argon', tier: 'flagship', status: 'previous', released: '2026-10-13', family: 'g4', maxOut: 32768, inputs: ['text', 'image', 'pdf', 'audio'], paid: true },
  { provider: 'gemini', id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', tier: 'balanced', status: 'previous', released: '2026-07-21', family: 'gfl', inputs: ['text', 'image', 'pdf', 'audio'] },
  { provider: 'gemini', id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', tier: 'flagship', status: 'preview', released: '2026-02-19', family: 'g4', inputs: ['text', 'image', 'pdf', 'audio'], paid: true },
  { provider: 'gemini', id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', tier: 'fast', status: 'deprecated', shutdown: '2027-05-07', family: 'gfl', inputs: ['text', 'image', 'pdf', 'audio'], replacement: 'gemini-3.5-flash-lite' },
  { provider: 'gemini', id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', tier: 'fast', status: 'legacy', family: 'g25', inputs: ['text', 'image', 'pdf', 'audio'], replacement: 'gemini-3.5-flash-lite',
    note: '前から使っているキーだけ使えます' },
  { provider: 'gemini', id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', tier: 'balanced', status: 'deprecated', shutdown: '2026-12-01', family: 'g25', inputs: ['text', 'image', 'pdf', 'audio'], replacement: 'gemini-3.5-flash-lite' },
  { provider: 'gemini', id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', tier: 'flagship', status: 'deprecated', shutdown: '2026-12-01', family: 'g25pro', inputs: ['text', 'image', 'pdf', 'audio'], replacement: 'gemini-3.8-flash' },
  { provider: 'gemini', id: 'gemini-flash-latest', label: 'Gemini Flash', tier: 'balanced', status: 'alias', family: 'g38', inputs: ['text', 'image', 'pdf', 'audio'],
    note: 'Google が新しい Flash を出すと自動で切り替わります（いまは 3.8 Flash）' },
  { provider: 'gemini', id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite', tier: 'fast', status: 'alias', family: 'gfl', inputs: ['text', 'image', 'pdf', 'audio'],
    note: 'Google が新しい Flash-Lite を出すと自動で切り替わります（いまは 3.5 Flash-Lite）' }
];

/** 一覧から取得したときに「新しいモデル」として出さないもの（自動で別のモデルに回される・終了したもの） */
var AI_HIDDEN_IDS = {
  gemini: ['gemini-3.7-flash', 'gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-3-pro-preview', 'gemini-2.0-flash', 'gemini-2.0-flash-001', 'gemini-2.0-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-2.5-flash-lite-preview'],
  openai: ['gpt-5-pro', 'gpt-5.5-pro', 'gpt-5.4-pro', 'gpt-5.2-pro', 'o3-pro', 'o1', 'o1-pro', 'o3-mini', 'o4-mini', 'gpt-4.1-nano', 'gpt-4-turbo', 'gpt-4', 'gpt-3.5-turbo', 'chatgpt-4o-latest']
};

var Models = (function () {
  var ISSUES_PROP = 'AI_MODEL_ISSUES';
  var LIST_PROP = { openai: 'AI_MODELS_OPENAI', gemini: 'AI_MODELS_GEMINI' };
  var issuesCache = null;

  function provider(p) { return AI_PROVIDERS[p] || null; }
  function feature(k) { return AI_FEATURES.filter(function (f) { return f.key === k; })[0] || null; }
  function today() { return U.today(); }

  function find(p, id) {
    return AI_MODELS.filter(function (m) { return m.provider === p && m.id === id; })[0] || null;
  }

  /** 'openai:gpt-6.2-sol' → { provider, model } */
  function parse(v) {
    var m = /^\s*(openai|gemini)\s*:\s*([A-Za-z0-9][A-Za-z0-9._\-:\/]*)\s*$/.exec(U.str(v));
    if (!m) return null;
    return { provider: m[1], model: m[2].replace(/^models\//, '') };
  }
  function format(p, id) { return p + ':' + id; }

  /** 一覧にない id のなかま（OpenAI・Google が公開している名前のつけ方から判断） */
  function inferFamily(p, id) {
    id = U.str(id);
    if (p === 'openai') {
      if (/transcribe/.test(id)) return /^gpt-4o/.test(id) ? 'otr-old' : 'otr';
      if (/^whisper/.test(id)) return 'otr-old';
      if (/^gpt-6\.2-|^gpt-6\.1-sol|^gpt-6-astra/.test(id)) return 'gpt6x';
      if (/^gpt-(6\.[3-9]|[7-9])/.test(id)) return 'gpt6x';   // これから出る版：none を送らない安全な扱い
      if (/^gpt-6/.test(id)) return 'gpt6';
      if (/^gpt-5\.[1-9]/.test(id)) return 'gpt5x';
      if (/^gpt-5(-|$)/.test(id)) return 'gpt5';
      if (/^o\d/.test(id)) return 'o';
      if (/^gpt-4/.test(id)) return 'gpt4';
      return 'gpt6x';
    }
    if (/^gemini-2\.5-pro/.test(id)) return 'g25pro';
    if (/^gemini-2\./.test(id)) return 'g25';
    if (/flash-lite/.test(id)) return 'gfl';
    if (/^gemini-3\.[0-6](\.\d+)?-flash/.test(id)) return 'gfl';
    if (/flash/.test(id)) return 'g38';
    if (/hydrogen|neon/.test(id)) return 'g4x';
    return 'g4';
  }

  /** 取得した一覧（スクリプトのプロパティ。秘密ではない） */
  function fetched(p) {
    var raw = Props.get(LIST_PROP[p]);
    return U.parseJson(raw, null);
  }
  function saveFetched(p, data) { Props.set(LIST_PROP[p], JSON.stringify(data)); }

  /** モデルの情報（一覧にない id でも、取得した一覧か名前から作る） */
  function info(p, id) {
    var m = find(p, id);
    if (m) return m;
    var fam = inferFamily(p, id);
    var isTr = !!(AI_FAMILIES[fam] || {}).transcribe;
    return {
      provider: p, id: id, label: id, tier: 'balanced', status: 'unknown', family: fam, kind: isTr ? 'transcribe' : 'chat',
      inputs: isTr ? ['audio'] : (p === 'gemini' ? ['text', 'image', 'pdf', 'audio'] : ['text', 'image', 'pdf']), discovered: true
    };
  }

  function kind(m) { return m.kind || 'chat'; }

  /** その機能に使えるモデルか */
  function capable(f, m) {
    if (f.key === 'transcribe') {
      if (m.provider === 'openai') return kind(m) === 'transcribe';
      return kind(m) === 'chat' && m.inputs.indexOf('audio') >= 0;
    }
    if (kind(m) !== 'chat') return false;
    return (f.needs || []).every(function (n) { return n === 'audio' || m.inputs.indexOf(n) >= 0; });
  }

  function ended(m) { return !!(m.shutdown && m.shutdown <= today()); }
  function daysLeft(m) {
    if (!m.shutdown) return null;
    var a = U.dateUtc(today()), b = U.dateUtc(m.shutdown);
    return Math.round((b - a) / 86400000);
  }

  /** 前の版の設定（モデルが1つ）から、その機能のモデルを決める。使えなくなるモデルなら新しいおすすめ */
  function legacy(fk) {
    var f = feature(fk);
    var v = '';
    if (fk === 'transcribe') v = Settings.stored('transcribeModel');
    else if (f.needs.length) v = Settings.stored('visionModel') || Settings.stored('model');
    else v = Settings.stored('model');
    v = U.str(v).trim();
    if (!v) return null;
    var m = find('openai', v);
    if (!m || m.status === 'deprecated' || ended(m) || !capable(f, m)) return null;
    return { provider: 'openai', model: v };
  }

  function recommended(fk, p) {
    var f = feature(fk) || feature('draft');
    return f.rec[p];
  }

  /**
   * 実際に使うおすすめ：「最新のモデル一覧を取得」でこのキーの一覧にないとわかったモデルや、
   * もう一方のキーしかなくて自動で切り替えたときの「有料プランのみ・要確認」のモデルは避けて、標準のモデルにする
   * （1回失敗してから呼び直す無駄と、管理者への余計な知らせを減らすため）
   */
  function usableRec(fk, p, auto) {
    var f = feature(fk) || feature('draft');
    var rec = f.rec[p];
    var safe = f.key === 'transcribe' ? AI_PROVIDERS[p].safeTranscribe : AI_PROVIDERS[p].safe;
    var list = fetched(p);
    if (list && list.ids && list.ids.length && list.ids.indexOf(rec) < 0 && list.ids.indexOf(safe) >= 0) return safe;
    var m = find(p, rec);
    if (auto && m && (m.paid || m.unverified)) return safe;
    return rec;
  }

  /** 設定されている「会社:モデル」 */
  function setting(fk) {
    var stored = Settings.stored('model.' + fk);
    var v = parse(stored);
    if (v && provider(v.provider)) return v;
    var l = stored === undefined ? legacy(fk) : null;
    if (l) return l;
    return { provider: AI_DEFAULT_PROVIDER, model: recommended(fk, AI_DEFAULT_PROVIDER) };
  }

  function hasKey(p) { return !!Props.get(AI_PROVIDERS[p].prop); }
  function other(p) { return p === 'openai' ? 'gemini' : 'openai'; }

  /** 「考える深さ」の設定（まだ移していなければ、前の版の reasoningEffort から決める） */
  function depthSetting() {
    var d = Settings.stored('aiDepth');
    if (d !== undefined) return U.str(d).trim() || 'auto';
    var old = Settings.stored('reasoningEffort');
    if (old === undefined) return 'auto';
    old = U.str(old).trim();
    return old === 'medium' || old === 'high' ? 'deep' : old === 'minimal' ? 'fast' : 'auto';
  }

  /** 考える深さ（0〜3） */
  function depth(f) {
    var d = depthSetting();
    if (d === 'fast') return 0;
    if (d === 'deep') return Math.max(2, Math.min(3, f.level + 1));
    return f.level;
  }

  /**
   * 機能ごとに、どの会社のどのモデルで呼ぶかを決める
   * 選んだ会社のキーがなく、もう一方のキーだけがあるときは、そちらのおすすめを使う
   */
  function route(fk, override) {
    var f = feature(fk) || feature('draft');
    var sel = override ? parse(override) : setting(f.key);
    if (!sel) throw new AppError('AIのモデルの指定が正しくありません（' + override + '）。');
    var switched = false;
    if (!override && !hasKey(sel.provider) && hasKey(other(sel.provider))) {
      sel = { provider: other(sel.provider), model: usableRec(f.key, other(sel.provider), true) };
      switched = true;
    }
    var m = info(sel.provider, sel.model);
    return {
      provider: sel.provider, model: sel.model, def: m, family: AI_FAMILIES[m.family] || AI_FAMILIES[inferFamily(sel.provider, sel.model)],
      feature: f, level: depth(f), maxTokens: f.maxTokens, switched: switched
    };
  }

  /** 選んだモデルが使えないときに代わりに使うモデル（同じ会社のおすすめ。それも使えなければ標準のモデル） */
  function fallback(fk, p, failed) {
    var f = feature(fk) || feature('draft');
    var cands = [usableRec(f.key, p, false), f.key === 'transcribe' ? AI_PROVIDERS[p].safeTranscribe : AI_PROVIDERS[p].safe];
    for (var i = 0; i < cands.length; i++) if (cands[i] && cands[i] !== failed) return cands[i];
    return null;
  }

  /* ---------- 「選んだモデルが使えなくなっています」の印 ---------- */
  function issues() {
    if (issuesCache) return issuesCache;
    issuesCache = U.parseJson(Props.get(ISSUES_PROP), {}) || {};
    return issuesCache;
  }
  function flagIssue(fk, p, model, instead, reason) {
    var all = issues();
    all[fk] = { provider: p, model: model, instead: instead || '', reason: U.truncate(reason, 160), at: U.now() };
    try { Props.set(ISSUES_PROP, JSON.stringify(all)); } catch (e) { /* 印が残せなくても処理は続ける */ }
  }
  function clearIssue(fk, p, model) {
    var all = issues();
    if (!all[fk]) return;
    if (p && model && (all[fk].provider !== p || all[fk].model !== model)) return;
    delete all[fk];
    try { if (Object.keys(all).length) Props.set(ISSUES_PROP, JSON.stringify(all)); else Props.del(ISSUES_PROP); } catch (e) { /* なし */ }
  }
  /** 今の設定に関係する印だけ（設定を変えたあとの古い印は出さない） */
  function currentIssues() {
    var all = issues(), out = [];
    AI_FEATURES.forEach(function (f) {
      var x = all[f.key];
      if (!x) return;
      var s = setting(f.key);
      if (s.provider === x.provider && s.model === x.model) out.push({ feature: f.key, label: f.label, provider: x.provider, model: x.model, instead: x.instead, reason: x.reason, at: x.at });
    });
    return out;
  }

  /* ---------- 画面に渡す一覧 ---------- */
  function publicModel(m, extra) {
    return {
      provider: m.provider, id: m.id, label: m.label, tier: m.tier, status: m.status, latest: !!m.latest, kind: kind(m),
      inputs: m.inputs, shutdown: m.shutdown || '', released: m.released || '', note: m.note || '', paid: !!m.paid,
      unverified: !!m.unverified, replacement: m.replacement || '', discovered: !!(extra && extra.discovered), daysLeft: daysLeft(m)
    };
  }

  /** 設定画面用：会社・モデル・機能・おすすめ・取得した一覧 */
  function catalog() {
    var lists = {};
    Object.keys(AI_PROVIDERS).forEach(function (p) {
      var f = fetched(p);
      lists[p] = f ? { at: f.at || '', count: (f.ids || []).length, ids: f.ids || [], error: f.error || '' } : null;
    });
    var models = AI_MODELS.filter(function (m) { return !ended(m); }).map(function (m) { return publicModel(m); });
    Object.keys(AI_PROVIDERS).forEach(function (p) {
      var f = fetched(p);
      ((f && f.extra) || []).forEach(function (id) {
        if (find(p, id)) return;
        var m = info(p, id);
        m.label = id;
        models.push(publicModel(m, { discovered: true }));
      });
    });
    var features = AI_FEATURES.map(function (f) {
      var s = setting(f.key);
      var ok = {};
      models.forEach(function (m) { if (capable(f, m)) ok[m.provider + ':' + m.id] = true; });
      return { key: f.key, label: f.label, desc: f.desc, needs: f.needs, rec: f.rec, value: format(s.provider, s.model), capable: Object.keys(ok) };
    });
    var providers = {};
    Object.keys(AI_PROVIDERS).forEach(function (p) {
      var d = AI_PROVIDERS[p];
      var k = Props.get(d.prop) || '';
      providers[p] = { key: p, label: d.label, short: d.short, prop: d.prop, keyHint: d.keyHint, console: d.console, hasKey: !!k, last4: k ? k.slice(-4) : '' };
    });
    return { providers: providers, models: models, features: features, lists: lists, issues: currentIssues(), defaultProvider: AI_DEFAULT_PROVIDER, today: today() };
  }

  /** 前の版の設定を、機能ごとの設定に移す（何度実行しても同じ結果） */
  function migrate(ctx) {
    var moved = {};
    AI_FEATURES.forEach(function (f) {
      var k = 'model.' + f.key;
      if (Settings.stored(k) !== undefined && parse(Settings.stored(k))) return;
      var s = setting(f.key);
      Settings.set(k, format(s.provider, s.model));
      moved[k] = format(s.provider, s.model);
    });
    if (Settings.stored('aiDepth') === undefined) {
      var d = depthSetting();
      Settings.set('aiDepth', d);
      moved.aiDepth = d;
    }
    if (Object.keys(moved).length) {
      LEGACY_AI_SETTINGS.forEach(function (k) {
        var v = Settings.stored(k);
        if (v !== undefined) Settings.set(k, v, '（前の版の設定。今は「model.〜」の行を使います。消してもかまいません）');
      });
    }
    if (Object.keys(moved).length && ctx) Logs.op(ctx, 'AIの設定を新しい形に移行', '設定', JSON.stringify(moved));
    return moved;
  }

  return {
    find: find, info: info, parse: parse, format: format, inferFamily: inferFamily, capable: capable, ended: ended, daysLeft: daysLeft,
    feature: feature, provider: provider, recommended: recommended, setting: setting, route: route, fallback: fallback, hasKey: hasKey,
    flagIssue: flagIssue, clearIssue: clearIssue, currentIssues: currentIssues, catalog: catalog, migrate: migrate,
    fetched: fetched, saveFetched: saveFetched, LIST_PROP: LIST_PROP,
    reset: function () { issuesCache = null; }
  };
})();

var GS_V_Models = '6.0.0';
