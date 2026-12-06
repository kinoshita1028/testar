/**
 * 開発用のお試しデータ（架空の法人・園・職員・園児・記録）
 *
 * v6 のテスト用の人と記録（spec 6.1）
 *  - 人：USERS のとおり（どれも example-hoiku.jp の架空のアドレス）
 *  - 園：f1 さくら保育園・f2 ひまわりこども園・f3 こすもす保育園（園長だけで主任がいない園）
 *  - 記録：R1〜R8（seed() の返り値の R）
 *      R1 うさぎ組の日誌（保育者）           R2 りす組の日誌（主任。「ひみつのしるしQ7」入り・下書き）
 *      R3 f1 のヒヤリハット（りす組）         R4 f1 の会議の記録
 *      R5 f2 の日誌                          R6 うさぎ組の週案（下書き）
 *      R7 ひよこ組の前の年度の日誌（ひよこ組の進級先はうさぎ組）
 *      R8 本部（ALL）の会議の記録
 *  - 提出した書類は、必ず全部の項目を書いてある。確認は作った人とは別の人がする。資料の登録でAIは呼ばない
 */
'use strict';
const { createGas } = require('./gas-mock');

const USERS = {
  admin: 'admin@example-hoiku.jp',
  hq: 'keiei@example-hoiku.jp',
  director: 'encho@example-hoiku.jp',
  leader: 'shunin@example-hoiku.jp',
  staff: 'sensei@example-hoiku.jp',
  staff2: 'sensei2@example-hoiku.jp',
  // v6（spec 6.1）
  leader2: 'shunin2@example-hoiku.jp',
  director2: 'fukuencho@example-hoiku.jp',
  staffAll: 'sensei-all@example-hoiku.jp',
  staffNurse: 'kango@example-hoiku.jp',
  ipadUsagi: 'ipad-usagi@example-hoiku.jp',
  hqF1: 'honbu-sakura@example-hoiku.jp',
  hqBoss: 'honbu-cho@example-hoiku.jp',
  itAdmin: 'it-kanri@example-hoiku.jp',
  director3: 'encho3@example-hoiku.jp'
};

