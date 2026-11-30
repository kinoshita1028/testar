/**
 * 本部掲示板
 * 既存の DATABASE_ID / FOLDER_ID / VIEWERS は一切読み込みません。
 * 保存先はこのスクリプトのスクリプトプロパティ（BOARD_V2_*）のみで、実ファイル・実データには触れません。
 * 公開用デプロイ：実行ユーザー＝デプロイした本人／アクセス＝全員（匿名可）
 * 管理用デプロイ：実行ユーザー＝アクセスした本人／Googleログイン
 *
 * ※ 園名は保存データのキーにもなります。園名を変えたときは、GASエディタで resetSampleData を実行してください。
 */
const ADMIN_EMAILS = Object.freeze([
  'tjn.n.kinoshita@gmail.com',
  'master@shinjunsha.jp',
  'jimu1@shinjinsha.jp'
]);
const NURSERIES = Object.freeze([
  '東江こども園',
  '今尾コスモスこども園',
  'かわせみこども園',
  'はなみずきこども園',
  'もちのきこども園',
  'さくら保育園',
  'あおば保育園',
  '東郷あやめこども園',
  '東山ガーデニアこども園',
  '沓掛けやき保育園'
]);
const KEY = 'BOARD_V2_';
const STORE = Object.freeze({
  meta: KEY + 'META',
  noticePrefix: KEY + 'NOTICE_',
  reportPrefix: KEY + 'REPORT_',
  maxNotices: 40,
  maxReports: 160,
  maxPerMinute: 20,
  maxPerDay: 200,
  maxValueBytes: 8000
});

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('本部掲示板')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function authorize_(write) {
  let email = '';
  try { email = String(Session.getActiveUser().getEmail() || ''); } catch (e) {}
  const admin = email !== '' && ADMIN_EMAILS.includes(email);
  if (write && !admin) throw new Error('管理者として本人確認できません。管理用URLから許可されたGoogleアカウントでログインしてください。');
  return {email: admin ? email : '', admin};
}

function properties_() { return PropertiesService.getScriptProperties(); }
function now_() { return new Date().toISOString(); }
function parse_(raw, label) {
  try { return JSON.parse(raw); }
  catch (e) { throw new Error('保存データを読み込めません（' + label + '）。管理者にご連絡ください。'); }
}
function encode_(value) {
  const json = JSON.stringify(value);
  if (Utilities.newBlob(json).getBytes().length > STORE.maxValueBytes) throw new Error('入力内容が保存上限を超えています。短くしてください。');
  return json;
}

/* ===== 初期データ（初回アクセス時に一度だけ保存。日付は初回アクセス日を基準にした相対日） ===== */
function jstDate_(offsetDays) {
  return Utilities.formatDate(new Date(Date.now() + offsetDays * 86400000), 'Asia/Tokyo', 'yyyy-MM-dd');
}
function ago_(minutes) { return new Date(Date.now() - minutes * 60000).toISOString(); }

