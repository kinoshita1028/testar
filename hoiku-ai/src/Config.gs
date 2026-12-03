/**
 * ほいくAI — 設定値・データの形・書類の標準項目
 *
 * 書類の「標準項目（locked: true）」は、法人として必ず記録する項目です。
 * 各園が書式を自分たちの用紙に合わせて変えても、この項目は名前を変えられるだけで削除できません。
 */

var APP_NAME = 'ほいくAI';
var APP_VERSION = '6.0.0';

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
  recheck:   { label: '再確認待ち' },
  approved:  { label: '確認済み' },
  returned:  { label: '差し戻し' }
};

/** 確認を待っている状態（確認待ち・再確認待ちは、待ち行列・件数・園の状況で同じに扱う） */
var STATUS_WAITING = ['submitted', 'recheck'];

/**
 * 画面に出すエラーの文（コード → 文）。同じ意味のエラーは同じ言葉で伝える（spec 3.1）。
 * 使う側は new AppError(ERROR_TEXT.NOT_FOUND, 'NOT_FOUND') のように、関数の中で参照する。
 * 各ストリームが足すときは、このファイルの最後の自分のブロックに ERROR_TEXT.〜 = '…'; と書く
 */
var ERROR_TEXT = {
  NEEDS_CHECK: 'まだ確かめていないところがあります。',
  SELF_APPROVE: '自分で作った書類は、自分では確認できません。',
  INVALID_STATE: 'この書類の状態が変わっています。画面を開き直してください。',
  STALE_CLIENT: '画面が古いままです。開き直してください。',
  CHANGED: '確認しているあいだに内容が直されました。もう一度開いて、新しい内容を確かめてから確認してください。',
  REOPEN_REQUIRED: '確認済みの書類です。直すときは「直す（確認をやり直す）」を押してください。',
  REASON_REQUIRED: '理由を4文字以上で書いてください。',
  EDITED_BY_APPROVER: 'あなたが直した内容は、ほかの人が確認します（この法人の設定）。',
  COPY: '別保存のままでは提出できません。『見くらべる』から元の記録に反映してください。',
  CLASS_NOT_MINE: '担当していないクラスの書類は作れません。クラスを選び直してください。',
  NEEDS_CONSENT: 'AIに送ってよいか、確かめてから進めてください。',
  FILE_AI_OFF: '写真・PDFをAIで読み取ることは、法人の設定で止められています。',
  ROSTER_AI_OFF: '名簿をAIで読み取ることは、法人の設定で止められています。',
  AUDIO_OFF: '録音をAIで文字にすることは、法人の設定で止められています。キーボードのマイクボタンをお使いください。',
  // アプリの作りのまちがい（AIに送るもの send を書き忘れた）。職員に出ることはない（静的な確かめでも見つける）
  AI_SEND_UNDECLARED: 'AIに送るものが決まっていません（アプリの不具合です）。管理者にお知らせください。',
  // {field}・{chars} は、いちばん長い項目の名前と字数に置きかえる（RecordSave.sizeCheck。WS-E）
  // {over} は、へらす字数（上限は JSON の文字数なので、改行と「"」は2字に数える）
  TOO_LONG: '内容が長すぎて保存できません。書類全体で約4万5千字までです（改行と「"」は2字に数えます）。いちばん長い項目：『{field}』（{chars}字）。あと約{over}字へらしてください。',
  NOT_FOUND: 'この記録は見つからないか、見る権限がありません。',
  // 書類の画面は、書いている内容をこの端末に残す（js_savepath が自分の文で知らせる）。ほかの画面（引き継ぎなど）は残らないので、
  // 「この端末に残ります」とは言わない（見直し1・G4）
  MAINTENANCE: 'アプリを更新しています（数分）。読むことはできます。書いた内容は、画面を閉じずに、更新が終わってからもう一度保存してください。',
  OLD_CLIENT: '新しい版になりました。保存してから『開き直す』を押してください。',
  NOT_READY: 'まだ使えません'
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
  ['useAudioAI', '録音をAIで文字にする（音声はそのままAIの会社に送られます）', 'TRUE'],
  ['notifyIncident', 'ヒヤリハットが提出されたら園長・主任にメールで知らせる', 'TRUE'],
  ['notifySubmit', '書類が提出されたら園長・主任にメールで知らせる', 'FALSE'],
  ['approveFlow', '確認の完了（any＝主任か園長が確認したら完了 / director＝園長が確認したら完了）', 'any'],
  ['autoPdf', '確認済みになった書類をPDFでドライブに保管する', 'FALSE'],
  ['consultNotice', '相談画面の注意書き', '相談の内容は、法人が指名した管理者が確認できます。文章の中の登録された名前は記号に置き換えて送りますが、それ以外の個人を特定できる情報（住所・電話番号など）は入力しないでください。'],
  ['aiPolicy', 'AIの利用ルール（「使い方」の画面に表示）', ''],
  // v6（spec 2.6）。確認の流れ（approveRoute.〜）と直せる人（reopenBy.〜）は、書類の種類ごとに DOC_TYPES のあとで足す
  ['staffView', '保育者が見られる記録の範囲（class＝担当クラスの書類と園全体の書類 / facility＝園のすべての記録）', 'class'],
  ['hqEdit', '本部・経営の人が園の記録を直せる', 'FALSE'],
  ['directorDocCheck', '園長が作った書類を確認する人（leader＝主任 / hq＝本部の担当者）', 'leader'],
  ['approverEdit', '確認する人が内容を直したとき（notice / strict）', 'notice'],
  ['notifyReturn', '差し戻したら、作成した人に知らせる', 'TRUE'],
  ['notifyEdited', '確認する人が直したら、作成した人に知らせる', 'TRUE'],
  ['notifyIncludeComment', 'メールにコメントの文章も入れる（名前が入ることがあります）', 'FALSE'],
  ['aiFiles', '写真・PDFの読み取り（ask / drive）', 'ask'],
  ['aiSummary', '資料をAIで要約できる', 'TRUE'],
  ['aiRoster', '名簿をAIで読み取れる', 'TRUE'],
  ['shareDays', 'ドライブのファイルを開けるようにしておく日数（保管したファイルを開くとき）', '7'],
  ['docShareDays', 'ドライブのファイルを開けるようにしておく日数（編集用のGoogleドキュメント）', '30'],
  ['auditExportDays', 'ドライブのファイルを開けるようにしておく日数（利用記録の書き出し）', '30'],
  ['shareNoCopy', '保管したPDFを、見る人がコピー・ダウンロードできないようにする', 'FALSE'],
  ['keepShares', '残す共有（メールアドレス）', ''],
  ['localDrafts', '書きかけをこの端末に一時保存する', 'TRUE'],
  ['closedDates', '休園日（1行に1日）', ''],
  ['memoKeepDays', '引き継ぎメモを残す日数', '60']
].concat(AI_FEATURES.map(function (f) {
  return ['model.' + f.key, 'AIのモデル：' + f.label + '（「会社:モデル名」。会社は openai か gemini）', AI_DEFAULT_PROVIDER + ':' + f.rec[AI_DEFAULT_PROVIDER]];
}));

