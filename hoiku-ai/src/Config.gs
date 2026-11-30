/**
 * ほいくAI — 設定値・データの形・書類の標準項目
 *
 * 書類の「標準項目（locked: true）」は、法人として必ず記録する項目です。
 * 各園が書式を自分たちの用紙に合わせて変えても、この項目は名前を変えられるだけで削除できません。
 */

var APP_NAME = 'ほいくAI';
var APP_VERSION = '1.0.0';

/** 役割 */
var ROLE_DEFS = {
  staff:    { label: '保育者' },
  leader:   { label: '主任' },
  director: { label: '園長' },
  hq:       { label: '本部・経営' },
  admin:    { label: '管理者' }
};

/** 書類の状態 */
var STATUS_DEFS = {
  draft:     { label: '下書き' },
  submitted: { label: '確認待ち' },
  approved:  { label: '確認済み' },
  returned:  { label: '差し戻し' }
};

/** 職員の状態（シートには日本語で保存） */
var USER_STATUS = { active: '利用中', pending: '申請中', stopped: '停止' };

/**
 * AIの機能（設定の「機能ごとのモデル」の1行ずつ）
 * needs: そのモデルに必要な入力（image・pdf＝写真やPDF、audio＝音声）
 * level: 「考える深さ」がおすすめのときの深さ（0＝最小・1＝浅め・2＝ふつう・3＝深め）
 * maxTokens: AIの返答（考える分も含む）の上限
 * 初期値（rec）は 2026年11月30日時点の各社の最新モデルから選んだおすすめです（くわしくは Models.gs）。
 */
var AI_FEATURES = [
  { key: 'draft', label: '書類の下書き', desc: '話した内容から、日誌・週案・おたよりなどを項目ごとに下書きします', needs: [], level: 1, maxTokens: 16000,
    rec: { openai: 'gpt-6.2-sol', gemini: 'gemini-3.8-flash' } },
  { key: 'refine', label: '文章を整える・翻訳', desc: '言い回しを整える・短くする・やさしい日本語・翻訳など', needs: [], level: 0, maxTokens: 8000,
    rec: { openai: 'gpt-6-luna', gemini: 'gemini-3.5-flash-lite' } },
  { key: 'consult', label: 'AIに相談', desc: '保育や保護者対応の相談に、続けてやり取りしながら答えます', needs: [], level: 1, maxTokens: 8000,
    rec: { openai: 'gpt-6.1-terra', gemini: 'gemini-3.8-flash' } },
  { key: 'vision', label: '写真・PDFの読み取り', desc: '写真やPDFに書かれた文字を書き起こします（資料・参考にするファイル）', needs: ['image', 'pdf'], level: 1, maxTokens: 12000,
    rec: { openai: 'gpt-6.1-terra', gemini: 'gemini-3.8-flash' } },
  { key: 'template', label: '用紙から書式を作る', desc: '用紙の写真から、項目と印刷する枠の位置を読み取ります', needs: ['image', 'pdf'], level: 2, maxTokens: 16000,
    rec: { openai: 'gpt-6.2-sol', gemini: 'gemini-4-hydrogen' } },
  { key: 'import', label: '名簿をまとめて登録', desc: '名簿の文章や写真から、園児・職員・クラスを取り出します', needs: ['image', 'pdf'], level: 1, maxTokens: 16000,
    rec: { openai: 'gpt-6.1-terra', gemini: 'gemini-3.8-flash' } },
  { key: 'summary', label: '資料の要約', desc: '登録した資料を、あとで探しやすいように短くまとめます', needs: [], level: 0, maxTokens: 4000,
    rec: { openai: 'gpt-6-luna', gemini: 'gemini-3.5-flash-lite' } },
  { key: 'analyze', label: 'ヒヤリハットの傾向分析', desc: '報告をまとめて読み、傾向と対策を安全会議の資料にします', needs: [], level: 2, maxTokens: 16000,
    rec: { openai: 'gpt-6.2-sol', gemini: 'gemini-4-neon' } },
  { key: 'transcribe', label: '録音の文字起こし', desc: '録音した声や録音ファイルを文字にします', needs: ['audio'], level: 0, maxTokens: 32000,
    rec: { openai: 'gpt-transcribe', gemini: 'gemini-3.8-flash' } }
];
/** はじめに使うAIの会社（GPT） */
var AI_DEFAULT_PROVIDER = 'openai';

