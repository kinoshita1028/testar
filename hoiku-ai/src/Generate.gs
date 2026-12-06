/**
 * ほいくAI — AIで書類の下書きを作る・文章を整える・音声や資料を文字にする
 *
 * AIに送るのは Ai.chat / Ai.transcribe だけで、何を送るか（send）を必ず書きます（spec 1.3）。
 * 名前の置き換えは Ai.chat の中で行うので、ここでは Mask.build で作って渡すだけです。
 * Ai.trusted で包む（置き換えない）のは、アプリが決めた文だけです：指示・書類の説明・形式の言葉と、DOC_TYPES にある書類の名前・項目の名前・選択肢・行の見出し・補足（fixedOr）。
 * 園や本部が書式に書いた文（書式の名前・独自の項目の名前・選択肢・表の行・補足・書き方）は、入力・参考資料・いまの内容と同じく置き換えます。
 * 名前は送る前に記号にし、答えの JSON を読む前に戻すので、選ぶ項目・表の行の見出しも元の名前で合わせられます。
 */
var Generate = (function () {

  /** AIへの決まった指示（「要確認」の書き方は spec 5.2 の「（要確認：○○）」にそろえる。Approval.scanMarkers が見つける形） */
  var BASE_RULES = [
    'あなたは、日本の保育園・認定こども園で働く人の書類作成を手伝う、経験豊富なアシスタントです。',
    '保育所保育指針・幼保連携型認定こども園教育・保育要領の考え方をふまえます。',
    '守ること：',
    '・保育者が話した・書いた内容と参考資料にある事実だけを使う。人数・時刻・出来事・子どもの発言など、入力にない事実を作らない。',
    '・足りない情報は空欄にするか「（要確認：○○）」の形で書き（○○は確かめること）、missing に挙げる。',
    '・日付・日時・時刻・年月・数字・選ぶ項目には「要確認」を書かない。わからないときは空欄にして missing に挙げる。',
    '・子どもを肯定的にとらえ、具体的に書く。診断のような表現や決めつけはしない。',
    '・[子ども1] [職員1] のような記号は名前の置き換えです。記号はそのまま使い、勝手に名前を作らない。',
    '・話し言葉の「えーと」「あの」などは取り除き、書き言葉に整える。'
  ].join('\n');

  function facilityInfo(facilityId) {
    var f = Db.get('facilities', facilityId) || {};
    return f;
  }

  function classInfo(classId) {
    if (!classId) return null;
    return Db.all('classes').filter(function (c) { return c.id === classId; })[0] || null;
  }

  /** 印刷枠の大きさから、入る文字数の目安を出す */
  function capacity(tpl, key) {
    var boxes = (tpl.print && tpl.print.boxes || []).filter(function (b) { return b.field === key && (b.row === null || b.row === undefined); });
    if (!boxes.length) return 0;
    var b = boxes[0];
    var pt = 9 * 0.3528; // 9ポイント相当のmm
    var perLine = Math.floor(b.w / pt);
    var lines = Math.floor(b.h / (pt * 1.4));
    return Math.max(10, Math.floor(perLine * lines * 0.85));
  }

  /* ---------- 計画と振り返り（2段階の書類。spec 1.1-11・2.5） ----------
   * 段階のある書類（週案・月案・行事）は、記録の段階（stage）で AI に書かせる項目を分けます。
   *  ・計画（新しい記録・stage が review でない）：「振り返りで書く項目・列」（stage:'review'）は AI に頼まず、答えにも入れない
   *  ・振り返り（計画の確認が済んだ記録）：「振り返りで書く項目・列」だけを頼む。計画の項目・列は今の内容のまま
   * 段階のない書類は、今までどおりすべての項目
   */
  var REVIEW_HINT = '振り返りで書く（実際にあったこと）。入力に情報がなければ空欄';
  var REVIEW_NOTE = '（この書類は計画の確認が済んでいます。上の「振り返りで書く項目」だけを、実際にあったことから書いてください。計画の項目は返さないでください）';

  /**
   * 記録の段階：'' ＝段階のない書類、'plan'、'review'（記録は見られるものだけ。見られなければ NOT_FOUND）。
   * 計画が確認済み（planLocked。WS-A：確認済みで stage がまだ plan のときも）なら、書けるのは振り返りなので 'review'
   * （画面の Review.stage と同じ決まり）
   */
  function stageOf(p, ctx, dt) {
    if (!dt.stages || !dt.stages.length) return '';
    if (!p.recordId) return 'plan';
    var rec = Records.get({ id: p.recordId }, ctx);
    return rec && rec.docType === p.docType && (rec.stage === 'review' || rec.planLocked) ? 'review' : 'plan';
  }

  /** その段階で AI に頼む表の列 */
  function colsFor(f, stage) {
    var cols = f.columns || [];
    if (!stage || f.stage === 'review') return cols;
    return cols.filter(function (c) { return stage === 'review' ? c.stage === 'review' : c.stage !== 'review'; });
  }

  /** その段階で AI に頼む項目か */
  function inDraft(f, stage) {
    if (!stage) return true;
    if (stage === 'plan') return f.stage !== 'review' && (f.type !== 'table' || colsFor(f, stage).length > 0);
    return f.stage === 'review' || (f.type === 'table' && colsFor(f, stage).length > 0);
  }

  /* ---------- アプリが決めた文（置き換えない部分。spec 1.3・I1） ---------- */
  var fixedSet = null;
  /** DOC_TYPES にある文：書類の名前・標準の書式の名前・項目の名前・選択肢・行の見出し・列の名前・補足・書き方 */
  function fixedWords() {
    if (fixedSet) return fixedSet;
    var s = {};
    var add = function (x) { x = U.str(x); if (x) s[x] = true; };
    Object.keys(DOC_TYPES).forEach(function (k) {
      var dt = DOC_TYPES[k];
      add(dt.label);
      add(dt.label + '（標準）');
      (dt.fields || []).forEach(function (f) {
        add(f.label); add(f.hint); add(f.aiHint);
        (f.options || []).forEach(add);
        (f.rows || []).forEach(add);
        (f.columns || []).forEach(function (c) { add(c.label); });
      });
    });
    fixedSet = s;
    return s;
  }
  /**
   * 書式から来た文：アプリが決めた文と同じなら置き換えない印をつけ、園や本部が書いた文はそのまま返す（Ai.chat が名前を置き換える）。
   * 独自の書式の「担当」の選択肢（職員の名前）や、子どもごとの表の行（子どもの名前）が、そのままAIの会社に送られないように
   */
  function fixedOr(text) {
    text = U.str(text);
    return Object.prototype.hasOwnProperty.call(fixedWords(), text) ? Ai.trusted(text) : text;
  }

  /* ---------- 形のある項目（日付・日時・年月・時刻・数字・選ぶ項目。spec 5.2・I6） ---------- */
  var TYPE_WORD = { date: '日付', datetime: '日時', month: '年月', time: '時刻', number: '数字', select: '選べる答えのどれか' };
  var TYPED_HINT = 'わからないときは空にして missing に書く（値に「要確認」を入れない）';
  var FORMAT_WORD = {
    date: '日付 YYYY-MM-DD', datetime: '日時 YYYY-MM-DDTHH:MM', month: '年月 YYYY-MM', time: '時刻 HH:MM', number: '数字だけ', text: '1行の短い文字'
  };

  /**
   * AIに頼む項目の説明。形式の言葉はアプリが決めた文なので置き換えない（Ai.trusted）。
   * 項目の名前・選択肢・表の行と列の名前・補足・書き方は、書式から来た文なので fixedOr（アプリが決めた文と同じときだけ置き換えない）
   */
  function describeFields(tpl, stage) {
    var T = Ai.trusted, F = fixedOr;
    return tpl.fields.filter(function (f) { return inDraft(f, stage); }).map(function (f) {
      var s = T('- key: "' + f.key + '" ／ 名前: ') + F(f.label);
      if (f.type === 'table') {
        s += T(' ／ 形式: 表（配列）。各行は {' + (f.rows ? '"row": 行の見出し, ' : '')) + colsFor(f, stage).map(function (c) {
          return T('"' + c.key + '": ') + F(c.label) + (stage === 'review' && c.stage === 'review' ? T('（' + REVIEW_HINT + '）') : '');
        }).join(T(', ')) + T('}');
        if (f.rows) s += T(' ／ 行は「') + f.rows.map(F).join(T('・')) + T('」の順で ' + f.rows.length + '行（"row" には行の見出しをそのまま入れる）');
      } else if (f.type === 'select') {
        s += T(' ／ 形式: 次のどれか1つ（') + (f.options || []).map(F).join(T('、')) + T('）');
      } else {
        s += T(' ／ 形式: ' + (FORMAT_WORD[f.type] || '文章（改行可）'));
      }
      var more = '';
      if (TYPE_WORD[f.type]) more += ' ／ ' + TYPED_HINT;
      var cap = capacity(tpl, f.key);
      if (cap) more += ' ／ 目安: ' + cap + '字以内（印刷枠に入る量）';
      if (f.required) more += ' ／ 必須';
      if (stage === 'review' && f.stage === 'review') more += ' ／ ' + REVIEW_HINT;
      if (more) s += T(more);
      if (f.hint) s += T(' ／ 補足: ') + F(f.hint);
      if (f.aiHint) s += T(' ／ 書き方: ') + F(f.aiHint);
      return s;
    }).join('\n');
  }

  /** 全角の数字・記号を半角に（「１２月１日」「１０：３０」） */
  function half(s) {
    return U.str(s).replace(/[０-９Ａ-Ｚａ-ｚ：／．－，＋]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[　 ]/g, ' ');
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) {
    y = Number(y); m = Number(m); d = Number(d);
    if (!(y >= 1900 && y <= 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return '';
    var t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return '';
    return y + '-' + pad2(m) + '-' + pad2(d);
  }
  /**
   * 年の書いていない「12月1日」：基準の日（記録の日付）にいちばん近い年にする（前の年・同じ年・次の年から選ぶ。年末の「1月5日」は次の年）。
   * 文の中の数字から年を推し量ることはしない（spec 5.2）
   */
  function nearestYmd(m, d, base) {
    var b = U.dateUtc(base);
    if (!b) return '';
    var by = b.getUTCFullYear(), best = '', bestDiff = Infinity;
    [by - 1, by, by + 1].forEach(function (y) {
      var s = ymd(y, m, d);
      if (!s) return;
      var diff = Math.abs(U.dateUtc(s).getTime() - b.getTime());
      if (diff < bestDiff) { bestDiff = diff; best = s; }
    });
    return best;
  }
  var DOW = '(?:[（(]\\s*[月火水木金土日](?:曜日?)?\\s*[）)])?';
  var REL_DAYS = { '今日': 0, '本日': 0, 'きょう': 0, '昨日': -1, 'きのう': -1, '明日': 1, 'あした': 1, 'あす': 1, '一昨日': -2, 'おととい': -2 };
  var DATE_RE = new RegExp('^(\\d{4})\\s*[-/.年]\\s*(\\d{1,2})\\s*[-/.月]\\s*(\\d{1,2})\\s*日?\\s*' + DOW + '$');
  var MD_RE = new RegExp('^(\\d{1,2})\\s*[/月]\\s*(\\d{1,2})\\s*日?\\s*' + DOW + '$');
  var DATE_HEAD = new RegExp('^(\\d{4}\\s*[-/.年]\\s*\\d{1,2}\\s*[-/.月]\\s*\\d{1,2}\\s*日?|\\d{1,2}\\s*[/月]\\s*\\d{1,2}\\s*日?|' +
    Object.keys(REL_DAYS).join('|') + ')\\s*' + DOW + '\\s*(?:T|の)?\\s*');

  /** 日付 → 'YYYY-MM-DD'（読めなければ ''） */
  function parseDate(s, base) {
    s = s.trim();
    var m = DATE_RE.exec(s);
    if (m) return ymd(m[1], m[2], m[3]);
    m = MD_RE.exec(s);
    if (m) return nearestYmd(Number(m[1]), Number(m[2]), base);
    if (Object.prototype.hasOwnProperty.call(REL_DAYS, s) && U.dateUtc(base)) return U.addDays(base, REL_DAYS[s]);
    return '';
  }
  /** 時刻 → 'HH:MM'（「10:30」「10時半」「午後3時」。「10時半ごろ」のような書き方は読まない） */
  function parseTime(s) {
    s = s.trim();
    var ampm = '';
    var a = /^(午前|午後|AM|PM|am|pm)\s*/.exec(s);
    if (a) { ampm = /午後|pm/i.test(a[1]) ? 'pm' : 'am'; s = s.slice(a[0].length); }
    var h, mi;
    var m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
    if (m) { h = Number(m[1]); mi = Number(m[2]); }
    else {
      m = /^(\d{1,2})\s*時\s*(?:(\d{1,2})\s*分|(半))?$/.exec(s);
      if (!m) return '';
      h = Number(m[1]);
      mi = m[3] ? 30 : (m[2] ? Number(m[2]) : 0);
    }
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    if (h > 23 || mi > 59) return '';
    return pad2(h) + ':' + pad2(mi);
  }
  /** 日時 → 'YYYY-MM-DDTHH:MM'。時刻だけなら基準の日と合わせる。日付だけ（時刻がない）は読まない（時刻を作らない） */
  function parseDateTime(s, base) {
    s = s.trim();
    var dm = DATE_HEAD.exec(s);
    var date, rest;
    if (dm) { date = parseDate(dm[1], base); rest = s.slice(dm[0].length); }
    else { date = U.dateUtc(base) ? base : ''; rest = s; }
    if (!date || !rest) return '';
    var t = parseTime(rest.replace(/(?:\+09:?00|\s*JST)$/, ''));
    return t ? date + 'T' + t : '';
  }
  /** 年月 → 'YYYY-MM'（「12月」は基準の月にいちばん近い年。半年ちょうどのときは先の年） */
  function parseMonth(s, base) {
    s = s.trim();
    var m = /^(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*月?$/.exec(s);
    if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[1]) >= 1900 && Number(m[1]) <= 2200 ? m[1] + '-' + pad2(Number(m[2])) : '';
    var b = U.dateUtc(base);
    if (!b) return '';
    var baseIdx = b.getUTCFullYear() * 12 + b.getUTCMonth();
    var rel = { '今月': 0, '来月': 1, '先月': -1, '前月': -1 };
    var idx = null;
    if (Object.prototype.hasOwnProperty.call(rel, s)) idx = baseIdx + rel[s];
    else {
      m = /^(\d{1,2})\s*月$/.exec(s);
      if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) return '';
      var best = null;
      [-1, 0, 1].forEach(function (dy) {
        var cand = (b.getUTCFullYear() + dy) * 12 + Number(m[1]) - 1;
        var d1 = Math.abs(cand - baseIdx), d0 = best === null ? Infinity : Math.abs(best - baseIdx);
        if (d1 < d0 || (d1 === d0 && cand > best)) best = cand;
      });
      idx = best;
    }
    return Math.floor(idx / 12) + '-' + pad2(idx % 12 + 1);
  }
  var UNITS = /^(?:名|人|個|枚|回|分|秒|時間|日|日間|歳|才|か月|ヶ月|カ月|週|cm|mm|m|km|kg|g|ml|mL|l|L|℃|度|%|％|円|件|本|冊|台|杯|口|点|組)?$/;
  /** 数字 → '12'（「１２名」も。単位のほかに言葉がついたもの（「約12名」「12名ほど」）は読まない） */
  function parseNumber(s) {
    var m = /^([+-]?\d+(?:\.\d+)?)\s*(.*)$/.exec(s.trim().replace(/,/g, ''));
    if (!m || !UNITS.test(m[2].trim())) return '';
    return String(Number(m[1]));
  }
  /** 打ち消しの言葉（「ありません」「なし」「不要」など） */
  var NEG = /ない|無い|なし|無し|ません|なかった|いいえ|不要|せず/;
  /**
   * 選ぶ項目：そのまま・全角半角や空白のちがい・一部が合うもの（合うものが1つだけのとき）。
   * 一部が合うものは、答えが2字以上・選択肢が2字以上のときだけ。打ち消しのある答え（「ありません」）は、打ち消しのない選択肢（「あり」）にしない
   */
  function pickOption(options, raw) {
    var s = raw.replace(/^[「『"]+|[」』"]+$/g, '').trim();
    if (!s) return '';
    if (options.indexOf(s) >= 0) return s;
    var flat = function (x) { return half(x).replace(/\s+/g, ''); };
    var hs = flat(s);
    var same = options.filter(function (o) { return flat(o) === hs; });
    if (same.length === 1) return same[0];
    var neg = NEG.test(s);
    var fits = function (o) { return !neg || NEG.test(o); };
    if (hs.length >= 2) {
      var inOpt = options.filter(function (o) { return fits(o) && flat(o).indexOf(hs) >= 0; });
      if (inOpt.length === 1) return inOpt[0];
    }
    var inAns = options.filter(function (o) { var fo = flat(o); return fo.length >= 2 && fits(o) && hs.indexOf(fo) >= 0; });
    if (inAns.length === 1) return inAns[0];
    return '';
  }

  /**
   * AIの答えを項目の形にそろえる（spec 5.2）→ { value, ok, raw }
   *  date → YYYY-MM-DD（YYYY-MM-DD・YYYY/M/D・「12月1日」・「今日」「昨日」）
   *  datetime → YYYY-MM-DDTHH:MM（「YYYY-MM-DD HH:MM」・T のある形・「10時半」は baseDate の日）
   *  month → YYYY-MM（YYYY-MM・「12月」）／ time → HH:MM（HH:MM・「10時半」）／ number → 数字（全角も）／ select → 選択肢の文字
   * 年は文から推し量らない（年のない日付は baseDate にいちばん近い年）。読めないときは value が空で ok:false（値を作らない）。
   * 「要確認」「確認中」が入った値は、形のある項目では読めないものとする。文章の項目は value をそのまま返す
   */
  function normalize(field, value, baseDate) {
    var t = field && field.type;
    if (value === undefined || value === null) return { value: '', ok: true, raw: '' };
    if (!TYPE_WORD[t]) {
      // 文章の項目：AIが配列で返したら1行ずつに（「・」の箇条書きなど）
      var text = Array.isArray(value) ? value.map(function (x) { return typeof x === 'object' && x ? JSON.stringify(x) : U.str(x); }).join('\n')
        : (typeof value === 'object' ? JSON.stringify(value) : U.str(value));
      return { value: text, ok: true, raw: text };
    }
    if (typeof value === 'object') return { value: '', ok: false, raw: U.truncate(JSON.stringify(value), 200) };
    var raw = U.str(value).trim();
    if (!raw) return { value: '', ok: true, raw: '' };
    var b = U.str(baseDate).trim();
    var base = /^\d{4}-\d{2}-\d{2}/.test(b) ? b.slice(0, 10) : (/^\d{4}-\d{2}$/.test(b) ? b + '-01' : '');
    var s = half(raw);
    var out = '';
    if (/要確認|確認中/.test(raw)) out = '';
    else if (t === 'date') out = parseDate(s, base);
    else if (t === 'datetime') out = parseDateTime(s.replace(/^(\d{4}-\d{2}-\d{2})T/, '$1 '), base);
    else if (t === 'month') out = parseMonth(s, base);
    else if (t === 'time') out = parseTime(s);
    else if (t === 'number') out = parseNumber(s);
    else if (t === 'select') out = pickOption(field.options || [], raw);
    return out ? { value: out, ok: true, raw: raw } : { value: '', ok: false, raw: raw };
  }

  /** 形にできなかった値の「確かめること」（spec 5.2 の書き方） */
  function typedMissing(f, raw) {
    return f.label + '：AIの答え『' + U.truncate(raw, 40) + '』を' + TYPE_WORD[f.type] + 'にできませんでした（要確認）';
  }

  /**
   * 形にできなかった答えから「ごろ」「くらい」「約」「（要確認…）」を外すと読めるときの値（「10時半ごろ」→ 10:30）。
   * 値には入れず、画面で「12/1 10:30 にする」のボタンにするだけ（使う人が押して決める。spec 5.2 の「値は空のまま」は変えない）。
   * 選ぶ項目は出さない（読みちがえると意味が変わるため）。読めなければ ''
   */
  var LOOSE_NOTE = /[（(]\s*(?:要確認|確認中)[^）)]*[）)]/g;
  var LOOSE_HEAD = /^(?:約|およそ|だいたい|大体|おおよそ)\s*/;
  var LOOSE_TAIL = /\s*(?:ごろ|頃|くらい|ぐらい|位|前後|すぎ|過ぎ|ほど|程度|程)$/;
  function looseValue(field, raw, baseDate) {
    if (!field || field.type === 'select' || !TYPE_WORD[field.type]) return '';
    var s = U.str(raw).replace(LOOSE_NOTE, '').trim().replace(LOOSE_HEAD, '').replace(LOOSE_TAIL, '').trim();
    if (!s || s === U.str(raw).trim() || /要確認|確認中/.test(s)) return '';
    var n = normalize(field, s, baseDate);
    return n.ok ? n.value : '';
  }

  /** いろいろな「要確認」の書き方をそろえる（Approval.normalizeMarkers。WS-A が中身を作る。ないときはそのまま） */
  function markers(text) {
    text = U.str(text);
    try { return typeof Approval !== 'undefined' && Approval.normalizeMarkers ? U.str(Approval.normalizeMarkers(text)) : text; } catch (e) { return text; }
  }

  /** 行の見出しをくらべる形に（「火曜日」「火（12/2）」→「火」。空白のちがいは見ない：「山田 はな」と「山田はな」） */
  function rowKey(s) {
    return half(U.str(s)).replace(/[（(][^）)]*[）)]/g, '').replace(/曜日?$/, '').replace(/\s+/g, '');
  }

  /**
   * 表の答えを項目の形にする。
   * 行の見出しが決まっている表（週案の曜日など）は、見出しで行を合わせる（「火」の答えは火曜の行へ）。
   * 見出しがどれにも合わないときだけ、上からの順番で入れる（spec 5.2）。
   * 段階のある書類：その段階で AI に頼まない列は、今の内容（cur）のまま
   */
  function tableValue(f, v, stage, cur) {
    if (!Array.isArray(v)) return null;
    var curRows = Array.isArray(cur) ? cur : [];
    var asked = colsFor(f, stage).map(function (c) { return c.key; });
    var cell = function (row, c) {
      if (!row || typeof row !== 'object') return '';
      return markers(U.str(row[c.key] !== undefined ? row[c.key] : row[c.label]));
    };
    var build = function (src, c0, label) {
      var o = {};
      if (label !== undefined) o.row = label;
      (f.columns || []).forEach(function (c) {
        o[c.key] = asked.indexOf(c.key) >= 0 ? cell(src, c) : U.str(c0 && c0[c.key]);
      });
      return o;
    };
    if (!f.rows || !f.rows.length) return v.map(function (row, i) { return build(row, curRows[i]); });
    var find = function (label) {
      var k = rowKey(label);
      if (!k) return -1;
      for (var i = 0; i < f.rows.length; i++) if (rowKey(f.rows[i]) === k) return i;
      return -1;
    };
    var labelOf = function (row) {
      if (!row || typeof row !== 'object') return '';
      return U.str(row.row !== undefined ? row.row : (row['曜日'] !== undefined ? row['曜日'] : row['行']));
    };
    var slots = [], byLabel = false;
    v.forEach(function (row) {
      var i = find(labelOf(row));
      if (i >= 0 && !slots[i]) { slots[i] = row; byLabel = true; }
    });
    if (!byLabel) slots = v.slice(0, f.rows.length);
    else {
      // 見出しのない行は、その順番の行が空いていれば入れる（見出しがあるのにどの行にも合わないもの・2つめの同じ行は入れない）
      v.forEach(function (row, j) { if (!labelOf(row).trim() && j < f.rows.length && !slots[j]) slots[j] = row; });
    }
    return f.rows.map(function (label, i) {
      var c0 = curRows.filter(function (r) { return r && rowKey(r.row) === rowKey(label); })[0] || curRows[i];
      return build(slots[i], c0, label);
    });
  }

  /** 参考資料を文にする → { texts: [{ title, text }], refs: { records, materials, texts, dropped } }（dropped＝見られないため外した数） */
  function resolveRefs(refs, ctx) {
    var texts = [];
    var info = { records: [], materials: [], texts: 0, dropped: 0 };
    var total = 0;
    (Array.isArray(refs) ? refs : []).forEach(function (r) {
      if (!r || typeof r !== 'object' || total > 24000) return;
      var t = '';
      if (r.kind === 'record') {
        var ids = (Array.isArray(r.ids) ? r.ids : (r.id ? [r.id] : [])).slice(0, 40).map(U.str);
        var at = Records.asText(ctx, ids, ids.length > 10 ? 700 : 3000);
        t = U.str(at && at.text);
        info.dropped += Number(at && at.dropped) || 0;
        info.records = info.records.concat(ids);
      } else if (r.kind === 'material') {
        (Array.isArray(r.ids) ? r.ids : [r.id]).forEach(function (id) {
          var m = Db.get('materials', id);
          if (m && !m.deleted && (m.facilityId === 'ALL' || ctx.facilities.indexOf(m.facilityId) >= 0)) {
            t += '【資料】' + m.title + '\n' + U.truncate(m.text || m.summary, 6000) + '\n';
            info.materials.push(U.str(id));
          } else info.dropped++;
        });
      } else if (r.kind === 'text') {
        t = (r.title ? '【' + r.title + '】\n' : '') + U.truncate(r.text, 12000);
        info.texts++;
      }
      if (t) {
        texts.push({ title: U.str(r.label || r.title || '参考資料'), text: t });
        total += t.length;
      }
    });
    return { texts: texts, refs: info };
  }

  function copy(o, more) {
    var x = {};
    Object.keys(o).forEach(function (k) { x[k] = o[k]; });
    Object.keys(more || {}).forEach(function (k) { x[k] = more[k]; });
    return x;
  }

  /**
   * 書類の下書き
   * p: { docType, templateId, facilityId, classId, date, input, instruction, refs, current, fillMode, recordId }
   * → { fields, title, missing（形にできなかった値も）, note, masked, maskOn, rawTyped, suggestTyped（「ごろ」などを外すと読める値。画面のボタン用）, refsDropped, stage }
   */
  function draft(p, ctx) {
    var facilityId = p.facilityId || ctx.facilityId;
    Auth.assertFacility(ctx, facilityId);
    var dt = DOC_TYPES[p.docType];
    if (!dt) throw new AppError('書類の種類が正しくありません。');
    var tpl = Templates.resolve(p.docType, facilityId, p.templateId, ctx);
    var stage = stageOf(p, ctx, dt);
    var fac = facilityInfo(facilityId);
    var cls = classInfo(p.classId);
    var rr = resolveRefs(p.refs, ctx);
    var refs = rr.texts;
    var date = /^\d{4}-\d{2}-\d{2}$/.test(U.str(p.date)) ? p.date : '';

    var input = U.str(p.input).trim();
    var instruction = U.str(p.instruction).trim();
    if (!input && !refs.length && !instruction) {
      throw new AppError('話した内容やメモ、参考にする資料のどれかを入れてください。');
    }
    var current = p.current && typeof p.current === 'object' && Object.keys(p.current).some(function (k) { return U.norm(p.current[k]).replace(/[\[\]{}",:]|row/g, '').trim(); }) ? p.current : null;

    // アプリが決めた部分だけ Ai.trusted で包む（入力・参考資料・いまの内容・園の方針・書式に園が書いた文は、名前を置き換える）
    var T = Ai.trusted;
    var lines = [];
    lines.push(T('# 作る書類\n' + dt.label + '（書式：') + fixedOr(tpl.name) + T('）\n\n# 書き方のポイント\n' + dt.guide + '\n\n# 園・クラスの情報'));
    lines.push(T('園：') + (fac.name || '') + (fac.kind ? '（' + fac.kind + '）' : ''));
    if (fac.policy) lines.push(T('保育方針：') + U.truncate(fac.policy, 600));
    if (cls) lines.push(T('クラス：') + cls.name + (cls.age ? '（' + cls.age + '）' : '') + (cls.count ? '・' + cls.count + '名' : ''));
    if (date) lines.push(T('日付：' + U.dateJa(date) + '（' + date + '）'));
    lines.push('');
    lines.push(T('# 項目（この key で返す）\n') + describeFields(tpl, stage));
    if (stage === 'review') lines.push(T(REVIEW_NOTE));
    if (refs.length) {
      lines.push('');
      lines.push(T('# 参考資料'));
      refs.forEach(function (r) { lines.push(T('## ') + r.title); lines.push(r.text); });
    }
    if (current) {
      lines.push('');
      lines.push(T('# いま書かれている内容'));
      lines.push(JSON.stringify(current));
      lines.push(T(p.fillMode === 'all' && stage !== 'review'
        ? '（新しい入力をふまえて、全体を書き直してください）'
        : '（すでに書かれている項目はそのまま返し、空いている項目と、新しい入力で追記すべき項目だけを書いてください）'));
    }
    lines.push('');
    lines.push(T('# 保育者が話した・書いた内容'));
    lines.push(input || T('（なし。参考資料から作ってください）'));
    if (instruction) {
      lines.push('');
      lines.push(T('# 追加の指示'));
      lines.push(instruction);
    }
    lines.push('');
    lines.push(T('# 出力\nJSONオブジェクトだけを返してください。形式：{"fields": {各key: 値}, "title": "書類の短いタイトル（不要なら空）", "missing": ["確認が必要なこと"], "note": "保育者へのひとこと（任意・50字以内）"}'));

    // 置き換えの範囲：その園と、その人が扱える園（ほかの園の子の名前が入力に出ても送らない。spec 1.3）
    var scope = Mask.scope(ctx, facilityId);
    var messages = [
      { role: 'system', content: T(BASE_RULES) },
      { role: 'user', content: lines.join('\n') }
    ];
    var log = { feature: dt.label + 'の下書き', facilityId: facilityId, input: input, refId: p.recordId || '', refs: rr.refs };
    var res;
    try {
      res = Ai.chat(messages, { feature: 'draft', json: true, send: { mask: Mask.build(scope), facilityIds: scope } });
    } catch (e) {
      Logs.ai(ctx, copy(log, { instruction: instruction, err: e }));
      throw e;
    }
    var data;
    try {
      data = U.extractJson(res.text);
    } catch (e2) {
      Logs.ai(ctx, copy(log, { instruction: instruction, output: res.text, res: res, err: e2 }));
      throw e2;
    }
    var fields = data && typeof data.fields === 'object' && data.fields ? data.fields : {};
    var curContent = p.current && typeof p.current === 'object' ? p.current : {};
    var baseDate = date || U.today();
    var out = {}, rawTyped = {}, suggestTyped = {}, typedFail = [];
    tpl.fields.forEach(function (f) {
      if (!inDraft(f, stage)) return;
      var v = fields[f.key];
      if (v === undefined || v === null) return;
      if (f.type === 'table') {
        var rows = tableValue(f, v, stage, curContent[f.key]);
        if (rows) out[f.key] = rows;
        return;
      }
      var n = normalize(f, v, baseDate);
      if (!n.ok) {
        rawTyped[f.key] = n.raw;
        typedFail.push(typedMissing(f, n.raw));
        var loose = looseValue(f, n.raw, baseDate);
        if (loose) suggestTyped[f.key] = loose;
      }
      out[f.key] = TYPE_WORD[f.type] ? n.value : markers(n.value);
    });
    var dk = dt.dateKey;
    var dateField = tpl.fields.filter(function (f) { return f.key === dk; })[0];
    // 日付・年月の項目だけ、記録の日付で埋める（日時の項目は時刻を作らないため埋めない）
    if (dateField && (dateField.type === 'date' || dateField.type === 'month') && inDraft(dateField, stage) && !out[dk] && !rawTyped[dk] && date) {
      out[dk] = dateField.type === 'month' ? date.slice(0, 7) : date;
    }
    var missing = typedFail.concat((Array.isArray(data.missing) ? data.missing : []).map(String).slice(0, 10));
    Logs.ai(ctx, copy(log, {
      instruction: 'AIで' + dt.label + 'の下書きを作る' + (instruction ? '／指示：' + instruction : '') + (refs.length ? '／参考：' + refs.map(function (r) { return r.title; }).join('、') : ''),
      output: JSON.stringify({ fields: out, missing: missing }, null, 1), res: res
    }));
    return {
      fields: out, title: U.str(data.title), missing: missing, note: U.str(data.note),
      masked: res.sent.masked, maskOn: res.sent.maskOn, rawTyped: rawTyped, suggestTyped: suggestTyped, refsDropped: rr.refs.dropped, stage: stage,
      tokensLeft: !!res.tokensLeft
    };
  }

  /** 文章の整え方（{lang} は翻訳する言葉、{n} は字数） */
  var REFINE = {
    polish: '誤字脱字や言い回しを直し、読みやすく整えてください。内容（事実）は変えないでください。',
    shorten: '大事な点を残して、短くまとめてください。',
    expand: '入力にない事実は加えずに、表現を具体的にし、保育者の意図や子どもの育ちの視点を補ってください。',
    soften: '保護者が受け取りやすい、やわらかく温かい表現にしてください。',
    formal: '失礼のない、ていねいな表現にしてください（かたくなりすぎないように）。',
    easy: '日本語が得意でない保護者にも伝わる「やさしい日本語」にしてください。一文を短く、むずかしい言葉は言いかえ、漢字にはひらがなで読みがなを（ ）で添えてください。日時・持ち物は箇条書きに。',
    translate: '次の言語に翻訳してください：{lang}。日付・時刻・持ち物・金額は正確に。園の名前や行事名は意味が伝わるように。',
    fit: '{n}字以内に収まるように要約してください。大事な事実は残してください。',
    positive: '子どもの姿を肯定的にとらえた表現に言いかえてください。事実は変えないでください。'
  };

  /** 画面から来た園は、その人が扱える園のときだけ（ほかは自分の園） */
  function ownFacility(ctx, fid) {
    if (fid && ctx.facilities.indexOf(fid) >= 0) return fid;
    return ctx.facilityId || '';
  }

  /** 文章を整える */
  function refine(p, ctx) {
    var text = U.str(p.text);
    if (!text.trim()) throw new AppError('整える文章がありません。');
    var facilityId = ownFacility(ctx, p.facilityId);
    var T = Ai.trusted;
    var n = Math.max(10, Math.min(5000, Number(p.maxChars) || 200));
    var tmpl = (REFINE[p.action] || REFINE.polish).replace('{n}', String(n));
    var lang = U.str(p.lang).trim() || '英語';
    // 決まった指示は置き換えない。画面から来た言葉（翻訳する言葉・欄の名前）は、ほかの文と同じく置き換える
    var how = tmpl.split('{lang}').map(function (x) { return T(x); }).join(lang);
    if (p.action === 'shorten' && p.maxChars) how += T('（' + n + '字以内）');
    var label = (DOC_TYPES[p.docType] || {}).label || '';
    var fieldLabel = U.str(p.fieldLabel).trim();
    // 欄の名前は画面から来る。アプリが決めた項目の名前（DOC_TYPES）と同じときだけ置き換えない。独自の書式の項目の名前（園が書いた文）は置き換える
    var prompt = [
      (label ? T('「' + label + '」の') : '') + (fieldLabel ? T('「') + fixedOr(fieldLabel) + T('」の欄の') : '') + T('文章です。'),
      how,
      T('整えた文章だけを返してください。説明や前置きは不要です。'),
      '',
      T('---'),
      text
    ].join('\n');
    var scope = Mask.scope(ctx, facilityId);
    var instruction = tmpl.replace('{lang}', lang) + (p.fieldLabel ? '（' + p.fieldLabel + '）' : '');
    var res;
    try {
      res = Ai.chat([{ role: 'system', content: T(BASE_RULES) }, { role: 'user', content: prompt }], { feature: 'refine', send: { mask: Mask.build(scope), facilityIds: scope } });
    } catch (e) {
      Logs.ai(ctx, { feature: '文章を整える', facilityId: facilityId, instruction: instruction, input: text, err: e, refId: p.recordId || '' });
      throw e;
    }
    var out = res.text.trim().replace(/^---\s*/, '');
    Logs.ai(ctx, { feature: '文章を整える', facilityId: facilityId, instruction: instruction, input: text, output: out, res: res, refId: p.recordId || '' });
    return { text: out, maskOn: res.sent.maskOn, tokensLeft: !!res.tokensLeft };
  }

  /**
   * 録音した音声を文字にする。録音はそのままAIの会社に送るので（名前の置き換えはできない）、
   * 法人の設定 useAudioAI と、使う人がその場で選んだこと（consent:true）が要る（spec 1.3。前の版の画面は consent を送らないので断る）
   */
  function transcribe(p, ctx) {
    if (!Settings.bool('useAudioAI')) throw new AppError(ERROR_TEXT.AUDIO_OFF, 'AUDIO_OFF');
    if (p.consent !== true) throw new AppError(ERROR_TEXT.NEEDS_CONSENT, 'NEEDS_CONSENT', { kind: 'audio' });
    // ブラウザの録音は 'data:audio/webm;codecs=opus;base64,…' のように付け足しがつくので、それも読めるようにする
    var d = U.dataUrl(p.dataUrl);
    if (!d || !d.data) throw new AppError('音声を読み取れませんでした。もう一度録音してください。');
    var mime = Ai.audioMime(d.mime, p.name);
    var ext = { 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/webm': 'webm' }[mime] || 'webm';
    var bytes = Utilities.base64Decode(d.data);
    var kb = Math.round(bytes.length / 1024);
    if (bytes.length < 200) throw new AppError('音声が短すぎました。もう一度お試しください。');
    var blob = Utilities.newBlob(bytes, mime, 'voice.' + ext);
    var label = '音声 ' + (p.seconds ? Math.round(p.seconds) + '秒' : '') + '（' + kb + 'KB・' + mime + '）';
    var facilityId = ownFacility(ctx, p.facilityId);
    var res;
    try {
      // 録音の中身（bytes・base64）はここで1回だけ作って渡す（大きい録音で getBytes() を何度も呼ばないように）
      res = Ai.transcribe(blob, { send: { audio: 'consented', facilityIds: facilityId ? [facilityId] : [] }, bytes: bytes, base64: d.data });
    } catch (e) {
      Logs.ai(ctx, { feature: '音声の文字起こし', facilityId: facilityId, instruction: '録音を文字にする', input: label, err: e });
      throw e;
    }
    Logs.ai(ctx, { feature: '音声の文字起こし', facilityId: facilityId, instruction: '録音を文字にする', input: label, output: res.text, res: res });
    return { text: res.text };
  }

  /** マイクが使えなかったことを残す間隔（同じ人・同じ種類は、この時間に1行だけ） */
  var MIC_FAIL_SEC = 600;
  /**
   * マイクが使えなかったことを操作ログに残す（spec 5.3。画面の Voice.report から。1つの画面で同じわけは1回だけ届く）。
   * 残すのは端末と開き方のようすだけ（声・文・画面の中身・URL は受けとらない）。書類には書かないので、だれでも呼べる。
   * 操作ログが増えすぎないように、サーバーでも同じ人・同じ種類（kind）は10分に1行だけ（CacheService。使えないときは毎回残す）
   * p: { kind: 'live'|'record'|'file'|'probe'（はじめに調べた時点で使えない）, error, policy: true|false|null, perm, env: { ios, android, desktop, inSites, embedded, frameDepth } }
   * → { ok: true, logged: true|false }
   */
  function micFail(p, ctx) {
    p = p || {};
    var env = p.env || {};
    var word = function (v, n) { return U.str(v).replace(/[^A-Za-z0-9_-]/g, '').slice(0, n || 40); };
    var kind = ['live', 'record', 'file', 'probe'].indexOf(U.str(p.kind)) >= 0 ? U.str(p.kind) : 'other';
    var facts = {
      kind: kind, error: word(p.error), policy: p.policy === true ? true : p.policy === false ? false : null,
      perm: ['granted', 'denied', 'prompt', 'unknown'].indexOf(U.str(p.perm)) >= 0 ? U.str(p.perm) : 'unknown',
      ios: env.ios === true, android: env.android === true, desktop: env.desktop === true,
      inSites: env.inSites === true, embedded: env.embedded === true, frameDepth: Math.max(0, Math.min(9, Math.floor(Number(env.frameDepth) || 0)))
    };
    // Web アプリは作った人として動くので、ユーザーごとのキャッシュではなく、スクリプトのキャッシュに「人（指紋）＋種類」で置く
    var cache = null, ck = 'micFail:' + kind + ':' + U.sha256Hex(U.str(ctx.email).toLowerCase());
    try {
      cache = CacheService.getScriptCache();
      if (cache.get(ck)) return { ok: true, logged: false };
    } catch (e) { cache = null; }
    Logs.op(ctx, 'マイクが使えなかった', { live: 'この画面で話す', record: '録音', file: '録音ファイル', probe: 'マイクの確かめ' }[kind] || 'マイク', JSON.stringify(facts));
    if (cache) { try { cache.put(ck, '1', MIC_FAIL_SEC); } catch (e2) { /* 残せなくてもよい */ } }
    return { ok: true, logged: true };
  }

  /** ドライブで読み取った文字がこれより短いと「うまく読めなかった」（画面が『AIで読む』をすすめる） */
  var WEAK_CHARS = 20;

  /** ドライブの OCR（写真）・変換（PDF）で文字にする。読めなかったら ''（AIには送らない） */
  /** ドライブの OCR → 文字。ドライブそのものが失敗した（上限・一時的なエラー）ときは null（「読み取りに失敗」と分けて伝える） */
  function driveText(blob) {
    try {
      return U.str(Files.convertToText(blob, 'application/vnd.google-apps.document'));
    } catch (e) {
      if (e instanceof AppError || (e && e.name === 'AppError')) throw e;   // ドライブの高度なサービスがない など
      var msg = U.str(e && e.message || e);
      // その形式を文字にできない（HEIC など）：うまく読めなかったのと同じ（weak。「AIで読む」で読めることがある）
      if (/not supported|Conversion|変換/i.test(msg)) return '';
      console.warn('ドライブの読み取りに失敗: ' + msg);
      return null;
    }
  }

  /**
   * ファイル・写真から文字を取り出す。p: { dataUrl, name, mode: 'drive' | 'ai', consent, purpose, facilityId }
   *  drive（mode がないときも。前の版の画面）：写真はドライブの OCR（ocrLanguage ja）、PDF はドライブの変換。AIには送らない。読めないときも AI に切りかえない
   *  ai：写真・PDF をそのまま AI に送る。法人の設定 aiFiles が ask で、使う人がその場で選んだ（consent:true）ときだけ
   * → { text, method, name, mode, weak（ドライブでうまく読めなかった） }
   */
  function extract(p, ctx) {
    var mode = p.mode === 'ai' ? 'ai' : 'drive';
    if (mode === 'ai') {
      if (!Ai.filesAllowed()) throw new AppError(ERROR_TEXT.FILE_AI_OFF, 'FILE_AI_OFF');
      if (p.consent !== true) throw new AppError(ERROR_TEXT.NEEDS_CONSENT, 'NEEDS_CONSENT', { kind: 'file' });
    }
    var d = U.dataUrl(p.dataUrl);
    if (!d) throw new AppError('ファイルを読み取れませんでした。');
    var mime = d.mime;
    var name = p.name || 'file';
    var bytes = Utilities.base64Decode(d.data);
    var blob = Utilities.newBlob(bytes, mime, name);
    var facilityId = ownFacility(ctx, p.facilityId);
    var text = '', method = '', weak = false, failed = false, sheet = null;
    var media = /^image\//.test(mime) || /pdf/.test(mime);
    if (/^text\/|json|csv/.test(mime) || /\.(txt|csv|md|tsv)$/i.test(name)) {
      text = blob.getDataAsString('UTF-8');
      if (/�/.test(text)) text = blob.getDataAsString('Shift_JIS');
      method = 'テキスト';
    } else if (media && mode === 'ai') {
      text = visionText(p.dataUrl, name, p.purpose, ctx, facilityId);
      method = /^image\//.test(mime) ? 'AIで写真を読み取り' : 'AIでPDFを読み取り';
    } else if (media) {
      text = driveText(blob);
      method = 'ドライブで読み取り';
      // ドライブが失敗した（読めなかったのではない）：AIで読むようにすすめず、もう一度ためしてもらう（failed）
      if (text === null) { failed = true; text = ''; }
      else weak = U.str(text).replace(/\s+/g, '').length < WEAK_CHARS;
    } else if (/word|officedocument\.wordprocessing|msword|rtf|opendocument\.text/.test(mime) || /\.(docx?|rtf|odt)$/i.test(name)) {
      text = Files.convertToText(blob, 'application/vnd.google-apps.document'); method = 'ドライブで変換';
    } else if (/sheet|excel|spreadsheet/.test(mime) || /\.(xlsx?|ods)$/i.test(name)) {
      // Excel：すべてのシートを読む（ドライブの CSV の書き出しは、はじめのシートだけ。見直し1・G2）
      sheet = Files.sheetText(blob);
      text = sheet.text; method = 'ドライブで変換';
    } else if (/presentation|powerpoint/.test(mime) || /\.(pptx?|odp)$/i.test(name)) {
      text = Files.convertToText(blob, 'application/vnd.google-apps.presentation'); method = 'ドライブで変換';
    } else {
      throw new AppError('このファイルの形式は読み込めません。写真・PDF・Word・Excel・テキストのファイルをお使いください。');
    }
    Logs.op(ctx, 'ファイルを読み込み', name, method + '（' + U.str(text).length + '字' + (weak ? '・うまく読めなかった' : '') + (failed ? '・ドライブの読み取りに失敗' : '') +
      (sheet && sheet.sheets ? '・シート ' + sheet.read + '/' + sheet.sheets + '枚' : '') + '）', facilityId);
    var out = { text: U.str(text).trim(), method: method, name: name, mode: mode };
    if (weak) out.weak = true;
    if (failed) out.failed = true;
    // Excel のシートの数（画面が「3枚のシートを読みました」・長くて読み切れなかったシートを知らせる）
    if (sheet && sheet.sheets) { out.sheets = sheet.sheets; out.sheetsRead = sheet.read; if (sheet.cut) out.sheetsCut = true; }
    // PDF のページ数（spec 3.2 の pages。ドライブの読み取りは長いPDFのはじめのほうしか読まないことがあるので、画面が知らせる）
    if (/pdf/.test(mime)) { var pages = pdfPages(bytes); if (pages) out.pages = pages; }
    return out;
  }

  /** PDF のページ数（「/Type /Page」の数。読めないときは 0） */
  function pdfPages(bytes) {
    try {
      var parts = [];
      for (var i = 0; i < bytes.length; i += 8192) {
        parts.push(String.fromCharCode.apply(null, bytes.slice(i, i + 8192).map(function (b) { return b < 0 ? b + 256 : b; })));
      }
      var m = parts.join('').match(/\/Type\s*\/Page(?![s\w])/g);
      return m ? m.length : 0;
    } catch (e) { return 0; }
  }

  /** 写真・PDFをそのまま AI に送って書き起こす（使う人が「AIで読む」を選んだときだけ） */
  function visionText(dataUrl, name, purpose, ctx, facilityId) {
    var T = Ai.trusted;
    var prompt = T('画像（またはPDF）に書かれている文字を、できるだけそのまま書き起こしてください。表は「項目：内容」の形にしてください。手書きで読めない部分は「（判読不可）」と書いてください。') +
      (purpose ? '\n' + T('用途：') + U.truncate(purpose, 200) : '') + '\n' + T('書き起こした文章だけを返してください。');
    var scope = Mask.scope(ctx, facilityId);
    var instruction = '写真・PDFの文字を書き起こす（使う人が「AIで読む」を選んだ）';
    var res;
    try {
      res = Ai.chat([{ role: 'user', content: Ai.contentWithFiles(prompt, [{ dataUrl: dataUrl, name: name }]) }],
        { feature: 'vision', send: { mask: Mask.build(scope), facilityIds: scope, files: 'consented' } });
    } catch (e) {
      Logs.ai(ctx, { feature: '資料の読み取り', facilityId: facilityId, instruction: instruction, input: name, err: e });
      throw e;
    }
    Logs.ai(ctx, { feature: '資料の読み取り', facilityId: facilityId, instruction: instruction, input: name, output: res.text, res: res });
    return res.text;
  }

  return {
    draft: draft, refine: refine, transcribe: transcribe, extract: extract, micFail: micFail, capacity: capacity, normalize: normalize,
    describeFields: describeFields, BASE_RULES: BASE_RULES,
    // 行の見出しをくらべる形（RecordSave・Approval・書き出しが、表の行を見出しで合わせるのに使う。見直し1）
    rowKey: rowKey
  };
})();

/** ドライブの変換機能でファイルを文字にする（写真・PDF は OCR。日本語として読む） */
var Files = {
  /** Excel を読むときの文字の上限（すべてのシートで。こえた分は読まず、画面が知らせる） */
  SHEET_MAX_CHARS: 200000,

  /**
   * Excel（.xlsx・.xls・.ods）を、すべてのシートの文字にする → { text, sheets（シートの数）, read（読んだシートの数）, cut（上限で切った） }。
   * ドライブの CSV の書き出しは、はじめのシートしか出さない（Drive API の決まり）ので、スプレッドシートに変換してシートごとに読む。
   * シートごとに「【シート名】」の行と、CSV の形の行。スプレッドシートとして開けないときは、前と同じ CSV（はじめのシートだけ。sheets 0）
   */
  sheetText: function (blob) {
    if (typeof Drive === 'undefined' || !Drive.Files) throw new AppError('ドライブの高度なサービスが有効になっていません。');
    var folder = Folders.get(['作業用']);
    var file = Drive.Files.create({ name: 'tmp_' + blob.getName(), mimeType: 'application/vnd.google-apps.spreadsheet', parents: [folder.getId()] }, blob);
    try {
      var ss = null;
      try { ss = SpreadsheetApp.openById(file.id); } catch (eOpen) { ss = null; }
      if (!ss) return { text: Files.exportText(file.id, 'text/csv'), sheets: 0, read: 0, cut: false };
      var sheets = ss.getSheets();
      var max = Files.SHEET_MAX_CHARS, used = 0, read = 0, cut = false, parts = [];
      var cell = function (v) { v = U.str(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      for (var i = 0; i < sheets.length; i++) {
        var head = (sheets.length > 1 ? '【' + U.str(sheets[i].getName()) + '】\n' : '');
        var rows = sheets[i].getDataRange().getDisplayValues();
        var lines = [];
        for (var r = 0; r < rows.length; r++) {
          var line = rows[r].map(cell).join(',');
          if (!line.replace(/,/g, '').trim()) continue;   // 空の行はとばす
          if (used + head.length + line.length + 1 > max) { cut = true; break; }
          lines.push(line);
          used += line.length + 1;
        }
        if (lines.length || !cut) { parts.push(head + lines.join('\n')); used += head.length; read++; }
        if (cut) break;
      }
      return { text: parts.join('\n\n'), sheets: sheets.length, read: read, cut: cut };
    } finally {
      try { DriveApp.getFileById(file.id).setTrashed(true); } catch (e) { /* 片づけ失敗は無視 */ }
    }
  },

  /** ドライブのファイルを書き出して文字にする（Drive API の export） */
  exportText: function (fileId, exportMime) {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + fileId + '/export?mimeType=' + encodeURIComponent(exportMime), {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) throw new AppError('ファイルを文字に変換できませんでした。');
    return res.getContentText('UTF-8');
  },

  convertToText: function (blob, googleMime) {
    if (typeof Drive === 'undefined' || !Drive.Files) throw new AppError('ドライブの高度なサービスが有効になっていません。');
    var folder = Folders.get(['作業用']);
    var file = Drive.Files.create({ name: 'tmp_' + blob.getName(), mimeType: googleMime, parents: [folder.getId()] }, blob, { ocrLanguage: 'ja' });
    try {
      return Files.exportText(file.id, googleMime === 'application/vnd.google-apps.spreadsheet' ? 'text/csv' : 'text/plain');
    } finally {
      try { DriveApp.getFileById(file.id).setTrashed(true); } catch (e) { /* 片づけ失敗は無視 */ }
    }
  }
};

var GS_V_Generate = '6.0.0';
