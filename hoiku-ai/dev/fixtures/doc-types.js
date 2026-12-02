/**
 * 書類の種類ごとの「ほんものらしい」値（テスト・画面の確認で使う。WS-E が育てる）
 *
 *   byType[docType]   … その書類の全部の項目の値（提出できる。要確認の印はなし）。日付は 2026年12月
 *   customTemplate    … 独自の書式（避難訓練の記録）の項目と、その値（customContent）
 *
 * 表（table）の値は、決まった行のある表（週案の曜日など）は行の名前（row）と全部の列を入れる。
 * 「振り返りで書く項目」（stage: 'review'）も入っているので、計画だけの値がほしいときは helpers の fullContent(…, { plan: true }) を使う。
 */
'use strict';

const WEEK = ['月', '火', '水', '木', '金', '土'];

const byType = {
  diary: {
    date: '2026-12-02', weather: 'くもりのち晴れ', attendance: '在籍12名／出席11名／欠席1名（発熱）', aim: '友だちといっしょに体を動かす楽しさを味わう。',
    activities: '園庭でしっぽとり', children: 'しっぽを取られても「もう1回！」と自分から列に戻る姿が見られた。',
    support: '取られて悔しい気持ちを受け止め、次の作戦をいっしょに考えた。', health: '鼻水の子が2名。午睡前に検温し、平熱だった。',
    reflection: 'ルールのある遊びを楽しめるようになってきた。次は人数を増やしてみる。', contact: '明日は避難訓練。上ばきを確かめる。',
    individual: [{ child: 'Aちゃん', note: '初めて最後まで参加できた。' }, { child: 'Bくん', note: '転んで膝をすりむいた。手当て済み。' }]
  },
  weekly: {
    weekStart: '2026-11-30', aim: '友だちと同じ遊びを楽しみ、やりとりを広げる。', contents: '劇あそびで役になりきって表現する。',
    environment: '小道具を手に取りやすい高さに置く。', expected: '役の取り合いが起きる。', support: '一人ひとりの表現を認め、言葉にして返す。',
    days: WEEK.map((d, i) => ({ row: d, activity: d + '曜の活動（劇あそび' + (i + 1) + '）', note: d + '曜の準備', actual: i === 2 ? '雨のため室内に変更' : '' })),
    family: '劇あそびの様子を連絡帳で伝える。', reflection: '役になりきる姿が増えた。来週は発表の練習を少しずつ。'
  },
  monthly: {
    month: '2026-12', lastMonth: '寒さの中でも戸外で元気に遊ぶ姿が多かった。', aim: '冬の自然にふれ、季節の変化に気づく。',
    contents: '・手洗い・うがいの習慣を身につける\n・発表会で表現する楽しさを味わう', environment: '加湿器を置き、湿度を保つ。',
    support: '発表会では一人ひとりのペースを大切にする。', food: '冬野菜（だいこん）のスープづくり。', health: '感染症の流行に気をつけ、体調の変化を早めに保護者へ伝える。',
    family: '発表会の衣装の準備をお願いする。', events: '発表会・クリスマス会・もちつき', reflection: '寒さに負けず戸外で遊べた。発表会では自信をもって表現できた。'
  },
  notice: {
    kind: '行事のご案内', audience: 'うさぎ組の保護者の皆さま', date: '2026-12-02', subject: '発表会のご案内',
    body: '12月12日（土）に発表会を行います。\n・時間：10時〜11時半\n・場所：ホール\nご家族おそろいでお越しください。', deadline: '12月8日（火）までに出欠をお知らせください',
    contact: 'さくら保育園（03-0000-1111）'
  },
  newsletter: {
    issueDate: '2026-12-01', volume: '12月号', title: 'さくらだより', greeting: '朝晩の冷えこみが厳しくなってきました。子どもたちは寒さに負けず元気に遊んでいます。',
    schedule: [{ date: '12日（土）', event: '発表会' }, { date: '24日（木）', event: 'クリスマス会' }],
    classes: [{ class: 'うさぎ組', text: '劇あそびに夢中です。' }, { class: 'りす組', text: '感触あそびを楽しんでいます。' }],
    health: '手洗い・うがいをご家庭でも。', food: 'だいこんのスープをつくりました。', requests: '発表会の衣装のご準備をお願いします。', closing: 'よいお年をお迎えください。'
  },
  event: {
    eventName: 'もちつき大会', date: '2026-12-18', time: '10:00〜11:30', place: '園庭', target: '全園児・保護者', purpose: '日本の伝統行事にふれ、季節を感じる。',
    program: [{ time: '10:00', item: 'はじまりの会', staff: '園長' }, { time: '10:15', item: 'もちつき', staff: '各担任' }],
    roles: '受付：主任／もちつき：担任', items: '臼・杵・もち米・ビニール手袋', safety: '杵の周りに立ち入り禁止の線を引く。のどに詰まらないよう、小さく切って配る。',
    rain: 'ホールで行う。', parentNote: '汚れてもよい服装でお越しください。', review: 'どの子も杵を持ててうれしそうだった。', changes: '雨のためホールで実施した。'
  },
  incident: {
    occurredAt: '2026-12-02T10:40', place: '園庭', category: '転倒・転落', level: 'ヒヤリハット（けがなし）', child: 'うさぎ組（2歳）',
    situation: 'すべり台の階段で足をすべらせそうになったが、近くの保育者が支えた。', response: 'すぐに体を支え、けががないことを確認した。',
    cause: '環境：朝露で階段がぬれていた。しくみ：朝の遊具点検で拭き取りの手順がなかった。', prevention: '朝の点検表に「階段の拭き取り」を加える（主任・来週から）。',
    parentContact: '降園時に担任から口頭で伝えた。', reporter: '先生 一郎'
  },
  minutes: {
    date: '2026-12-02', kind: '職員会議', attendees: '園長・主任・各担任', agenda: '発表会の役割分担', summary: '・各クラスの出し物を確認した\n・衣装は各クラスで用意する',
    decisions: '前日の準備は全員で行う。', todo: [{ task: '会場の飾りつけ', owner: 'ぱんだ組', due: '12月11日' }, { task: 'プログラムの印刷', owner: '主任', due: '12月9日' }],
    next: '12月16日（水）の職員会議'
  },
  custom: {
    date: '2026-12-02', subject: '園の連絡', body: '年末年始の休みの予定を職員に知らせる。'
  }
};