function seedData_() {
  const D = 1440; // 1日（分）
  // pend＝まだ対応していない園の番号（1〜10。NURSERIESの並び順）。それ以外は対応済み。
  const defs = [
    {t:'避難訓練（地震・火災想定）の実施報告の提出', imp:'至急', due:-2, age:12*D, pend:[3,6,8,10],
     body:'今月分の避難訓練について、実施日・参加人数（園児／職員）・避難完了までの所要時間・気づいた点を所定の様式にまとめ、提出してください。実施していない園は、実施予定日を報告欄に記入してください。',
     memo:'期限超過の4園には明日午前中に電話で確認する。'},
    {t:'感染症（インフルエンザ・感染性胃腸炎）発生状況の週報', imp:'重要', due:0, age:3*D, pend:[3,5,8],
     body:'今週の欠席者数と、インフルエンザ・感染性胃腸炎などの発生状況を報告してください。発生がない場合も「発生なし」と報告をお願いします。', memo:''},
    {t:'職員健康診断の受診日程の回答', imp:'重要', due:1, age:9*D, pend:[3,4,6,9,10],
     body:'定期健康診断の受診希望日（第1〜第3希望）を、園ごとにとりまとめて回答してください。受診中の保育体制（代替職員の要否）も併せて記入してください。',
     memo:'健診機関への日程確定連絡が明後日のため、回答がない園には今日中に催促する。'},
    {t:'ヒヤリハット報告（10月分）の提出', imp:'通常', due:2, age:8*D, pend:[3,8],
     body:'10月に発生したヒヤリハット・事故の報告書を提出してください。件数が0件の園も、その旨を報告してください。', memo:''},
    {t:'11月度 全体研修（アレルギー対応）の出欠回答', imp:'重要', due:4, age:10*D, pend:[2,4,6,8,9],
     body:'11月の全体研修「アレルギー対応と緊急時の対応（エピペン）」の参加者数を回答してください。各園1名以上の参加をお願いします。欠席の園は、後日の動画視聴で受講します。',
     memo:'園長会で参加率を共有する。'},
    {t:'保育料の口座振替データの確認', imp:'通常', due:3, age:6*D, pend:[6],
     body:'11月分の口座振替データの内訳を確認し、誤りや変更がある場合は報告欄に記入してください。確認が済んだ園は「対応済み」を選択してください。', memo:''},
    {t:'防災備品の在庫確認と不足品の申請', imp:'重要', due:6, age:7*D, pend:[3,4,7,10],
     body:'非常用ライト・備蓄水・簡易トイレ・救急セットの在庫を確認し、不足品がある場合は品名と数量を報告欄に記入してください。使用期限が3か月以内のものも併せて報告してください。', memo:''},
    {t:'児童票・保育経過記録の点検（11月分）', imp:'通常', due:5, age:5*D, pend:[8,9,10],
     body:'11月分の児童票・保育経過記録に記入漏れがないか、園内で点検してください。点検後、記入漏れの有無を報告してください。', memo:''},
    {t:'給食献立・アレルギー代替食の確認', imp:'通常', due:7, age:4*D, pend:[5,8],
     body:'12月の給食献立を確認し、アレルギー対応が必要な園児の代替食の有無を各園で確認してください。変更が必要な場合は、報告欄に献立の日付のみ記入してください（園児の氏名は書かないでください）。', memo:''},
    {t:'個人情報の取扱いチェックリストの回答', imp:'重要', due:12, age:2*D, pend:[2,3,6,7,8,9,10],
     body:'年1回の個人情報取扱いチェックリスト（書類の保管・持ち出し・廃棄・端末の管理）に園長が回答してください。結果は本部で集約し、改善が必要な項目は個別に連絡します。',
     memo:'回答が進んでいないため、来週の園長会で再度周知する。'},
    {t:'ストレスチェック実施の周知確認', imp:'通常', due:10, age:3*D, pend:[5,8],
     body:'職員向けストレスチェックの実施期間と受検方法について、全職員に周知したことを報告してください。周知方法（掲示・メール・朝礼）も記入してください。', memo:''},
    {t:'来年度 行事用備品（テント・音響機材）の貸出希望', imp:'通常', due:9, age:6*D, pend:[],
     body:'来年度の行事で本部備品（テント・音響機材・大型テーブル）の貸出を希望する場合は、希望日と品名を報告してください。希望がない園は「対応済み」のみ選択してください。', memo:'全園回答済み。貸出表に反映する。'},
    {t:'年末年始の開園・閉園日程の確認', imp:'通常', due:16, age:1*D, pend:[6,9],
     body:'12/29〜1/3の開園・閉園日程と、延長・一時保育の受入有無を確認し、変更がある場合は報告してください。', memo:''},
    {t:'来年度 入園説明会の日程調整', imp:'通常', due:20, age:1*D, pend:[4,8],
     body:'来年度の入園説明会の開催希望日（第1〜第2希望）を回答してください。会場（園内／別会場）の希望があれば併せて記入してください。', memo:''}
  ];
  const notices = defs.map((d, i) => ({
    id:'notice-' + String(i + 1).padStart(2, '0'), title:d.t, body:d.body, importance:d.imp,
    deadline:jstDate_(d.due), completed:NURSERIES.filter((v, k) => !d.pend.includes(k + 1)), memo:d.memo,
    createdAt:ago_(d.age), updatedAt:ago_(d.age), updatedBy:'', version:1, deleted:false
  }));
  // [連絡の番号, 園の番号, 状況, 報告内容, 何分前]（園の状況は上の pend と矛盾しないこと）
  const reportDefs = [
    [1,1,'complete','11/5に実施。避難完了まで3分20秒でした。',3*D],
    [1,2,'complete','地震想定で実施しました。様式は別途メールで送付済みです。',2*D+300],
    [1,4,'complete','火災想定で実施。全員が園庭に避難完了しました。',2*D],
    [1,3,'pending','来週火曜に実施予定です。',D+200],
    [2,1,'complete','今週の発生はありません。',400],
    [2,2,'complete','感染性胃腸炎による欠席はなし。インフルエンザは1名のみ欠席です。',180],
    [3,1,'complete','第1希望11/18、第2希望11/20で回答します。',2*D+60],
    [3,5,'complete','第1希望11/19です。代替職員は不要です。',D+500],
    [4,1,'complete','10月は事故なし、ヒヤリハット2件を提出しました。',D+700],
    [5,1,'complete','3名参加します。',5*D],
    [5,4,'pending','出席者を調整中です。木曜までに回答します。',D+30],
    [6,1,'complete','確認しました。変更はありません。',D+120],
    [6,3,'complete','1件、口座変更の届出がありました。',D+60],
    [7,1,'complete','簡易トイレが10回分不足しています。申請をお願いします。',4*D],
    [9,1,'complete','代替食の変更はありません。',3*D],
    [12,2,'complete','希望なしです。',2*D]
  ];
  const reports = reportDefs.map((r, i) => {
    const n = notices[r[0] - 1];
    const rid = 'seed-r' + String(i + 1).padStart(2, '0');
    return {id:rid, submissionId:rid, noticeId:n.id, noticeTitle:n.title, nursery:NURSERIES[r[1] - 1],
      status:r[2], message:r[3], createdAt:ago_(r[4]), source:'anonymous'};
  });
  return {notices, reports};
}
function listStored_(prefix) {
  const p=properties_(), raw=p.getProperty(STORE.meta);
  if (!raw) return [];
  const meta=parse_(raw, '設定');
  const ids=prefix===STORE.noticePrefix ? meta.noticeIds : prefix===STORE.reportPrefix ? meta.reportIds : null;
  if (!Array.isArray(ids)) throw new Error('保存一覧が正しくありません。管理者にご連絡ください。');
  return ids.map(id => {
    const key=prefix+id_(id, '保存ID'), value=p.getProperty(key);
    if (!value) throw new Error('保存データが見つかりません。管理者にご連絡ください。');
    return parse_(value, key);
  });
}
function readNotices_() { return listStored_(STORE.noticePrefix); }
function ensureInitialized_() {
  const p = properties_();
  if (p.getProperty(STORE.meta)) return;
  const seed = seedData_();
  const values = {};
  seed.notices.forEach(n => { values[STORE.noticePrefix + n.id] = encode_(n); });
  seed.reports.forEach(r => { values[STORE.reportPrefix + r.id] = encode_(r); });
  values[STORE.meta] = encode_({schema:2, createdAt:now_(), noticeIds:seed.notices.map(n=>n.id), reportIds:seed.reports.map(r=>r.id), minute:'', minuteCount:0, day:'', dayCount:0});
  p.setProperties(values, false);
}
function ensureReady_() {
  if (!properties_().getProperty(STORE.meta)) withLock_(ensureInitialized_);
}
function withLock_(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('ただいま処理が混み合っています。少し待ってからお試しください。');
  try { return work(); } finally { lock.releaseLock(); }
}
function publicNotice_(n) {
  return {
    id:n.id, title:n.title, body:n.body, deadline:n.deadline, importance:n.importance,
    completed:[...n.completed], createdAt:n.createdAt, updatedAt:n.updatedAt, version:n.version
  };
}
function getBoard() {
  const user = authorize_(false);
  ensureReady_();
  return {
    user, nurseries:[...NURSERIES],
    today:Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'),
    items:readNotices_().filter(n => !n.deleted).map(publicNotice_).sort((a,b) => b.createdAt.localeCompare(a.createdAt))
  };
}
function getAdminData() {
  const user = authorize_(true);
  ensureReady_();
  return {
    user,
    notices:readNotices_().filter(n => !n.deleted),
    reports:listStored_(STORE.reportPrefix).sort((a,b) => b.createdAt.localeCompare(a.createdAt)),
    limits:{notices:STORE.maxNotices, reports:STORE.maxReports}
  };
}
function requireObject_(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('入力形式が正しくありません。');
  if (Object.keys(value).some(k => !allowed.includes(k))) throw new Error('許可されていない入力項目があります。');
}
function text_(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new Error(label + 'の形式または文字数が正しくありません。');
  return value.trim();
}
function id_(value, label) {
  const id = text_(value, 80, label);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error(label + 'が正しくありません。');
  return id;
}
function validateNotice_(p) {
  requireObject_(p, ['id','version','title','body','deadline','importance','memo','completed']);
  const n = {
    title:text_(p.title, 120, 'タイトル'), body:text_(p.body, 1000, '内容'),
    deadline:text_(p.deadline, 10, '期限'), importance:text_(p.importance, 10, '重要度'),
    memo:text_(p.memo, 500, '管理メモ')
  };
  if (!n.title) throw new Error('タイトルを入力してください。');
  if (n.deadline && (!/^\d{4}-\d{2}-\d{2}$/.test(n.deadline) || isNaN(new Date(n.deadline+'T00:00:00Z')) || new Date(n.deadline+'T00:00:00Z').toISOString().slice(0,10)!==n.deadline)) throw new Error('期限の日付が正しくありません。');
  if (!['通常','重要','至急'].includes(n.importance)) throw new Error('重要度が正しくありません。');
  if (!Array.isArray(p.completed) || p.completed.some(v => !NURSERIES.includes(v))) throw new Error('園の指定が正しくありません。');
  n.completed = NURSERIES.filter(v => p.completed.includes(v));
  return n;
}
function setup() {
  authorize_(true);
  return withLock_(() => { ensureInitialized_(); return {initialized:true}; });
}
/** 初期データに戻したいとき：GASエディタでこの関数を選んで実行（管理者アカウントのみ）。保存済みの連絡・報告はすべて消えます。旧バージョンの保存データも一緒に片付けます。 */
function resetSampleData() {
  authorize_(true);
  return withLock_(() => {
    const p = properties_();
    p.getKeys().filter(k => k.indexOf('BOARD_V') === 0 || k.indexOf('DEMO_V') === 0).forEach(k => p.deleteProperty(k));
    ensureInitialized_();
    return {reset:true};
  });
}
function saveNotice(p) {
  const user = authorize_(true);
  const data = validateNotice_(p);
  const targetId = p.id ? id_(p.id, '連絡ID') : '';
  return withLock_(() => {
    ensureInitialized_();
    const notices = readNotices_();
    const old = targetId ? notices.find(n => n.id === targetId && !n.deleted) : null;
    if (targetId && (!old || old.version !== Number(p.version))) throw new Error('他の操作で更新されました。再読み込みしてください。');
    if (!targetId && notices.length >= STORE.maxNotices) throw new Error('連絡の保存上限に達しました。');
    const timestamp = now_();
    const n = Object.assign({}, old || {id:Utilities.getUuid(), createdAt:timestamp, deleted:false}, data,
      {updatedAt:timestamp, updatedBy:user.email, version:(old ? old.version : 0)+1});
    const values={};
    values[STORE.noticePrefix+n.id]=encode_(n);
    if (!old) {
      const meta=parse_(properties_().getProperty(STORE.meta), '設定');
      meta.noticeIds.push(n.id);
      values[STORE.meta]=encode_(meta);
    }
    properties_().setProperties(values, false);
    return n;
  });
}
function deleteNotice(id, version) {
  const user = authorize_(true);
  const targetId = id_(id, '連絡ID');
  return withLock_(() => {
    ensureInitialized_();
    const n = readNotices_().find(v => v.id === targetId && !v.deleted);
    if (!n || n.version !== Number(version)) throw new Error('他の操作で更新されました。再読み込みしてください。');
    n.deleted=true; n.version++; n.updatedAt=now_(); n.updatedBy=user.email;
    properties_().setProperty(STORE.noticePrefix+n.id, encode_(n));
    return {deleted:true};
  });
}
function submitReport(p) {
  requireObject_(p, ['noticeId','nursery','status','message','submissionId']);
  const noticeId=id_(p.noticeId, '連絡ID');
  const nursery=text_(p.nursery, 30, '園');
  const status=text_(p.status, 10, '対応状況');
  const message=text_(p.message, 300, '報告内容');
  const submissionId=id_(p.submissionId, '送信ID');
  if (!NURSERIES.includes(nursery)) throw new Error('園を選択してください。');
  if (!['pending','complete'].includes(status)) throw new Error('対応状況を選択してください。');
  return withLock_(() => {
    ensureInitialized_();
    const reports=listStored_(STORE.reportPrefix);
    const duplicate=reports.find(r => r.submissionId === submissionId);
    if (duplicate) {
      if (duplicate.noticeId!==noticeId || duplicate.nursery!==nursery || duplicate.status!==status || duplicate.message!==message) throw new Error('送信内容が変わっています。再読み込みして送信してください。');
      return {accepted:true, duplicate:true, reportId:duplicate.id};
    }
    if (reports.length >= STORE.maxReports) throw new Error('報告の保存上限に達しました。管理者にご連絡ください。');
    const notices=readNotices_();
    const n=notices.find(v => v.id===noticeId && !v.deleted);
    if (!n) throw new Error('この連絡はありません。再読み込みしてください。');
    const meta=parse_(properties_().getProperty(STORE.meta), '設定');
    const timestamp=now_(), minute=timestamp.slice(0,16), day=timestamp.slice(0,10);
    meta.minuteCount=meta.minute===minute ? meta.minuteCount : 0;
    meta.dayCount=meta.day===day ? meta.dayCount : 0;
    if (meta.minuteCount>=STORE.maxPerMinute || meta.dayCount>=STORE.maxPerDay) throw new Error('報告が集中しています。時間をおいてお試しください。');
    meta.minute=minute; meta.day=day; meta.minuteCount++; meta.dayCount++;
    const report={id:Utilities.getUuid(), submissionId, noticeId, noticeTitle:n.title, nursery, status, message, createdAt:timestamp, source:'anonymous'};
    meta.reportIds.push(report.id);
    const checked=new Set(n.completed);
    if (status==='complete') checked.add(nursery); else checked.delete(nursery);
    n.completed=NURSERIES.filter(v => checked.has(v));
    n.updatedAt=timestamp; n.updatedBy='anonymous'; n.version++;
    const values={};
    values[STORE.reportPrefix+report.id]=encode_(report);
    values[STORE.noticePrefix+n.id]=encode_(n);
    values[STORE.meta]=encode_(meta);
    properties_().setProperties(values, false);
    return {accepted:true, duplicate:false, reportId:report.id};
  });
}