/** 前の版の設定（モデルが1つだった頃）。読み込んで新しい設定に移します */
var LEGACY_AI_SETTINGS = ['model', 'visionModel', 'transcribeModel', 'reasoningEffort'];

/** 「AIの利用ルール」の初期の文章（設定の aiPolicy が空のときに使う） */
// 2. の「・〜：」の3つ（保存する と AIで要約して保存・文字だけ読む と AIで読む・録音・話して入力で…）は、使い方（/help）と
// 1枚ガイド（js_home.html の GUIDE）と同じ言葉（spec 4.5。dev/tests/ai-send.test.js が同じかを確かめる）
var AI_POLICY_DEFAULT = [
  '1. 個人を特定できる情報（子どもや保護者・職員の氏名、住所、電話番号、顔写真、健康や家庭の詳しい事情など）は、AIに入力しないでください。名前は「Aちゃん」「担任」のように書きかえて使います。',
  '2. AIに送るものと送り方は、次のとおりです。',
  '　・名前の置き換え：文章の中の、アプリに登録された子どもと職員の名前は、AIに送る前に記号（[子ども1] など）に置き換え、返ってきた文章で元の名前に戻します（法人の設定でオンのとき）。名字だけ・名前だけの書き方は、あとに「ちゃん・くん・さん・先生」などがつくとき（「はなちゃん」「蓮くん」「森先生」）に置き換えます。つかないとき（「はなが」）は、3文字以上の名前だけを置き換えます。園・クラスの名前はそのまま送ります。登録されていない名前・あだ名は置き換わりません。',
  '　・保存する と AIで要約して保存：園の資料を登録するとき、「保存する」はAIに送らずに、そのまま保存します。「AIで要約して保存」は、本文をAIの会社に送って、一覧に出る短い要約を作ります（登録した名前は記号に置き換えます）。',
  '　・文字だけ読む と AIで読む：写真・PDFを読むとき、「文字だけ読む」は法人のGoogleドライブの中で文字を読み取り、AIには送りません。「AIで読む」は手書きに強いですが、写真・PDFがそのままAIの会社（GPT・Gemini）に送られ、名前の置き換えはされません。顔・名前・連絡先が写っていないか確かめてから選んでください。',
  '　・録音・話して入力で、どこに声が送られるか：「この画面で話す」は、ブラウザの会社（Google・Apple）の音声認識を使います。「録音」と「録音ファイル」は、声をそのままAIの会社に送って文字にします（名前の置き換えはされません）。キーボードのマイクボタンは、端末の音声入力を使います。',
  '　・名簿の読み取り：名簿の名前・写真は、そのままAIの会社に送られます（名簿を読み取るため、名前の置き換えはしません）。送る前に毎回確かめます。',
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
    ['active', '利用中', 'bool'], ['deleted', '削除', 'bool'], ['updatedAt', '更新日時'], ['updatedBy', '更新者'],
    // v6：開いている曜日（空欄は DEFAULT_OPEN_DAYS）
    ['openDays', '開いている曜日']
  ]},
  classes: { sheet: 'クラス', key: 'id', cols: [
    ['id', 'クラスID'], ['facilityId', '園ID'], ['name', 'クラス名'], ['age', '年齢'], ['teachers', '担任'],
    ['count', '人数', 'num'], ['order', '並び順', 'num'], ['active', '利用中', 'bool'], ['deleted', '削除', 'bool'],
    ['updatedAt', '更新日時'], ['updatedBy', '更新者'],
    // v6：進級先のクラス（クラスIDのカンマ区切り）
    ['promotesTo', '進級先のクラス']
  ]},
  users: { sheet: '職員', key: 'email', cols: [
    ['email', 'メールアドレス'], ['name', '氏名'], ['facilityId', '所属園ID'], ['role', '役割'],
    ['classIds', '担当クラスID'], ['scope', '担当する園（本部用・園IDをカンマ区切り / * はすべて）'],
    ['auditor', '利用記録を確認できる', 'bool'], ['auditScope', '利用記録を確認できる園（園ID / *）'],
    ['status', '状態'], ['note', '申請メモ'], ['prefs', '表示設定', 'json'], ['deleted', '削除', 'bool'],
    ['createdAt', '登録日時'], ['updatedAt', '更新日時'], ['updatedBy', '更新者'],
    // v6（spec 2.4）
    ['approveScope', '確認できる園（本部・管理者が代理で確認するとき。園ID / ALL / *）'],
    ['title', '役職の呼び名（印に出ます）'], ['shared', '共有アカウント（クラスのiPadなど）', 'bool'],
    ['away', '不在のあいだ確認を任せる', 'json'], ['pastClasses', '前に担当したクラス', 'json'],
    ['pastFacilityIds', '前に所属した園ID'], ['movedAt', '異動した日'], ['leftAt', '退職する日']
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
    ['conflictOf', '別保存の元の書式ID'],
    // v6：独自の書式だけの「確認の流れ」（空欄は法人の決まり）と「見られる範囲」（class / facility）
    ['route', '確認の流れ'], ['view', '見られる範囲'],
    // 書式から外した項目の名前（その項目に書いてあった文を「（今の書式にない項目）午睡チェックのメモ」と出すため。見直し1・G4）
    ['retiredFields', '外した項目の名前', 'json']
  ]},
  records: { sheet: '記録', key: 'id', cols: [
    ['id', '記録ID'], ['facilityId', '園ID'], ['classId', 'クラスID'], ['docType', '書類の種類'], ['templateId', '書式ID'],
    ['date', '日付'], ['title', 'タイトル'], ['summary', '概要'], ['facets', '集計用', 'json'], ['status', '状態'],
    ['approvals', '確認・差し戻し', 'json'], ['docUrl', 'ドキュメント'], ['pdfUrl', 'PDF'],
    ['createdBy', '作成者'], ['createdByName', '作成者名'], ['createdAt', '作成日時'],
    ['updatedBy', '更新者'], ['updatedAt', '更新日時'], ['deleted', '削除', 'bool'], ['version', '版', 'num'],
    ['submittedAt', '提出日時'], ['contentBy', '内容の更新者'], ['contentAt', '内容の更新日時'], ['conflictOf', '別保存の元の記録ID'],
    // v6（spec 2.1）：一覧で毎回読むので、短い値だけ
    ['cycle', '提出の回数', 'num'], ['stage', '段階'], ['approvedVersion', '確認した版', 'num'], ['approvedAt', '確認日時'],
    ['approvedBy', '確認した人'], ['sealState', '封印の状態'], ['slotKey', '書類の枠'], ['reopened', '開き直し'],
    ['openChecks', '確かめること（残り）', 'num'], ['editedUnseen', '直されたことを未確認', 'bool'], ['escalatedAt', '第一報の日時'],
    ['writerName', '記入者'], ['deleteReason', '削除の理由'], ['lastSaveId', '最後の保存ID'], ['lastSaveBy', '保存した人'],
    ['clientKey', '作成の識別子'], ['schemaV', 'データの版', 'num']
  ]},
  bodies: { sheet: '記録の内容', key: 'id', cols: [
    ['id', '記録ID'], ['content', '内容', 'json'],
    // v6（spec 2.2）：重い値はこちら
    ['bodyVersion', '内容の版', 'num'], ['contentHash', '内容の指紋'], ['bodySaveId', '保存ID'], ['approvedSeal', '確認の封印'],
    ['planSeal', '計画の確認', 'json'], ['checks', '確かめること', 'json'], ['cycleEditors', '今回直した人', 'json'],
    ['files', '前に保管したファイル', 'json'],
    // 保存の途中で止まったときに、記録の行を前に進めるための値（件名・クラス・書類の枠・保存した人など。RecordLife.repairTorn。見直し1・G4）
    ['pendingMeta', '保存中の記録の行', 'json']
  ]},
  materials: { sheet: '資料', key: 'id', cols: [
    ['id', '資料ID'], ['facilityId', '園ID（ALL＝法人共通）'], ['category', '分類'], ['title', 'タイトル'],
    ['text', '本文'], ['summary', '要約'], ['fileUrl', 'ファイル'], ['tags', 'タグ'],
    ['createdBy', '登録者'], ['createdAt', '登録日時'], ['updatedBy', '更新者'], ['updatedAt', '更新日時'], ['deleted', '削除', 'bool'],
    // v6：要約の作り方（ai＝AIで要約 / text＝本文の先頭 / user＝手で入力）
    ['summaryBy', '要約の作り方']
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
    ['provider', 'AIの会社'], ['error', 'エラー'],
    // v6（spec 2.4）：実際にAIの会社へ送ったもの
    ['sent', 'AIに送った内容'], ['sentHash', '送った内容の指紋'], ['sentChars', '送った文字数', 'num'], ['files', '送ったファイル', 'json'],
    ['consent', '送る前の確かめ'], ['maskOn', '名前の置き換えをしたか', 'bool'], ['refs', '参考にした記録', 'json'], ['facilityIds', '関係する園']
  ]},
  opLog: { sheet: '操作記録', key: 'id', part: 'month', cols: [
    ['id', 'ID'], ['at', '日時'], ['email', '操作した人'], ['name', '氏名'], ['facilityId', '園ID'],
    ['action', '操作'], ['target', '対象'], ['detail', '内容']
  ]},
  // ===== v6 の新しいシート（spec 2.3） =====
  /** 確認した版：確認が終わったときの内容をそのまま残す（書き換えない） */
  approvedVersions: { sheet: '確認した版', key: 'id', part: 'year', cols: [
    ['id', 'ID'], ['recordId', '記録ID'], ['facilityId', '園ID'], ['docType', '書類の種類'], ['stage', '段階'],
    ['version', '版', 'num'], ['cycle', '提出の回数', 'num'], ['seal', '確認の封印'], ['keyId', '鍵ID'], ['at', '確認日時'],
    ['approvers', '確認した人', 'json'], ['meta', '記録の情報', 'json'], ['content', '内容', 'json'], ['template', '書式', 'json'],
    ['rowSeal', '行の封印']
  ]},
  /** ドライブの共有の台帳 */
  shares: { sheet: 'ドライブの共有', key: 'id', cols: [
    ['id', 'ID'], ['fileId', 'ファイルID'], ['fileName', 'ファイル名'], ['kind', '種類'], ['recordId', '記録ID'], ['facilityId', '園ID'],
    ['email', '共有した相手'], ['role', '権限'], ['permissionId', '共有のID'], ['grantedAt', '共有した日時'], ['grantedBy', '共有した人'],
    ['reason', '理由'], ['expiresAt', '期限'], ['driveExpiry', 'ドライブの期限つき', 'bool'], ['lastUsedAt', '最後に使った日時'],
    ['state', '状態'], ['revokedAt', '外した日時'], ['revokedBy', '外した人'], ['revokeReason', '外した理由'], ['error', 'エラー'],
    ['tries', '外せなかった回数', 'num']
  ]},
  /** 通知（メール）の記録 */
  notices: { sheet: '通知', key: 'id', part: 'month', cols: [
    ['id', 'ID'], ['at', '日時'], ['kind', '種類'], ['facilityId', '園ID'], ['recordId', '記録ID'], ['to', '宛先'], ['channel', '送り方'],
    ['subject', '件名'], ['dedupeKey', '重なり防止のキー'], ['status', '結果'], ['error', 'エラー']
  ]},
  /** メモ（P0 は引き継ぎメモだけ） */
  memos: { sheet: 'メモ', key: 'id', part: 'month', cols: [
    ['id', 'ID'], ['facilityId', '園ID'], ['classId', 'クラスID'], ['date', '日付'], ['at', '日時'], ['email', '書いた人'], ['name', '氏名'],
    ['text', '内容'], ['kind', '種類'], ['deleted', '削除', 'bool']
  ]},
  /** 意見（こまったこと・ほしいこと） */
  feedback: { sheet: '意見', key: 'id', cols: [
    ['id', 'ID'], ['at', '日時'], ['email', '送った人'], ['name', '氏名'], ['facilityId', '園ID'], ['role', '役割'], ['route', '画面'],
    ['device', '端末'], ['text', '内容'], ['state', '状態'], ['note', 'メモ']
  ]}
};