/** アプリの設定（[キー, 説明, 初期値]）。「設定」シートにも同じ内容が入ります。 */
var SETTING_DEFS = [
  ['corpName', '法人名', ''],
  ['aiDepth', 'AIの考える深さ（fast＝速さ優先 / auto＝おすすめ / deep＝じっくり）', 'auto'],
  ['maskNames', 'AIに送る前に子どもと職員の名前を記号に置き換える', 'TRUE'],
  ['useAudioAI', '録音した音声をAIで文字起こしする', 'TRUE'],
  ['notifyIncident', 'ヒヤリハットが提出されたら園長・主任にメールで知らせる', 'TRUE'],
  ['notifySubmit', '書類が提出されたら園長・主任にメールで知らせる', 'FALSE'],
  ['approveFlow', '確認の完了（any＝主任か園長が確認したら完了 / director＝園長が確認したら完了）', 'any'],
  ['autoPdf', '確認済みになった書類をPDFでドライブに保管する', 'FALSE'],
  ['consultNotice', '相談画面の注意書き', '相談の内容は、法人が指名した管理者が確認できます。文章の中の登録された名前は記号に置き換えて送りますが、それ以外の個人を特定できる情報（住所・電話番号など）は入力しないでください。'],
  ['aiPolicy', 'AIの利用ルール（「使い方」の画面に表示）', '']
].concat(AI_FEATURES.map(function (f) {
  return ['model.' + f.key, 'AIのモデル：' + f.label + '（「会社:モデル名」。会社は openai か gemini）', AI_DEFAULT_PROVIDER + ':' + f.rec[AI_DEFAULT_PROVIDER]];
}));

/** 前の版の設定（モデルが1つだった頃）。読み込んで新しい設定に移します */
var LEGACY_AI_SETTINGS = ['model', 'visionModel', 'transcribeModel', 'reasoningEffort'];

/** 「AIの利用ルール」の初期の文章（設定の aiPolicy が空のときに使う） */
var AI_POLICY_DEFAULT = [
  '1. 個人を特定できる情報（子どもや保護者・職員の氏名、住所、電話番号、顔写真、健康や家庭の詳しい事情など）は、AIに入力しないでください。名前は「Aちゃん」「担任」のように書きかえて使います。',
  '2. 文章の中の、アプリに登録された子どもと職員の名前は、AIに送る前に記号に置き換えます（法人の設定でオンのとき）。ただし、登録されていない名前・あだ名や、写真・PDF・録音の音声は、そのままAIに送られます。',
  '3. 入力した内容は、法人が選んだAIの会社（OpenAI または Google）に、その会社のAPIの利用規約にしたがって送られます。',
  '4. AIが作った文章は下書きです。事実とちがうところや、不適切な表現がないかを、必ず職員が読んで確かめ、直してから使ってください。',
  '5. だれが・いつ・どの機能で・AIに何を入力したかは記録され、法人が指名した管理者が確認できます。',
  '6. 保護者に渡す書類や、事故・ヒヤリハットの報告は、園の決まりにそって園長・主任の確認を受けてから使ってください。',
  '7. わからないことや、まちがえて個人情報を入力してしまったときは、園長または法人の管理者に相談してください。'
].join('\n');

/**
 * データベース（スプレッドシート）のシート定義
 * cols: [内部名, 見出し（シート1行目）, 型]  型: json / bool / num / 省略=文字
 * part: 'month' は月ごと、'year' は年ごとにシートを分けます（記録が増えても軽く保つため）
 */