/** 独自の書式（WS-E：書式ごとの確認の流れ・CSV の見出し・件名からのタイトル） */
const customTemplate = {
  docType: 'custom', name: '避難訓練の記録',
  fields: [
    { key: 'date', label: '日付', type: 'date', required: true, locked: true },
    { key: 'subject', label: '件名', type: 'text', required: true },
    { key: 'drill', label: '訓練の種類', type: 'select', options: ['火災', '地震', '不審者', '水害'] },
    { key: 'minutes', label: '避難にかかった時間', type: 'text' },
    { key: 'body', label: '内容', type: 'textarea', required: true }
  ]
};
const customContent = { date: '2026-12-02', subject: '12月の避難訓練', drill: '地震', minutes: '3分20秒', body: '地震を想定し、園庭へ避難した。全員の安全を確認した。' };

/** 園だよりの「各クラスの様子」の列の名前・キーを変えた書式（WS-E：印刷で列のキーを決めつけない。spec 5.1） */
const newsletterRenamedColumns = [{ key: 'c1', label: '組' }, { key: 'c2', label: 'ようす' }];
const newsletterRenamedClasses = [{ c1: 'ひよこ組', c2: '名前を変えた列のようす★' }, { c1: 'ぱんだ組', c2: '雪だるまを作りました★' }];

/**
 * 書き出したもの（印刷・PDF・Word・ドキュメント・CSV）に、書いた値がすべて出ているかを確かめる（spec 6.4.9 の coverage）。
 *   text：書き出したものの文字 / values：書いた値（byType[docType] など） / fields：書式の項目（template.fields）
 *   opt.omit：わざと出さない項目のキー（例：保護者への連絡の「種類」は手紙の形では出さない）
 *   opt.only：この項目だけ確かめる（用紙の枠に合わせて印刷するときは、枠のある項目だけ）
 * → 出ていない値の一覧（「項目のキー：値」）。空なら全部出ている
 * 日付は「2026-12-02」か「2026年12月2日」（週のはじめは「11月30日（」でもよい）、日時は日付と「10:40」、月は「2026-12」か「2026年12月」。
 * 文章は1行ずつ、表はマスごとに確かめる
 */
function coverage(text, docType, values, fields, opt) {
  opt = opt || {};
  const omit = opt.omit || [];
  const only = opt.only || null;
  const missing = [];
  const has = s => text.indexOf(s) >= 0;
  const dateForms = (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
    if (!m) return [v];
    return [m[0], `${+m[1]}年${+m[2]}月${+m[3]}日`, `${+m[2]}月${+m[3]}日（`];
  };
  Object.keys(values).forEach(key => {
    if (omit.indexOf(key) >= 0 || (only && only.indexOf(key) < 0)) return;
    const f = (fields || []).find(x => x.key === key) || { key, type: 'text' };
    const v = values[key];
    if (v === '' || v === null || v === undefined) return;
    if (f.type === 'table' || Array.isArray(v)) {
      (v || []).forEach((r, i) => Object.keys(r || {}).forEach(k => {
        if (k === 'row' || !String(r[k] || '').trim()) return;
        String(r[k]).split('\n').map(x => x.trim()).filter(Boolean).forEach(line => { if (!has(line)) missing.push(`${key}[${i}].${k}：${line}`); });
      }));
      return;
    }
    const s = String(v);
    if (f.type === 'date') { if (!dateForms(s).some(has)) missing.push(`${key}：${s}`); return; }
    if (f.type === 'datetime') {
      const ok = dateForms(s.slice(0, 10)).some(has) && has(s.slice(11, 16));
      if (!ok) missing.push(`${key}：${s}`);
      return;
    }
    if (f.type === 'month') {
      const m = /^(\d{4})-(\d{2})/.exec(s);
      if (!(has(s) || (m && has(`${+m[1]}年${+m[2]}月`)))) missing.push(`${key}：${s}`);
      return;
    }
    s.split('\n').map(x => x.trim()).filter(Boolean).forEach(line => { if (!has(line)) missing.push(`${key}：${line}`); });
  });
  return missing;
}

/** わざと出さない項目（手紙の形の書き出しでは、保護者への連絡の「種類」は出さない。spec 6.4.9・design HD-01） */
const OMIT = { letter: { notice: ['kind'] } };

module.exports = { byType, customTemplate, customContent, newsletterRenamedColumns, newsletterRenamedClasses, coverage, OMIT };
