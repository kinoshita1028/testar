/**
 * 開発用のお試しデータ（架空の法人・園・職員・園児・記録）
 */
'use strict';
const { createGas } = require('./gas-mock');

const USERS = {
  admin: 'admin@example-hoiku.jp',
  hq: 'keiei@example-hoiku.jp',
  director: 'encho@example-hoiku.jp',
  leader: 'shunin@example-hoiku.jp',
  staff: 'sensei@example-hoiku.jp',
  staff2: 'sensei2@example-hoiku.jp'
};

function isoDaysAgo(n) {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function seed(opts) {
  const g = createGas({ owner: USERS.admin, urlBase: (opts && opts.urlBase) || 'http://localhost:8787/exec' });
  g.as(USERS.admin);
  g.call('setup');
  // テスト用のキー（偽物の OpenAI・Gemini はこのキーだけを受け付けます）
  g.state.props.OPENAI_API_KEY = 'sk-test-0000000000000000';
  g.state.props.GEMINI_API_KEY = 'AIzaSyTest000000000000000000000000001234';
  g.api('settings.save', { values: { corpName: '社会福祉法人 みらいの森（架空）' } });
  const f1 = g.api('master.facility', { item: { name: 'さくら保育園', kind: '保育園', address: '東京都架空区1-2-3', tel: '03-0000-1111', director: '園長 花子', policy: '一人ひとりの「やってみたい」を大切にし、遊びの中で育ちを支える。', order: 1 } });
  const f2 = g.api('master.facility', { item: { name: 'ひまわりこども園', kind: '認定こども園', tel: '03-0000-2222', director: '園長 太郎', policy: '自然とふれあい、友だちと育ち合う。', order: 2 } });
  g.api('master.bulk', { kind: 'classes', facilityId: f1, rows: [
    { name: 'ひよこ組', age: '0歳児', count: 6, teachers: '佐藤' }, { name: 'りす組', age: '1歳児', count: 12, teachers: '田中' },
    { name: 'うさぎ組', age: '2歳児', count: 12, teachers: '先生 一郎' }, { name: 'ぱんだ組', age: '3歳児', count: 18 }
  ] });
  g.api('master.bulk', { kind: 'classes', facilityId: f2, rows: [{ name: 'もも組', age: '3歳児', count: 20 }, { name: 'すみれ組', age: '4歳児', count: 22 }] });
  const boot = () => g.api('master.load', {});
  const cls = boot().classes;
  const usagi = cls.find(c => c.name === 'うさぎ組').id;
  const risu = cls.find(c => c.name === 'りす組').id;
  g.api('master.user', { item: { email: USERS.admin, name: '管理 次郎', role: 'admin', facilityId: '', scope: '*', auditor: true, auditScope: '*' } });
  g.api('master.user', { item: { email: USERS.hq, name: '経営 三郎', role: 'hq', facilityId: '', scope: '*', auditor: true, auditScope: '*' } });
  g.api('master.user', { item: { email: USERS.director, name: '園長 花子', role: 'director', facilityId: f1 } });
  g.api('master.user', { item: { email: USERS.leader, name: '主任 美香', role: 'leader', facilityId: f1, classIds: risu } });
  g.api('master.user', { item: { email: USERS.staff, name: '先生 一郎', role: 'staff', facilityId: f1, classIds: usagi } });
  g.api('master.user', { item: { email: USERS.staff2, name: '保育 さくら', role: 'staff', facilityId: f2, classIds: '' } });
  g.api('master.bulk', { kind: 'children', facilityId: f1, rows: [
    { name: '山田 はな', kana: 'やまだ はな', nickname: 'はなちゃん', className: 'うさぎ組' },
    { name: '鈴木 そうた', kana: 'すずき そうた', nickname: 'そうくん', className: 'うさぎ組' },
    { name: '佐々木 ゆい', kana: 'ささき ゆい', nickname: '', className: 'うさぎ組' }
  ] });
  g.api('materials.save', { item: { facilityId: f1, category: '年間計画・行事予定', title: '2026年度 年間行事予定', text: '4月 入園式／5月 こどもの日の集い／7月 夏祭り・プール開き／10月 運動会・芋ほり遠足／12月 発表会・クリスマス会／2月 節分／3月 卒園式' } });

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
  g.api('records.save', { docType: 'weekly', facilityId: f1, classId: usagi, content: {
    weekStart: (() => { const d = new Date(isoDaysAgo(0) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })(),
    aim: '友だちと同じ遊びを楽しみ、やりとりを広げる。\n寒さに負けず、体を動かして遊ぶ。', contents: '劇あそびで役になりきって表現する。\n手洗い・うがいを自分からしようとする。',
    environment: '劇あそびの小道具を手に取りやすい高さに置く。', expected: '役の取り合いが起きる。恥ずかしがって参加しない子もいる。',
    support: '一人ひとりの表現を認め、言葉にして返す。参加の仕方はその子のペースを大切にする。',
    days: days.map((t, i) => ({ row: '月火水木金土'[i], activity: t, note: i === 2 ? '避難経路の確認' : '' })), reflection: '' } });
  const inc = g.api('records.save', { docType: 'incident', facilityId: f1, classId: usagi, content: {
    occurredAt: isoDaysAgo(3) + 'T10:40', place: '園庭', category: '転倒・転落', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組（2歳）',
    situation: 'すべり台の階段で足をすべらせそうになったが、近くの保育者が支えた。', response: 'すぐに体を支え、けががないことを確認した。',
    cause: '環境：朝露で階段がぬれていた。しくみ：朝の遊具点検で拭き取りの手順がなかった。', prevention: '朝の点検表に「階段の拭き取り」を加える（主任・来週から）。', parentContact: '降園時に担任から口頭で伝えた。' } });
  g.api('records.status', { id: inc.id, action: 'submit' });
  g.api('records.save', { docType: 'incident', facilityId: f1, content: {
    occurredAt: isoDaysAgo(20) + 'T13:10', place: '午睡中', category: '午睡中の異変', level: 'ヒヤリハット（けがなし）', child: 'ひよこ組（0歳）',
    situation: 'うつぶせになっていたので仰向けに直した。', response: '呼吸と顔色を確認。', cause: 'しくみ：チェックの間隔が10分だった。', prevention: '0歳児は5分ごとにチェックする。', parentContact: 'お迎え時に伝えた。' } });

  // 主任の確認
  g.as(USERS.leader);
  const pending = g.api('records.review', {}).items;
  pending.slice(0, 3).forEach(r => g.api('records.status', { id: r.id, action: 'approve', comment: 'よく見ています。' }));

  // ひまわりこども園の記録
  g.as(USERS.staff2);
  g.api('records.save', { docType: 'incident', facilityId: f2, content: { occurredAt: isoDaysAgo(5) + 'T16:30', place: '送迎時', category: '衝突・ぶつかり', level: '軽いけが（園内で手当て）', child: 'もも組（3歳）', situation: '玄関で走ってきた子とぶつかった。', response: '冷やして様子を見た。', cause: '環境：お迎えの時間に玄関が混み合う。', prevention: '玄関に職員を1名配置する。', parentContact: '保護者に直接伝えた。' } });

  g.as(USERS.admin);
  return { g, USERS, f1, f2, usagi, risu };
}

module.exports = { seed, USERS };

if (require.main === module) {
  const s = seed();
  console.log('seed ok', s.f1, s.f2);
  s.g.as(s.USERS.staff);
  const b = s.g.api('boot', {});
  console.log('staff boot', b.user.name, b.user.roleLabel, b.classes.length, 'classes', b.counts);
}