var TABLES = {
  settings: { sheet: '設定', key: 'key', cols: [
    ['key', '項目'], ['value', '値'], ['note', '説明']
  ]},
  facilities: { sheet: '園', key: 'id', cols: [
    ['id', '園ID'], ['name', '園名'], ['kind', '種別'], ['address', '住所'], ['tel', '電話番号'],
    ['director', '園長名'], ['policy', '保育方針・大切にしていること'], ['order', '並び順', 'num'],
    ['active', '利用中', 'bool'], ['deleted', '削除', 'bool'], ['updatedAt', '更新日時'], ['updatedBy', '更新者']
  ]},
  classes: { sheet: 'クラス', key: 'id', cols: [
    ['id', 'クラスID'], ['facilityId', '園ID'], ['name', 'クラス名'], ['age', '年齢'], ['teachers', '担任'],
    ['count', '人数', 'num'], ['order', '並び順', 'num'], ['active', '利用中', 'bool'], ['deleted', '削除', 'bool'],
    ['updatedAt', '更新日時'], ['updatedBy', '更新者']
  ]},
  users: { sheet: '職員', key: 'email', cols: [
    ['email', 'メールアドレス'], ['name', '氏名'], ['facilityId', '所属園ID'], ['role', '役割'],
    ['classIds', '担当クラスID'], ['scope', '担当する園（本部用・園IDをカンマ区切り / * はすべて）'],
    ['auditor', '利用記録を確認できる', 'bool'], ['auditScope', '利用記録を確認できる園（園ID / *）'],
    ['status', '状態'], ['note', '申請メモ'], ['prefs', '表示設定', 'json'], ['deleted', '削除', 'bool'],
    ['createdAt', '登録日時'], ['updatedAt', '更新日時'], ['updatedBy', '更新者']
  ]},
  children: { sheet: '園児', key: 'id', cols: [
    ['id', '園児ID'], ['facilityId', '園ID'], ['classId', 'クラスID'], ['name', '氏名'], ['kana', 'ふりがな'],
    ['nickname', '呼び名（カンマ区切り）'], ['active', '在籍', 'bool'], ['deleted', '削除', 'bool'],
    ['updatedAt', '更新日時'], ['updatedBy', '更新者']
  ]},
  templates: { sheet: '書式', key: 'id', cols: [
    ['id', '書式ID'], ['facilityId', '園ID（ALL＝法人共通）'], ['docType', '書類の種類'], ['name', '書式の名前'],
    ['fields', '項目', 'json'], ['print', '印刷の設定', 'json'], ['isDefault', 'いつも使う', 'bool'],
    ['note', 'メモ'], ['version', '版', 'num'], ['deleted', '削除', 'bool'], ['updatedAt', '更新日時'], ['updatedBy', '更新者'],
    ['conflictOf', '別保存の元の書式ID']
  ]},
  records: { sheet: '記録', key: 'id', cols: [
    ['id', '記録ID'], ['facilityId', '園ID'], ['classId', 'クラスID'], ['docType', '書類の種類'], ['templateId', '書式ID'],
    ['date', '日付'], ['title', 'タイトル'], ['summary', '概要'], ['facets', '集計用', 'json'], ['status', '状態'],
    ['approvals', '確認・差し戻し', 'json'], ['docUrl', 'ドキュメント'], ['pdfUrl', 'PDF'],
    ['createdBy', '作成者'], ['createdByName', '作成者名'], ['createdAt', '作成日時'],
    ['updatedBy', '更新者'], ['updatedAt', '更新日時'], ['deleted', '削除', 'bool'], ['version', '版', 'num'],
    ['submittedAt', '提出日時'], ['contentBy', '内容の更新者'], ['contentAt', '内容の更新日時'], ['conflictOf', '別保存の元の記録ID']
  ]},
  bodies: { sheet: '記録の内容', key: 'id', cols: [
    ['id', '記録ID'], ['content', '内容', 'json']
  ]},
  materials: { sheet: '資料', key: 'id', cols: [
    ['id', '資料ID'], ['facilityId', '園ID（ALL＝法人共通）'], ['category', '分類'], ['title', 'タイトル'],
    ['text', '本文'], ['summary', '要約'], ['fileUrl', 'ファイル'], ['tags', 'タグ'],
    ['createdBy', '登録者'], ['createdAt', '登録日時'], ['updatedBy', '更新者'], ['updatedAt', '更新日時'], ['deleted', '削除', 'bool']
  ]},
  threads: { sheet: '相談', key: 'id', cols: [
    ['id', '相談ID'], ['facilityId', '園ID'], ['email', '相談者'], ['name', '相談者名'], ['title', 'タイトル'],
    ['count', 'やり取りの数', 'num'], ['createdAt', '開始日時'], ['updatedAt', '最終日時'], ['deleted', '削除', 'bool']
  ]},
  messages: { sheet: '相談の内容', key: 'id', cols: [
    ['id', 'ID'], ['threadId', '相談ID'], ['at', '日時'], ['role', '発言'], ['content', '内容']
  ]},
  history: { sheet: '変更履歴', key: 'id', part: 'year', cols: [
    ['id', '履歴ID'], ['at', '日時'], ['email', '変更した人'], ['name', '氏名'], ['entity', '対象'], ['entityId', '対象ID'],
    ['facilityId', '園ID'], ['action', '操作'], ['fields', '変更した項目'], ['before', '変更前', 'json'], ['after', '変更後', 'json']
  ]},
  aiLog: { sheet: 'AI利用記録', key: 'id', part: 'month', cols: [
    ['id', 'ID'], ['at', '日時'], ['email', '利用者'], ['name', '氏名'], ['role', '役割'], ['facilityId', '園ID'],
    ['feature', '機能'], ['instruction', 'AIへの指示'], ['input', '入力・相談の内容'], ['output', 'AIの回答'],
    ['model', 'モデル'], ['tokens', 'トークン数', 'num'], ['masked', '名前の置き換え数', 'num'], ['refId', '関連ID'], ['ok', '成功', 'bool'],
    ['provider', 'AIの会社'], ['error', 'エラー']
  ]},
  opLog: { sheet: '操作記録', key: 'id', part: 'month', cols: [
    ['id', 'ID'], ['at', '日時'], ['email', '操作した人'], ['name', '氏名'], ['facilityId', '園ID'],
    ['action', '操作'], ['target', '対象'], ['detail', '内容']
  ]}
};