/** 日本時間で n 日前の日付 */
function isoDaysAgo(n) {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
/** 前の年度（4月はじまり）の3月10日 */
function lastFiscalYearDate() {
  const t = isoDaysAgo(0);
  const y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
  const fyStart = m >= 4 ? y : y - 1;
  return fyStart + '-03-10';
}

/** 全部の項目を書いた日誌の内容（提出できるもの） */
function fullDiaryContent(date, over) {
  return Object.assign({
    date, weather: '晴れ', attendance: '在籍12名／出席11名／欠席1名（発熱）', aim: '友だちと同じ遊びを楽しむ。',
    activities: '園庭で砂遊び', children: '砂場で山を作り、友だちと見せ合っていた。', support: '一人ひとりの気持ちを受け止め、言葉にして返した。',
    health: '特になし', reflection: '友だちとの関わりが増えてきた。次は順番を待つ経験を。', contact: '', individual: []
  }, over || {});
}

function seed(opts) {
  const g = createGas({ owner: USERS.admin, urlBase: (opts && opts.urlBase) || 'http://localhost:8787/exec' });
  const C = g.context;
  g.as(USERS.admin);
  g.call('setup');
  // テスト用のキー（偽物の OpenAI・Gemini はこのキーだけを受け付けます）
  g.state.props.OPENAI_API_KEY = 'sk-test-0000000000000000';
  g.state.props.GEMINI_API_KEY = 'AIzaSyTest000000000000000000000000001234';
  g.api('settings.save', { values: { corpName: '社会福祉法人 みらいの森（架空）' } });
  const f1 = g.api('master.facility', { item: { name: 'さくら保育園', kind: '保育園', address: '東京都架空区1-2-3', tel: '03-0000-1111', director: '園長 花子', policy: '一人ひとりの「やってみたい」を大切にし、遊びの中で育ちを支える。', order: 1 } });
  const f2 = g.api('master.facility', { item: { name: 'ひまわりこども園', kind: '認定こども園', tel: '03-0000-2222', director: '園長 太郎', policy: '自然とふれあい、友だちと育ち合う。', order: 2 } });
  const f3 = g.api('master.facility', { item: { name: 'こすもす保育園', kind: '保育園', tel: '03-0000-3333', director: '青木 さとみ', policy: '小さな園で、家庭的なあたたかさを。', order: 3 } });
  g.api('master.bulk', { kind: 'classes', facilityId: f1, rows: [
    { name: 'ひよこ組', age: '0歳児', count: 6, teachers: '佐藤' }, { name: 'りす組', age: '1歳児', count: 12, teachers: '田中' },
    { name: 'うさぎ組', age: '2歳児', count: 12, teachers: '先生 一郎' }, { name: 'ぱんだ組', age: '3歳児', count: 18 }
  ] });
  g.api('master.bulk', { kind: 'classes', facilityId: f2, rows: [{ name: 'もも組', age: '3歳児', count: 20 }, { name: 'すみれ組', age: '4歳児', count: 22 }] });
  g.api('master.bulk', { kind: 'classes', facilityId: f3, rows: [{ name: 'ほし組', age: '1・2歳児', count: 9 }] });
  const boot = () => g.api('master.load', {});
  const cls = boot().classes;
  const cid = (name) => cls.find(c => c.name === name).id;
  const usagi = cid('うさぎ組'), risu = cid('りす組'), hiyoko = cid('ひよこ組'), panda = cid('ぱんだ組'), momo = cid('もも組'), hoshi = cid('ほし組');
  // 進級先（v6 の列。画面での登録は WS-B が入れるので、ここではシートに直接書く）
  C.Db.reset();
  C.Db.update('classes', hiyoko, { promotesTo: usagi });
  g.api('master.user', { item: { email: USERS.admin, name: '管理 次郎', role: 'admin', facilityId: '', scope: '*', auditor: true, auditScope: '*' } });
  g.api('master.user', { item: { email: USERS.hq, name: '経営 三郎', role: 'hq', facilityId: '', scope: '*', auditor: true, auditScope: '*' } });
  g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1 } });
  g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu } });
  g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } });
  // staff2 はもも組の担任（v6：保育者は担当クラスの日誌だけ作れる。R5 はもも組の日誌）
  g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: momo } });
  // v6 のテスト用の人（spec 6.1）
  g.api('master.user', { item: { email: USERS.leader2, name: '小林 ゆり', role: 'leader', facilityId: f1, classIds: hiyoko, title: '乳児主任' } });
  g.api('master.user', { item: { email: USERS.director2, name: '中村 和子', role: 'director', facilityId: f1, title: '副園長' } });
  g.api('master.user', { item: { email: USERS.staffAll, name: '高橋 みどり', role: 'staff', facilityId: f1, classIds: '*' } });
  g.api('master.user', { item: { email: USERS.staffNurse, name: '石井 みゆき', role: 'staff', facilityId: f1, classIds: '', title: '看護師' } });
  g.api('master.user', { item: { email: USERS.ipadUsagi, name: 'うさぎ組 iPad', role: 'staff', facilityId: f1, classIds: usagi, shared: true } });
  g.api('master.user', { item: { email: USERS.hqF1, name: '岡田 誠', role: 'hq', facilityId: '', scope: f1 } });
  g.api('master.user', { item: { email: USERS.hqBoss, name: '森 健一', role: 'hq', facilityId: '', scope: '*', approveScope: 'ALL' } });
  g.api('master.user', { item: { email: USERS.itAdmin, name: '情報 太一', role: 'admin', facilityId: '', scope: '' } });
  g.api('master.user', { item: { email: USERS.director3, name: '青木 さとみ', role: 'director', facilityId: f3 } });
  g.api('master.bulk', { kind: 'children', facilityId: f1, rows: [
    { name: '山田 はな', kana: 'やまだ はな', nickname: 'はなちゃん', className: 'うさぎ組' },
    { name: '鈴木 そうた', kana: 'すずき そうた', nickname: 'そうくん', className: 'うさぎ組' },
    { name: '佐々木 ゆい', kana: 'ささき ゆい', nickname: '', className: 'うさぎ組' }
  ] });
  // 要約を入れて登録する（資料の登録ではAIを呼ばない）
  g.api('materials.save', { item: { facilityId: f1, category: '年間計画・行事予定', title: '2026年度 年間行事予定', text: '4月 入園式／5月 こどもの日の集い／7月 夏祭り・プール開き／10月 運動会・芋ほり遠足／12月 発表会・クリスマス会／2月 節分／3月 卒園式', summary: '入園式・夏祭り・運動会・発表会・卒園式などの年間の行事予定。' } });

  // 先生の日誌（先週分）
  g.as(USERS.staff);
  const texts = [
    '園庭で砂遊び。はなちゃんがスコップで山を作って「みて」と喜んでいた。そうくんは友だちとバケツの取り合い。',
    '雨のため室内でリズム遊び。ゆいちゃんが初めて自分から前に出て踊った。午睡はみんなよく眠れた。',
    '散歩で近くの公園へ。どんぐりを拾ってお店屋さんごっこ。転びそうな子がいたので手をつなぐ位置を見直したい。',
    '絵の具でスタンプ遊び。手が汚れるのを嫌がる子にはスポンジを用意した。欠席1名（発熱）。',
    '誕生会。はなちゃんの誕生日で、みんなで歌をうたった。おやつのとき少しむせる子がいたので見守りを強化。'
  ];
  for (let i = 0; i < 5; i++) {
    const d = isoDaysAgo(7 + i);
    const r = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: {
      date: d, weather: '晴れ', attendance: '在籍12名／出席11名／欠席1名', activities: texts[i].split('。')[0], children: texts[i],
      support: '一人ひとりの気持ちを受け止め、言葉にして返した。', health: '特になし', reflection: '友だちとの関わりが増えてきた。次は順番を待つ経験を。' } });
    g.api('records.status', { id: r.id, action: 'submit' });
  }
  const days = ['発表会の劇あそび（ホールで）', '園庭で鬼ごっこ・砂遊び', '避難訓練／室内で製作（雪だるま）', '近くの公園へ散歩', 'クリスマス会の飾りづくり', '異年齢でのあそび'];
  // R6：うさぎ組の週案（下書き。振り返りは週の終わりに書く）
  const R6 = g.api('records.save', { docType: 'weekly', facilityId: f1, classId: usagi, content: {
    weekStart: (() => { const d = new Date(isoDaysAgo(0) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })(),
    aim: '友だちと同じ遊びを楽しみ、やりとりを広げる。\n寒さに負けず、体を動かして遊ぶ。', contents: '劇あそびで役になりきって表現する。\n手洗い・うがいを自分からしようとする。',
    environment: '劇あそびの小道具を手に取りやすい高さに置く。', expected: '役の取り合いが起きる。恥ずかしがって参加しない子もいる。',
    support: '一人ひとりの表現を認め、言葉にして返す。参加の仕方はその子のペースを大切にする。',
    days: days.map((t, i) => ({ row: '月火水木金土'[i], activity: t, note: i === 2 ? '避難経路の確認' : '' })), reflection: '' } }).id;
  const inc = g.api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: {
    occurredAt: isoDaysAgo(3) + 'T10:40', place: '園庭', category: '転倒・転落', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組（2歳）',
    situation: 'すべり台の階段で足をすべらせそうになったが、近くの保育者が支えた。', response: 'すぐに体を支え、けががないことを確認した。',
    cause: '環境：朝露で階段がぬれていた。しくみ：朝の遊具点検で拭き取りの手順がなかった。', prevention: '朝の点検表に「階段の拭き取り」を加える（主任・来週から）。', parentContact: '降園時に担任から口頭で伝えた。' } });
  g.api('records.status', { id: inc.id, action: 'submit' });
  g.api('records.save', { docType: 'incident', facilityId: f1, content: {
    occurredAt: isoDaysAgo(20) + 'T13:10', place: '午睡中', category: '午睡中の異変', level: 'ヒヤリハット（けがなし）', child: 'ひよこ組（0歳）',
    situation: 'うつぶせになっていたので仰向けに直した。', response: '呼吸と顔色を確認。', cause: 'しくみ：チェックの間隔が10分だった。', prevention: '0歳児は5分ごとにチェックする。', parentContact: 'お迎え時に伝えた。' } });

  // R1：うさぎ組の日誌（保育者が作り、主任が確認）
  const R1 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: usagi, content: fullDiaryContent(isoDaysAgo(2), {
    activities: 'ホールで劇あそび', children: '役になりきって、せりふを大きな声で言っていた。', contact: 'うさぎ組：あすは避難訓練。上ばきを確かめてください。' }) }).id;
  g.api('records.status', { id: R1, action: 'submit' });

  // 主任の確認
  g.as(USERS.leader);
  const pending = g.api('records.review', {}).items;
  // v6：確認は開いた版（version）にだけ（spec 1.1-5）
  pending.filter(r => r.id !== R1).slice(0, 3).forEach(r => g.api('records.status', { id: r.id, action: 'approve', version: r.version, comment: 'よく見ています。' }));
  g.api('records.status', { id: R1, action: 'approve', version: g.api('records.get', { id: R1 }).version, comment: '劇あそびの様子がよくわかります。' });
  // R2：りす組の日誌（主任が作った下書き。ほかのクラスの人に見えてはいけない印つき）
  const R2 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: risu, content: fullDiaryContent(isoDaysAgo(2), {
    activities: '室内で感触あそび', children: '小麦粉粘土をのばして「ぺったん」と言っていた。ひみつのしるしQ7', contact: 'りす組：ひみつのしるしQ7（引き継ぎ）' }) }).id;
  // R3：f1 のヒヤリハット（りす組。主任が作り、園長が確認）
  const R3 = g.api('records.save', { docType: 'incident', facilityId: f1, classId: risu, content: {
    occurredAt: isoDaysAgo(4) + 'T09:50', place: '保育室', category: 'かみつき・ひっかき', level: '軽いけが（園内で手当て）', child: 'りす組（1歳）',
    situation: 'おもちゃの取り合いで、友だちに腕をかまれた。', response: '流水で洗い、冷やして様子を見た。', cause: '環境：同じおもちゃが1つしかなかった。',
    prevention: '人気のおもちゃを2つ以上用意する（りす組・今週から）。', parentContact: 'お迎えのときに担任から伝えた。', reporter: '主任 美香' } }).id;
  g.api('records.status', { id: R3, action: 'submit' });

  // R4：f1 の会議の記録（乳児主任が作り、園長が確認）
  g.as(USERS.leader2);
  const R4 = g.api('records.save', { docType: 'minutes', facilityId: f1, content: {
    date: isoDaysAgo(6), kind: '職員会議', attendees: '園長・主任・各担任', agenda: '発表会の役割分担', summary: '・各クラスの出し物を確認した\n・衣装は各クラスで用意する',
    decisions: '前日の準備は全員で行う。', todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組', due: '前日' }], next: '来週の職員会議' } }).id;
  g.api('records.status', { id: R4, action: 'submit' });
  // R7：ひよこ組の前の年度の日誌（乳児主任が作り、園長が確認）
  const R7 = g.api('records.save', { docType: 'diary', facilityId: f1, classId: hiyoko, content: fullDiaryContent(lastFiscalYearDate(), {
    attendance: '在籍6名／出席6名／欠席0名', activities: '園庭で外気浴', children: 'はいはいで芝生の上を進み、葉っぱをさわっていた。' }) }).id;
  g.api('records.status', { id: R7, action: 'submit' });
  g.as(USERS.director);
  [R3, R4, R7].forEach(id => g.api('records.status', { id, action: 'approve', version: g.api('records.get', { id }).version, comment: '確認しました。' }));

  // ひまわりこども園の記録
  g.as(USERS.staff2);
  g.api('records.save', { docType: 'incident', facilityId: f2, content: { occurredAt: isoDaysAgo(5) + 'T16:30', place: '送迎時', category: '衝突・ぶつかり', level: '軽いけが（園内で手当て）', child: 'もも組（3歳）', situation: '玄関で走ってきた子とぶつかった。', response: '冷やして様子を見た。', cause: '環境：お迎えの時間に玄関が混み合う。', prevention: '玄関に職員を1名配置する。', parentContact: '保護者に直接伝えた。' } });
  // R5：f2 の日誌（提出。f2 には確認する人がいない）
  const R5 = g.api('records.save', { docType: 'diary', facilityId: f2, classId: momo, content: fullDiaryContent(isoDaysAgo(2), {
    activities: '園庭でどろだんごづくり', children: 'どろだんごを大事そうに手のひらで転がしていた。' }) }).id;
  g.api('records.status', { id: R5, action: 'submit' });

  // R8：本部（ALL）の会議の記録。本部の書類を作る画面は WS-A/B が入れるので、ここでは本部の範囲を足した ctx で作る
  const ctxWithAll = (email) => {
    C.Db.reset(); C.Auth.reset(); C.Settings.reset();
    g.as(email);
    const ctx = C.Auth.build(C.Db.get('users', email));
    ['facilities', 'readFacilities', 'recordScope'].forEach(k => { if (ctx[k].indexOf('ALL') < 0) ctx[k].push('ALL'); });
    return ctx;
  };
  let ctx = ctxWithAll(USERS.hq);
  const R8 = C.RecordSave.insertNew(C.RecordSave.prepare({ docType: 'minutes', facilityId: 'ALL', content: {
    date: isoDaysAgo(3), kind: 'その他', attendees: '本部・各園の園長', agenda: '来年度の職員研修の計画', summary: '・研修のテーマを3つにしぼった\n・各園から1名ずつ参加する',
    decisions: '1月に第1回の研修を行う。', todo: [{ task: '講師の手配', owner: '本部', due: '12月中' }], next: '1月の園長会' } }, ctx), ctx);
  C.RecordLife.setStatus({ id: R8, action: 'submit' }, ctx);
  ctx = ctxWithAll(USERS.hqBoss);
  C.RecordLife.setStatus({ id: R8, action: 'approve', version: 1, comment: '確認しました。' }, ctx);
  C.Db.reset(); C.Auth.reset(); C.Settings.reset();

  g.as(USERS.admin);
  return {
    g, USERS, f1, f2, f3, usagi, risu, hiyoko, panda, momo, hoshi,
    R: { R1, R2, R3, R4, R5, R6, R7, R8 }
  };
}

module.exports = { seed, USERS, isoDaysAgo, fullDiaryContent };

if (require.main === module) {
  const s = seed();
  console.log('seed ok', s.f1, s.f2, s.f3, JSON.stringify(s.R));
  s.g.as(s.USERS.staff);
  const b = s.g.api('boot', {});
  console.log('staff boot', b.user.name, b.user.roleLabel, b.classes.length, 'classes', b.counts);
}