/** 園の「開いている曜日」が空欄のとき */
var DEFAULT_OPEN_DAYS = '月火水木金';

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
 * view: 見られる範囲（class＝担当クラスの書類 / facility＝園全体の書類）
 * audience: 'parents' は保護者に渡す書類（確認印の欄を印刷しない）
 * stages: 計画 → 振り返り の2段階で確認する書類。stage: 'review' の項目・表の列は「振り返りで書く項目」
 * handover: 次の保育日の「今日の引き継ぎ」に出す項目
 */
var DOC_TYPES = {
  diary: {
    label: '保育日誌', perClass: true, dateKey: 'date', approvable: true, printStyle: 'form', view: 'class', audience: 'staff',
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
      { key: 'contact', label: '連絡・引き継ぎ', type: 'textarea', handover: true },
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
    label: '週案', perClass: true, dateKey: 'weekStart', approvable: true, printStyle: 'form', view: 'class', audience: 'staff',
    stages: ['plan', 'review'],
    fields: [
      { key: 'weekStart', label: '週のはじめの日', type: 'date', required: true, locked: true },
      { key: 'aim', label: '今週のねらい', type: 'textarea', required: true, locked: true },
      { key: 'contents', label: '内容', type: 'textarea', required: true, locked: true },
      { key: 'environment', label: '環境構成', type: 'textarea', required: true },
      { key: 'expected', label: '予想される子どもの姿', type: 'textarea' },
      { key: 'support', label: '保育者の援助・配慮', type: 'textarea', required: true, locked: true },
      { key: 'days', label: '日ごとの活動', type: 'table', required: true, locked: true, rows: WEEK_ROWS,
        columns: [{ key: 'activity', label: '活動・行事' }, { key: 'note', label: '準備・配慮' }, { key: 'actual', label: '実際・変更', stage: 'review' }] },
      { key: 'family', label: '家庭との連携', type: 'textarea' },
      { key: 'reflection', label: '評価・反省（週の終わりに）', type: 'textarea', required: true, locked: true, hint: '週の終わりに書きます', stage: 'review' }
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
    label: '月案', perClass: true, dateKey: 'month', approvable: true, printStyle: 'form', view: 'class', audience: 'staff',
    stages: ['plan', 'review'],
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
      { key: 'reflection', label: '評価・反省', type: 'textarea', required: true, locked: true, stage: 'review' }
    ],
    guide: [
      '月案は、前月の子どもの姿をふまえて、その月の保育を計画するものです。',
      '養護（生命の保持・情緒の安定）と教育（5領域）の両面から内容を考える。',
      '季節や行事、家庭との連携も意識する。評価・反省は月末に書くため、情報がなければ空欄にする。',
      '文体は常体。'
    ].join('\n')
  },
  notice: {
    label: '保護者への連絡', perClass: false, dateKey: 'date', approvable: true, printStyle: 'letter', view: 'facility', audience: 'parents',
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
    label: '園だより', perClass: false, dateKey: 'issueDate', approvable: true, printStyle: 'newsletter', view: 'facility', audience: 'parents',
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
    label: '行事の書類', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form', view: 'facility', audience: 'staff',
    stages: ['plan', 'review'],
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
      { key: 'review', label: '振り返り（実施後）', type: 'textarea', stage: 'review' },
      { key: 'changes', label: '当日の変更', type: 'textarea', stage: 'review' }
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
    label: 'ヒヤリハット報告', perClass: false, dateKey: 'occurredAt', approvable: true, printStyle: 'form', view: 'facility', audience: 'staff',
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
      { key: 'parentContact', label: '保護者への連絡', type: 'textarea', required: true, hint: '誰が・いつ・どのように伝えたか' },
      { key: 'reporter', label: '記入者', type: 'text' }
    ],
    guide: [
      'ヒヤリハット・事故の報告書です。目的は個人の責任を問うことではなく、再発を防ぐことです。',
      '状況は、いつ・どこで・何をしていて・どうなったかを時系列で客観的に。',
      '要因は「人・物・環境・しくみ」の4つの視点で整理する。',
      '再発防止策は、誰が・いつから・何をするかが分かる具体的なものにする。',
      '入力にない事実（時刻・けがの程度・対応など）は作らず「（要確認：○○）」の形で書く（○○は確かめること。例：（要確認：受診の結果））。文体は常体。'
    ].join('\n')
  },
  minutes: {
    label: '会議・研修の記録', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form', view: 'facility', audience: 'staff',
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
    label: 'その他の書類', perClass: false, dateKey: 'date', approvable: true, printStyle: 'form', view: 'facility', audience: 'staff',
    fields: [
      { key: 'date', label: '日付', type: 'date', required: true, locked: true },
      { key: 'subject', label: '件名', type: 'text', required: true },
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

/**
 * 書類の種類ごとの設定（spec 2.6）。DOC_TYPES のあとで足す（同じファイルの中だけで完結させる）
 *  approveRoute.〜：確認の流れ（any＝主任か園長のどちらか / director＝園長 / both＝主任と園長の両方）
 *  reopenBy.〜：確認済みの書類を直せる人（creator＝作った人も / approver＝確認する人だけ）
 */
var APPROVE_ROUTE_PRESET = { incident: 'director', notice: 'director', newsletter: 'director' };
var REOPEN_BY_PRESET = { incident: 'approver', notice: 'approver', newsletter: 'approver' };
Object.keys(DOC_TYPES).forEach(function (k) {
  SETTING_DEFS.push(['approveRoute.' + k, '確認の流れ：' + DOC_TYPES[k].label + '（any / director / both）', APPROVE_ROUTE_PRESET[k] || 'any']);
});
Object.keys(DOC_TYPES).forEach(function (k) {
  SETTING_DEFS.push(['reopenBy.' + k, '確認済みの書類を直せる人：' + DOC_TYPES[k].label + '（creator＝作った人も / approver＝確認する人だけ）', REOPEN_BY_PRESET[k] || 'creator']);
});

/*
 * ここから下は、流れ（ストリーム）ごとの定数を置く場所です。
 * 各ストリームは自分のブロックの中にだけ定数を足します（ほかのブロックは触りません）。
 * AI_POLICY_DEFAULT・BASE_RULES・書き方の案内の「要確認」の言い回しを変えてよいのは C だけです。
 */

// ==== WS-A ====
/** 一覧の札「確認中 1」：確認中のまま残っている項目の数（一覧・確認待ちは記録の内容を読まないので、記録の行に持つ） */
TABLES.records.cols.push(['pendingCount', '確認中の項目', 'num']);
/** 一覧の「確認コード」：確認した版の封印の最初の8文字（一覧は記録の内容を読まないので、記録の行に持つ。確かめるのは開く・印刷・書き出しのとき） */
TABLES.records.cols.push(['approvedCode', '確認コード']);
/** 確認（承認）のしくみの文（エラーのコードはそのまま。文だけ場面に合わせる） */
var APPROVAL_TEXT = {
  DELETE_SUBMITTED: '提出中の書類です。先に「提出を取り消す」を押してください。',
  DELETE_APPROVED: '確認済みの書類を削除できるのは、園長・本部・管理者です。',
  DELETE_WAITING: '提出中の書類を削除できるのは、その園の主任・園長です（重なって作られた書類の片づけ）。',
  DELETE_NO_EDIT: 'この記録を書きかえる権限がないため、削除できません（見るだけの設定です）。',
  RESTORE_NO_EDIT: 'この記録を書きかえる権限がないため、元に戻せません（見るだけの設定です）。',
  REASON_SHORT: '理由を4文字以上で書いてください（記号やスペースだけでは数えません）。',
  RETURN_REASON: '差し戻す理由を書いてください。',
  PENDING_REASON: '分からない理由を書いてください（例：受診結果待ち）。',
  SHARED: '共有アカウントでは確認できません。',
  SELF_WRITER: '記入者があなたになっている書類は、自分では確認できません（クラスのiPadなどで書いた書類も同じです）。',
  NOT_APPROVER: 'この書類を確認できる人ではありません。確認する人：',
  WITHDRAW: '提出を取り消せるのは、作った人です。',
  REOPEN_BY_APPROVER: 'この書類を直すには、園長・主任に『直す』を押してもらってください。',
  REOPEN_MODE: '直し方を選び直してください。',
  CHECK_GONE: '確かめることが見つかりません。画面を開き直してください。',
  MARKER_FIX: '「要確認」は、確かめて文を直してから保存してください。',
  ALERT_TYPE: '第一報を送れるのは、ヒヤリハット報告です。',
  ALERT_STATE: '提出したあとは、第一報のボタンは使いません（確認する人には提出のお知らせが届いています）。急ぐときは口頭で伝えてください。',
  RESTORE_APPROVED: '確認済みの書類を元に戻せるのは、園長・本部・管理者です。',
  RESTORE_WAITING: '提出中の書類を元に戻せるのは、その園の主任・園長です。',
  PLAN_LOCKED: '計画は確認済みです。ねらい・内容など計画の部分を直すときは「計画を直す」を押してください。振り返り（評価・反省、実際・変更）はそのまま書けます。',
  // 計画を確認したあとに書式に足した行（「土」など）に振り返りを書いた（見直し2・G1）。{rows} は行の見出し
  PLAN_ROW: '「{rows}」の行は、確認した計画にありません。その行に振り返りを書くときは「計画を直す」を押して、計画に足してください（ほかの行の振り返りは、そのまま書けます）。書いた文は画面に残っています。',
  NO_VERSION: 'この版の「確認した版」は見つかりませんでした。'
};

// ==== WS-B ====
// 利用を止めた職員の再開は管理者だけ（削除して足し直す・申請の承認・契約の終わりの日を変える、のどの道でも同じ答え。spec 4.3）
ERROR_TEXT.RESUME_ADMIN = '利用を止めた職員の再開は管理者に頼んでください。';
// 園長・本部は、契約の終わりの日に過ぎた日を入れない（すぐに使えなくなるのに、確かめる画面がなく、自分では戻せないため）
ERROR_TEXT.LEFT_PAST = '契約の終わりの日に、過ぎた日は入れられません。もう辞めた人は「退職する」を使ってください（何が変わるかを確かめてから止められます）。';
// 今までの共有を調べる途中の情報（続き）が、分けてもキャッシュに入らないほど大きい（とても大きなフォルダ。ふつうはない）
ERROR_TEXT.SCAN_TOO_BIG = 'アプリのフォルダがとても大きく、調べる途中の情報を覚えておけませんでした。少し時間をおいて、もう一度はじめから押してください。続くときは、システムの担当の方に知らせてください。';
// アプリのフォルダ（FOLDER_ID）を開けなかった（ドライブの一時的なエラー・持ち主でないアカウントからのメニュー）。作り直さずに断る（Folders.root。見直し1・G4）
ERROR_TEXT.FOLDER_OPEN = 'アプリのフォルダ（ドライブ）を開けませんでした。少し待ってから、もう一度お試しください。続くときは、管理者が「動作の点検」をアプリの持ち主のアカウントで動かしてください。';

// ==== WS-C ====
/** 法人の設定で名前の置き換えをしないとき、AIの利用ルールの最初に出す文（spec 1.3。Ai.policyText） */
var AI_MASK_OFF_POLICY = '※いまは、名前の置き換えをしない設定です。文章の中の名前も、そのままAIの会社に送られます。';

// ==== WS-D ====

// ==== WS-E ====
/** 共有の端末（クラスのiPadなど）で保存するときは、記入者（だれが書いたか）が要る（spec 3.2。RecordSave.prepare） */
ERROR_TEXT.WRITER_REQUIRED = '共有の端末で書くときは「記入者（だれが書きましたか）」を選んでください。';
/**
 * 日誌・週案・月案の書類の枠（1つのクラスの1日・1週・1か月に元の記録は1つ。spec 5.6）に、ほかの元の記録があって
 * 元に戻す・削除から戻す・別保存を反映するができないとき（RecordSave.slotFor）。{slot}「9/2のうさぎ組の日誌」・{who}・{unit}「日」・{what}
 */
ERROR_TEXT.SLOT_TAKEN = '{slot}は、{who}がもう作っています。同じクラスの同じ{unit}の書類が2つにならないように、{what}';
/**
 * 同じ日の書類の「別保存」が、元の記録とちがう日・クラスにあるときは、元の記録に反映しない（RecordSave.applySlot）。
 * 反映すると元の記録が別の日の書類になり、その日の元の記録がなくなるため
 */
ERROR_TEXT.COPY_MOVED = 'この別保存は、元の記録と日付かクラスがちがうため、反映できません（反映すると、元の記録の日付やクラスまで変わってしまいます）。別保存の日付とクラスを確かめてから、保存・提出してください。';
/** 変更の記録に一部しか残っていない（長いため切った）項目は、元に戻さない（History.assertRestorable。spec 5.7） */
ERROR_TEXT.HISTORY_SHRUNK = 'この項目は長いため、変更の記録に一部しか残っていません。元に戻せません。';
/** 別保存のわけ（sameDay：同じ日の書類がもうあった・version：開いたあとにほかの人が保存した）。画面の「この記録は別保存です」の文に使う */
TABLES.records.cols.push(['conflictReason', '別保存のわけ']);

var GS_V_Config = '6.0.0';