/** 用紙サイズ（mm） */
var PAPERS = {
  A4: { w: 210, h: 297 }, B5: { w: 182, h: 257 }, B4: { w: 257, h: 364 },
  A3: { w: 297, h: 420 }, A5: { w: 148, h: 210 }, Letter: { w: 216, h: 279 }
};

var INCIDENT_PLACES = ['保育室', '園庭', '廊下・階段', 'トイレ・水回り', '玄関・出入口', '給食・おやつ中', '午睡中', '散歩・園外', '送迎時', 'その他'];
var INCIDENT_KINDS = ['転倒・転落', '衝突・ぶつかり', '誤飲・誤嚥', '食物アレルギー', '挟まれ・はさみ込み', 'かみつき・ひっかき', '置き去り・所在不明', '午睡中の異変', '遊具・設備', 'その他'];
var INCIDENT_LEVELS = ['ヒヤリハット（けがなし）', '軽いけが（園内で手当て）', '受診が必要なけが'];
var WEEK_ROWS = ['月', '火', '水', '木', '金', '土'];

/**
 * 書類の種類と標準項目
 * type: text / textarea / date / datetime / month / time / number / select / table
 * locked: 法人の標準項目（削除不可） required: 記入が必要な項目
 */
var DOC_TYPES = {
  diary: {
    label: '保育日誌', perClass: true, dateKey: 'date', approvable: true, printStyle: 'form',
    fields: [
      { key: 'date', label: '日付', type: 'date', required: true, locked: true },
      { key: 'weather', label: '天気', type: 'text' },
      { key: 'attendance', label: '出欠', type: 'text', required: true, locked: true, hint: '在籍○名／出席○名／欠席○名（理由）' },
      { key: 'aim', label: '今日のねらい', type: 'textarea' },
      { key: 'activities', label: '主な活動', type: 'textarea', required: true, locked: true },
      { key: 'children', label: '子どもの姿', type: 'textarea', required: true, locked: true },
      { key: 'support', label: '保育者の援助・配慮', type: 'textarea', required: true },
      { key: 'health', label: '健康・安全（体調・けが）', type: 'textarea', required: true, locked: true, hint: '特になければ「特になし」' },
      { key: 'reflection', label: '評価・反省', type: 'textarea', required: true, locked: true },
      { key: 'contact', label: '連絡・引き継ぎ', type: 'textarea' },
      { key: 'individual', label: '個別の記録', type: 'table', columns: [{ key: 'child', label: '子ども' }, { key: 'note', label: '様子・配慮' }] }
    ],
    guide: [
      '保育日誌は、その日の保育を振り返り、次の保育につなげるための記録です。',
      '子どもの姿は、具体的な行動・言葉・表情を「〜していた」「〜する姿が見られた」のように事実として書く。',
      '保育者の援助・配慮には、なぜそう関わったか（意図）も添える。',
      '評価・反省は、ねらいに照らしてどうだったか、明日以降どうするかを書く。',
      '「わがまま」「落ち着きがない」などの決めつけは使わず、子どもの気持ちや背景を想像した表現にする。',
      '文体は常体（〜した、〜していた）。'
    ].join('\n')
  },
  weekly: {
    label: '週案', perClass: true, dateKey: 'weekStart', approvable: true, printStyle: 'form',
    fields: [
      { key: 'weekStart', label: '週のはじめの日', type: 'date', required: true, locked: true },
      { key: 'aim', label: '今週のねらい', type: 'textarea', required: true, locked: true },
      { key: 'contents', label: '内容', type: 'textarea', required: true, locked: true },
      { key: 'environment', label: '環境構成', type: 'textarea', required: true },
      { key: 'expected', label: '予想される子どもの姿', type: 'textarea' },
      { key: 'support', label: '保育者の援助・配慮', type: 'textarea', required: true, locked: true },
      { key: 'days', label: '日ごとの活動', type: 'table', required: true, locked: true, rows: WEEK_ROWS,
        columns: [{ key: 'activity', label: '活動・行事' }, { key: 'note', label: '準備・配慮' }] },
      { key: 'family', label: '家庭との連携', type: 'textarea' },
      { key: 'reflection', label: '評価・反省（週の終わりに）', type: 'textarea', required: true, locked: true, hint: '週の終わりに書きます' }
    ],
    guide: [
      '週案は、前週の子どもの姿をふまえて、1週間の保育のねらい・内容・環境・援助を計画するものです。',
      '参考資料に前週の日誌があれば、その評価・反省や子どもの姿をふまえてねらいを立てる。',
      '日ごとの活動は曜日ごとに具体的に。雨天時の代案があれば添える。',
      '評価・反省は週の終わりに書くため、入力に情報がなければ空欄にする。',
      '文体は常体。'
    ].join('\n')
  },
  monthly: {
    label: '月案', perClass: true, dateKey: 'month', approvable: true, printStyle: 'form',
    fields: [
      { key: 'month', label: '対象の月', type: 'month', required: true, locked: true },
      { key: 'lastMonth', label: '前月の子どもの姿', type: 'textarea', required: true },
      { key: 'aim', label: '今月のねらい', type: 'textarea', required: true, locked: true },
      { key: 'contents', label: '内容（養護・教育）', type: 'textarea', required: true, locked: true },
      { key: 'environment', label: '環境構成', type: 'textarea' },
      { key: 'support', label: '保育者の援助・配慮', type: 'textarea', required: true },
      { key: 'food', label: '食育', type: 'textarea' },
      { key: 'health', label: '健康・安全', type: 'textarea', required: true },
      { key: 'family', label: '家庭・地域との連携', type: 'textarea' },
      { key: 'events', label: '行事', type: 'textarea' },
      { key: 'reflection', label: '評価・反省', type: 'textarea', required: true, locked: true }
    ],
    guide: [
      '月案は、前月の子どもの姿をふまえて、その月の保育を計画するものです。',
      '養護（生命の保持・情緒の安定）と教育（5領域）の両面から内容を考える。',
      '季節や行事、家庭との連携も意識する。評価・反省は月末に書くため、情報がなければ空欄にする。',
      '文体は常体。'
    ].join('\n')
  },
  notice: {
    label: '保護者への連絡', perClass: false, dateKey: 'date', approvable: true, printStyle: 'letter',
    fields: [
      { key: 'kind', label: '種類', type: 'select', options: ['お知らせ', 'お願い', '行事のご案内', '持ち物のお願い', '体調・感染症のお知らせ', 'お詫び・ご報告', 'その他'] },
      { key: 'audience', label: '宛先', type: 'text', required: true, hint: '例：ひよこ組の保護者の皆さま' },
      { key: 'date', label: '発行日', type: 'date', required: true, locked: true },
      { key: 'subject', label: '件名', type: 'text', required: true, locked: true },
      { key: 'body', label: '本文', type: 'textarea', required: true, locked: true },
      { key: 'deadline', label: '締切・期日', type: 'text' },
      { key: 'contact', label: 'お問い合わせ先', type: 'text' }
    ],
    guide: [
      '保護者に配る・送る文章です。',
      '敬体（です・ます）で、温かく、わかりやすく。専門用語は避ける。',
      '最初に要件、次に詳しいこと、最後にお願いやお礼の順に。',
      '日時・場所・持ち物・締切など大事な情報は、本文中で「・」の箇条書きにして見落としを防ぐ。',
      '長くなりすぎない（本文は400字前後まで）。'
    ].join('\n')
  },
  newsletter: {
    label: '園だより', perClass: false, dateKey: 'issueDate', approvable: true, printStyle: 'newsletter',
    fields: [
      { key: 'issueDate', label: '発行日', type: 'date', required: true, locked: true },
      { key: 'volume', label: '号', type: 'text', hint: '例：12月号' },
      { key: 'title', label: 'おたよりの名前', type: 'text', hint: '例：さくらだより' },
      { key: 'greeting', label: 'はじめのごあいさつ', type: 'textarea', required: true, locked: true },
      { key: 'schedule', label: '今月の行事予定', type: 'table', required: true, locked: true,
        columns: [{ key: 'date', label: '日にち' }, { key: 'event', label: '行事・予定' }] },
      { key: 'classes', label: '各クラスの様子', type: 'table', columns: [{ key: 'class', label: 'クラス' }, { key: 'text', label: '様子' }] },
      { key: 'health', label: '保健だより', type: 'textarea' },
      { key: 'food', label: '食育だより', type: 'textarea' },
      { key: 'requests', label: 'お知らせ・お願い', type: 'textarea', required: true },
      { key: 'closing', label: 'ひとこと', type: 'textarea' }
    ],
    guide: [
      '園だよりは、園の様子や季節の話題、行事予定を保護者に伝えるおたよりです。',
      '敬体。季節を感じる書き出しで、子どもたちの成長が伝わる温かい文章に。',
      '各クラスの様子は、参考資料の日誌から印象的な場面を選び具体的に書く。特定の子どもが分かる書き方は避ける。',
      '行事予定は日付順に。'
    ].join('\n')
  },
  event: {
    label: '行事の書類', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form',
    fields: [
      { key: 'eventName', label: '行事名', type: 'text', required: true, locked: true },
      { key: 'date', label: '実施日', type: 'date', required: true, locked: true },
      { key: 'time', label: '時間', type: 'text' },
      { key: 'place', label: '場所', type: 'text', required: true, locked: true },
      { key: 'target', label: '対象', type: 'text' },
      { key: 'purpose', label: 'ねらい', type: 'textarea', required: true, locked: true },
      { key: 'program', label: '内容・流れ', type: 'table', required: true, locked: true,
        columns: [{ key: 'time', label: '時間' }, { key: 'item', label: '内容' }, { key: 'staff', label: '担当' }] },
      { key: 'roles', label: '職員の役割分担', type: 'textarea' },
      { key: 'items', label: '準備物・持ち物', type: 'textarea' },
      { key: 'safety', label: '安全対策・緊急時の対応', type: 'textarea', required: true, locked: true },
      { key: 'rain', label: '雨天時の対応', type: 'textarea' },
      { key: 'parentNote', label: '保護者へのお知らせ事項', type: 'textarea' },
      { key: 'review', label: '振り返り（実施後）', type: 'textarea' }
    ],
    guide: [
      '行事の計画書（職員向け）です。',
      'ねらいは子どもの育ちの視点で書く。',
      '内容・流れは時間ごとに、担当者も書く。',
      '安全対策は、想定される危険（けが・熱中症・迷子・アレルギー・災害など）とその対応を具体的に。',
      '振り返りは実施後に書くため、情報がなければ空欄にする。文体は常体。'
    ].join('\n')
  },
  incident: {
    label: 'ヒヤリハット報告', perClass: false, dateKey: 'occurredAt', approvable: true, printStyle: 'form',
    fields: [
      { key: 'occurredAt', label: '発生日時', type: 'datetime', required: true, locked: true },
      { key: 'place', label: '場所', type: 'select', options: INCIDENT_PLACES, required: true, locked: true },
      { key: 'category', label: '種類', type: 'select', options: INCIDENT_KINDS, required: true, locked: true },
      { key: 'level', label: 'けがの程度', type: 'select', options: INCIDENT_LEVELS, required: true, locked: true },
      { key: 'child', label: '対象の子ども（クラス・年齢）', type: 'text', required: true, locked: true },
      { key: 'situation', label: '状況（何が起きたか）', type: 'textarea', required: true, locked: true },
      { key: 'response', label: 'その場の対応', type: 'textarea', required: true, locked: true },
      { key: 'cause', label: '要因（人・物・環境・しくみ）', type: 'textarea', required: true, locked: true },
      { key: 'prevention', label: '再発防止策', type: 'textarea', required: true, locked: true },
      { key: 'parentContact', label: '保護者への連絡', type: 'textarea', required: true, hint: '誰が・いつ・どのように伝えたか' }
    ],
    guide: [
      'ヒヤリハット・事故の報告書です。目的は個人の責任を問うことではなく、再発を防ぐことです。',
      '状況は、いつ・どこで・何をしていて・どうなったかを時系列で客観的に。',
      '要因は「人・物・環境・しくみ」の4つの視点で整理する。',
      '再発防止策は、誰が・いつから・何をするかが分かる具体的なものにする。',
      '入力にない事実（時刻・けがの程度・対応など）は作らず「（要確認）」と書く。文体は常体。'
    ].join('\n')
  },
  minutes: {
    label: '会議・研修の記録', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form',
    fields: [
      { key: 'date', label: '日付', type: 'date', required: true, locked: true },
      { key: 'kind', label: '種類', type: 'select', options: ['職員会議', 'クラス会議', '園内研修', '外部研修', '安全会議', 'その他'] },
      { key: 'attendees', label: '出席者', type: 'text' },
      { key: 'agenda', label: '議題・テーマ', type: 'textarea', required: true, locked: true },
      { key: 'summary', label: '話し合った内容・学んだこと', type: 'textarea', required: true, locked: true },
      { key: 'decisions', label: '決まったこと', type: 'textarea', required: true, locked: true },
      { key: 'todo', label: 'やることと担当', type: 'table', columns: [{ key: 'task', label: 'やること' }, { key: 'owner', label: '担当' }, { key: 'due', label: '期限' }] },
      { key: 'next', label: '次回の予定', type: 'text' }
    ],
    guide: [
      '会議・研修の記録です。',
      '話し合った内容は議題ごとに要点を「・」の箇条書きで。',
      '決まったことと、担当・期限をはっきりさせる。',
      '発言者の名前は必要なときだけ書く。文体は常体。'
    ].join('\n')
  },
  custom: {
    label: 'その他の書類', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form',
    fields: [
      { key: 'date', label: '日付', type: 'date', required: true, locked: true },
      { key: 'body', label: '内容', type: 'textarea', required: true }
    ],
    guide: '園独自の書類です。各項目の名前と説明に沿って、入力内容を整理してください。'
  }
};

/** 書式の初期の印刷枠（週案簿・日誌の一般的な形。各園で合わせて調整します） */
var DEFAULT_PRINT = {
  diary: {
    paper: 'A4', orientation: 'portrait', boxes: [
      { field: 'date', x: 12, y: 14, w: 60, h: 9 }, { field: 'weather', x: 76, y: 14, w: 36, h: 9 },
      { field: 'attendance', x: 116, y: 14, w: 82, h: 9 },
      { field: 'aim', x: 12, y: 27, w: 186, h: 16 }, { field: 'activities', x: 12, y: 47, w: 186, h: 30 },
      { field: 'children', x: 12, y: 81, w: 186, h: 52 }, { field: 'support', x: 12, y: 137, w: 186, h: 36 },
      { field: 'health', x: 12, y: 177, w: 186, h: 18 }, { field: 'reflection', x: 12, y: 199, w: 186, h: 42 },
      { field: 'contact', x: 12, y: 245, w: 186, h: 38 }
    ]
  },
  weekly: {
    paper: 'A4', orientation: 'landscape', boxes: [
      { field: 'weekStart', x: 12, y: 10, w: 70, h: 9 },
      { field: 'aim', x: 12, y: 23, w: 134, h: 26 }, { field: 'contents', x: 151, y: 23, w: 134, h: 26 },
      { field: 'days', x: 12, y: 53, w: 273, h: 86 },
      { field: 'environment', x: 12, y: 143, w: 89, h: 55 }, { field: 'support', x: 104, y: 143, w: 89, h: 55 },
      { field: 'reflection', x: 196, y: 143, w: 89, h: 55 }
    ]
  }
};
