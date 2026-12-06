# ほいくAI（Google Cloud 版・MVP）

複数の保育園を運営する法人向けの Web アプリです。スマホ・タブレット・パソコンのブラウザで使います。
オーナーが決めた 51 項目の採否（`docs/spec/71-decisions.md`）をもとに、**MVP 候補として先に作った版**です。
何を入れて何を入れていないか、オーナーに確認が要ることは `docs/spec/70-integrated.md`（統合仕様）にまとめています。

**この版は、Google Cloud に置く前提です**（2026-12-06 のオーナー指示）。それまでの AWS 前提の版は、となりの `hoiku-aws/` に、そのままバックアップとして残しています（11 章）。できること・守っている要件は、AWS 版と同じです。変わったのは「どこに置くか」と、それに合わせた起動・つなぎ方・定期の仕事の動かし方だけです。

いま できること：

- **役割ごとの入口**：本部（1 人ずつ）／園長（1 人ずつ）／主任・職員（園ごとの共有アカウント）。使える機能は、本部が役割ごと・アカウントごとに増やしたり減らしたりできる
- **AIに相談**：法人の資料を読んでから、どの資料に書いてあったかを付けて答える。写真・ファイルを付ける、画像をつくる（月の上限つき）、自分の履歴をさがす・消す
- **書類**：業務 → 書類 → ひな形 の順に選ぶ。標準のひな形と、園の Excel・Word（そのままの形で記入）。足りない所だけ聞く。確認依頼と裏付けチェックは書類ごとに要る／要らない
- **保存先**：書類・下書き・相談履歴・資料の中身は、法人の Google ドライブ か OneDrive の 1 つのフォルダに置く。つなぐまでは「試用モード」
- **ホーム**：3 つのデザイン（見た目だけ切りかえ）、お知らせ・必須タスク、外部リンク、カードの並べ替え・お気に入り、カレンダー
- **業務**：シフト（見る・つくる）、職員台帳、給与の目安、各園の状況（数だけ）
- **はじめの設定**（`/setup`）：導入のときに することを、7 つの段で順番に案内する
- **運営者画面**（`/operator`）：法人の作成・停止、モデルの設定、単価表、利用量と原価（CSV）。相談・書類・資料の中身は見えない
- **あそびば**：子どもが触って遊べる 8 つのあそび（ログインなしでも遊べる）

園児・保護者の台帳は持ちません。法人が Google Workspace を契約している必要は ありません（OneDrive の法人も、どちらも つながない試用モードの法人も使えます）。

## 1. 手元で動かす（5 分）

Node.js 22.18 以上が必要です。データベースの準備は不要です（中に入っています）。Google Cloud のアカウントも要りません。

```bash
cd hoiku-gcp
npm install
npm start
```

ブラウザで `http://localhost:8080/o/mihon` を開きます。見本の法人「みほん福祉会（デモ）」が入っています（人も園も、すべて架空です）。

- AI の鍵を入れていない間は、AI の答えは **「見本の返事」** です（資料の該当行を並べるだけの簡単なもの。画面にも そう出ます）。
- 保存先をつないでいないので、**「試用モード」** で動きます（4 章）。
- データは `./data/pg` に残ります。はじめの状態に戻したいときは、サーバーを止めて `DATA_DIR` に べつの場所を指定して起動してください。

### 見本のログイン

パスワードは全員 `hoiku-demo` です。

| ログインID | 役割 | 見るところ |
|---|---|---|
| `rijicho` | 本部・代表管理者 | はじめの設定、機能と権限、相談履歴を読める人の指定、全部の画面 |
| `honbu` | 本部 | 資料・書式・書類ボタンの設定・園とアカウント・お知らせ・各園の状況（相談履歴は見えない） |
| `encho` | 園長（みほん第一保育園） | 確認待ちの書類、シフトづくり、給与の目安、園のお知らせ |
| `shunin1` | 第一園の **主任用の共有アカウント** | 園長とほぼ同じ入口（給与の目安は、共有アカウントには出ない） |
| `staff1` | 第一園の **職員用の共有アカウント** | AIに相談、書類、あそびば、シフトを見る |
| `encho2` `shunin2` `staff2` | 第二園の園長・共有アカウント | 園をまたいで見えないことの確認用 |
| `shunin` `hana` `midori` `taiyo` `sora` | 個人のアカウント（主任・保育士） | 前の版からの見本。個人のアカウントも使えることの確認用 |

- 共有アカウントは、園のみんなで同じ ID とパスワードを使います（名前は「みほん第一保育園 職員」のように出ます）。相談の履歴も、そのアカウントを使う人どうしで見えます。
- `honbu` は、メールアドレス `honbu@mihon.example`（架空）とパスワードでも入れます。
- 見本には、お知らせ・必須タスク、外部リンク（架空の行き先）、書類のカテゴリーと標準ひな形、職員台帳（架空の名前）、第一園の今月のシフトが入っています。

### デモの順番（おすすめ）

1. `staff1` で入る →「AIに相談する」に「避難訓練の担当はだれ？」→ 資料名つきの答え。担当が書かれていない日は「確認できませんでした」
2. 「書類をつくる」→ 業務と書類を選ぶ → メモを書く（マイクでも可）→「AI で欄を整える」→ 仕上げる → ファイルを取り出す
3. ホームの「お知らせ・必須タスク」で「済みにする」、「シフト」で今月の表を見る
4. 右上のメニュー →「ログアウト」→ `encho` で入る → 確認待ちの書類、シフトをつくる・直す、給与の目安
5. `rijicho` で入る → メニューの「はじめの設定」→ 7 つの段を上から。デザインを切りかえる、動作確認の「ためす」を押す
6. `http://localhost:8080/operator`（下の「運営者画面」）→ 利用量と原価、法人の作成
7. ログイン画面の「あそぶ」→ あそびば（こどもモードは長押しで終了）

### コンテナで動かす（Cloud Run と同じ形）

```bash
docker build -t hoiku-ai .
docker run --rm -p 8080:8080 -e DATABASE_URL=postgres://ユーザー:パスワード@ホスト:5432/hoiku -e SEED_DEMO=1 -e AI_SAMPLE=1 hoiku-ai
```

PostgreSQL につなぐと「本番」とみなします。AI の鍵がなく `AI_SAMPLE=1` もないときは、AI を使う所でエラーになります（見本の返事で ごまかしません）。

## 2. ログインの 4 つの入り方

| 入り方 | だれが使う | そなえ |
|---|---|---|
| 法人コード＋ログインID＋パスワード | みんな。共有アカウントは これ | なし |
| メールアドレス＋パスワード | メールを登録したアカウント | 本部・園長が「職員」の画面でメールを入れる |
| Google でログイン | メールを登録した個人のアカウント | `LOGIN_GOOGLE_…` の環境変数 |
| Microsoft でログイン | 同上 | `LOGIN_MS_…` の環境変数 |

- Google・Microsoft のボタンは、環境変数を入れたときだけ出ます。登録済みのメールと一致したアカウントにだけ入れます（自動では作りません。共有アカウントには入れません）。
- 招待メールは ありません。本部（自園については園長）が、登録・止める・消す・パスワードの出し直しをします。
- ワンタップでの交代は なくなりました。使いおわったらログアウトします。しばらく使わないと自動でログアウトします。
- くわしくは `docs/login.md`。

## 3. はじめの設定（`/setup`）

本部の人（代表管理者）が、導入のときに することを順番に進める画面です。運営者が導入支援で いっしょに進めることも想定しています。

| 段 | すること | 行き先（もとからある画面） |
|---|---|---|
| 1 保存先をつなぐ | Google ドライブ／OneDrive をつなぐ。「あとで」にして試用モードのまま進めてもよい | ドライブ連携 `/connect` |
| 2 園とアカウント | 園、共有アカウント（主任用・職員用）、園長、本部の人。Excel／CSV からまとめて登録もできる | `/people`、職員台帳 `/staff` |
| 3 役割ごとの機能 | 職員・主任・園長が使える機能を決める | 機能と権限 `/access`、設定 `/settings` |
| 4 書類のひな形 | 標準のひな形を使う／自分のひな形を入れる | 書類ボタンの設定 `/docset`、書式 `/templates` |
| 5 AI が見てよいフォルダ | AI に読ませる範囲と、見てよい人 | `/connect`（試用モードの間は資料 `/materials`） |
| 6 デザイン | 法人の はじめの見た目を 3 つから選ぶ | この画面の中 |
| 7 動作確認 | 保存先へ試し書き、AI へ試しの質問、役割ごとの入口の確認 | この画面の中 |

- 作ったばかりの法人では、代表管理者が はじめてログインしたとき（パスワードを決めたあと）に、自動で この画面に出ます（1 回だけ）。
- 「済み／あとで／まだ」を法人ごとに覚えます。途中でやめても、ホームのいちばん上の「はじめの設定の つづきへ」か、メニューの「はじめの設定」から続けられます。
- 園とアカウントがそろっている・保存先がつながっている・動作確認が通った、は中身を見て自動で「済み」になります（自分で「まだ」に戻せます）。
- 動作確認の「AI へ試しの質問」は、鍵がないときは「見本の返事が返りました（本物の AI には、まだ つながっていません）」と出ます。

## 4. 保存先と試用モード

- **保存先**：法人ごとに、Google ドライブ か OneDrive の 1 つのフォルダ。この中に `資料` `ひな形` `下書き` `完成書類` `相談履歴` `添付` `画像` `業務` のフォルダを用意し、中身（本体）は ここに置きます。運営側（Google Cloud）のデータベースには、題名・日時・保存先のファイル ID などの**参照情報だけ**を持ちます。
  - 「法人の Google ドライブ」は法人の持ち物で、アプリを置く Google Cloud（Cloud SQL など）とは べつのものです。**Google Cloud 側に本文を恒久保存しない**原則は、AWS 版のときと同じです。Cloud Storage や Firestore に本文を置くこともしません。
- **試用モード**：保存先が まだつながっていない法人（見本の法人・試用中）は、データベースの中の置き場に保存します。画面に「試用中：保存先がつながっていません」と出ます。つないだあと、ドライブ連携の画面の「保存先へ移す」で保存先へ移し、データベースからは消します（途中で止まっても、もう一度押せば続きから）。
  - これは「本文をデータベースに恒久保存しない」原則の例外です。認めるかどうかは、オーナーの確認待ちです（統合仕様 6 章）。
- 保存先をつなげるのは本部だけです。つながりが切れたときは、試用モードには落とさずに「保存先につながりません」と知らせます（本文がデータベースに入らないように）。
- 保存先とは別に、**取り込みの連携**（保存先のフォルダを読むだけ。資料として取り込む）もあります。
- 使うには、提供元の設定（`GOOGLE_CLIENT_ID` など）が要ります。もらう許可（スコープ）・手順・まだ確かめていないことは `docs/connect.md`（保存先は 13 章）。設定がない間は、「つなぐ」ボタンの所に「準備中」と出ます。

## 5. 運営者画面（`/operator`）

サービスを運営する人のための画面です。法人の画面とは、入口・セッション・クッキーが別です。

- 入れるのは、`OPERATOR_EMAILS` に書いた Google アカウントだけです（Google の画面で本人を確かめます。`LOGIN_GOOGLE_CLIENT_ID`／`LOGIN_GOOGLE_CLIENT_SECRET` も要ります）。Google 側の「承認済みのリダイレクト URI」に `https://（入口）/operator/api/login/callback` を足してください。
- **手元で確かめるとき**：`OPERATOR_DEV=1 OPERATOR_EMAILS=op@mihon.example npm start` で起動して `http://localhost:8080/operator` を開き、「仮の入口から入る」を押します（メールアドレスは架空のものでかまいません。`COOKIE_SECURE=1` のとき、または本物のデータベースにつないでいるときは、仮の入口は出ません。Google Cloud の配置の定義は、`OPERATOR_DEV` を決して入れません）。
- できること：法人の一覧・作成・停止／再開、代表管理者のパスワードの出し直し、法人ごとの設定（標準モデル、上位モデルを使えるか、画像生成の月の上限、原価の目安を本部に見せるか）、全体のモデルの設定、単価表、利用量と原価（法人／園／アカウント／機能／モデル／日ごと、CSV）、操作の記録。
- **運営者画面からは、相談の中身・書類・資料・保存先の中は見えません**（読むための API がありません）。利用の記録にも本文は入っていません。
- 原価：「単価表」にモデルごとの単価を入れると、AI を使うたびに その時点の単価で原価を出して残します。単価を入れる前の記録は「単価なし」と出ます。**原価は目安です。実際の請求と突き合わせて確かめてください。**

### 法人を追加する

**運営者画面（おすすめ）**か、コマンドで作ります。初期パスワードは 1 回だけ表示されます。

```bash
npm run cli -- org:create --code sakura-kai --name "○○会" --owner-login rijicho --owner-name "代表の方の名前"
npm run cli -- user:reset --code sakura-kai --login rijicho
npm run cli -- org:list
```

代表管理者が最初のログインでパスワードを決めると、「はじめの設定」に案内されます。
導入支援として提供元がまとめて入れるときは、次の道具も使えます（`--dry` で確かめるだけ）。

```bash
npm run cli -- import:classes --code sakura-kai --file classes.xlsx --dry
npm run cli -- import:users --code sakura-kai --file staff.xlsx --out passwords.csv
```

Google Cloud の上のデータベースに対して動かす方法は 8.9。

## 6. 設定（環境変数）

鍵・トークンは、コードやファイルには書きません（Google Cloud では **Secret Manager** に入れ、Cloud Run が環境変数として差し込みます）。AI のモデルの名前は、環境変数か運営者画面の「モデルの設定」で決めます（運営者画面が優先）。

| 名前 | 内容 |
|---|---|
| `PORT` | 待ち受けるポート（既定 8080）。**Cloud Run では Cloud Run が入れるので、自分では設定しない** |
| `INSTANCE_CONNECTION_NAME` | Cloud SQL の接続名（`プロジェクト:地域:インスタンス`）。Cloud Run の「Cloud SQL 接続」でできる unix ソケット `/cloudsql/…` へつなぐ。`DB_USER` `DB_PASSWORD` `DB_NAME` と いっしょに使う |
| `DATABASE_URL` | PostgreSQL の接続文字列（手元の PostgreSQL、Cloud SQL Auth Proxy）。または `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` |
| `DB_POOL_MAX` | 1 台が DB に同時に張る接続の上限（アプリの既定 5。配置の定義は 10 を入れる）。8.10 |
| `DB_SSL` `DB_SSL_CA` `DB_MIGRATE` `DB_SOCKET_DIR` | TCP でつなぐときの暗号化（`require`）と Cloud SQL のサーバー CA の場所／`0` で、起動のときに表をそろえない／ソケットの親フォルダ（確かめ用。既定 `/cloudsql`）。ふつうは入れない。`docs/gcp-runtime.md` の 1 章 |
| `DATA_DIR` | 接続先を指定しないときの、内蔵データベースの置き場所（既定 `./data/pg`） |
| `SEED_DEMO` | `1` で、本物のデータベースにも見本の法人を入れる |
| `COOKIE_SECURE` | `1` で HTTPS 専用のクッキーにする（本番は必ず `1`。配置の定義は いつも入れる） |
| `OPENAI_API_KEY` | GPT の鍵 |
| `GEMINI_API_KEY` | Gemini の鍵（GPT と両方入れてもよい） |
| `GEMINI_VIA` | `vertex` で、Gemini を **Vertex AI** 経由で呼ぶ（鍵は要らない。Cloud Run のサービスアカウントの権限で呼ぶ）。場所は `VERTEX_LOCATION`（既定は東京）。8.11 |
| `AI_PROVIDER` | 既定の提供元 `openai` か `gemini`（省略可。モデル名の頭に `gemini:` のように付けても選べる） |
| `AI_MODEL_CHAT` | 相談・下書きに使う標準モデルの名前 |
| `AI_MODEL_FAST` | 軽い処理用のモデル（省略可） |
| `AI_MODEL_PREMIUM` | 上位モデル（本部が指定したアカウントだけが使う。省略可） |
| `AI_MODEL_IMAGE` | 画像をつくるモデル（省略可。ここにも運営者画面の設定にも無いと、画像づくりは使えない） |
| `AI_MODEL_EMBED` | 埋め込みモデル（省略可。試用モードの資料さがしだけが使う。保存先の検索では使わない） |
| `GEMINI_MODEL_CHAT` `GEMINI_MODEL_FAST` `GEMINI_MODEL_PREMIUM` | Gemini のモデルの名前。`AI_MODEL_…` が空のときに使う（省略可） |
| `OPENAI_BASE_URL` `GEMINI_BASE_URL` | 接続先を変えるとき（省略可。ふつうは入れない） |
| `AI_SAMPLE` | `1` で、鍵がないときに「見本の返事」で動かす。内蔵データベースのときは既定で有効（`0` で切る）。**本番（PostgreSQL）で鍵がなく、これもないときは、AI を使うとエラーになる**。配置の定義は入れない |
| `IMAGE_USER_MONTHLY_DEFAULT` `IMAGE_ORG_MONTHLY_DEFAULT` | 画像づくりの月の上限の既定（アカウントごと 20 枚・法人ごと 200 枚）。法人ごとの上限は運営者画面で決める |
| `OPERATOR_EMAILS` | 運営者画面に入れる Google アカウントのメール（カンマ区切り）。**空なら、だれも入れない** |
| `OPERATOR_DEV` | `1` で、運営者画面に「仮の入口」を出す（手元の確認用）。**`COOKIE_SECURE=1` のとき、本物のデータベースにつないでいるときは無効** |
| `LOGIN_GOOGLE_CLIENT_ID` `LOGIN_GOOGLE_CLIENT_SECRET` | 「Google でログイン」と、運営者画面のログインに使う。**ドライブ連携の鍵とは別の名前**（同じ値を入れてもよい） |
| `LOGIN_MS_CLIENT_ID` `LOGIN_MS_CLIENT_SECRET` `LOGIN_MS_TENANT` | 「Microsoft でログイン」を使うとき。`LOGIN_MS_TENANT` は省略可（既定 `common`） |
| `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` | Google ドライブ（保存先・取り込み）を使うとき。`docs/connect.md` |
| `MS_CLIENT_ID` `MS_CLIENT_SECRET` | OneDrive（保存先・取り込み）を使うとき |
| `APP_BASE_URL` | 利用者が開く https の住所（連携などの戻り先に使う。本番では必ず） |
| `CONNECT_KEY` | 保存先の更新用トークンを暗号化する鍵（本番では必ず。作り方は `docs/connect.md`） |
| `TASKS_INVOKER_EMAIL` `TASKS_AUDIENCE` `TASKS_REQUIRE_OIDC` | 定期の仕事の入口（`/tasks/…`）の守り。Cloud Scheduler のサービスアカウントのメール、OIDC トークンの あて先、`1` で OIDC だけを受け付ける。配置の定義が入れる（8.5） |
| `CLIENT_IP_FROM_RIGHT` | ログインの試行制限が見る「接続元」を、`X-Forwarded-For` の後ろから何番目にするか。Cloud Run に直接＝`1`（既定）、ロードバランサだけを入口にしたとき＝`2`。配置の定義が入れる（8.6） |
| `VERTEX_LOCATION` `VERTEX_PROJECT` `GOOGLE_CLOUD_PROJECT` | Vertex AI の場所（既定 `asia-northeast1`）とプロジェクト。`GOOGLE_CLOUD_PROJECT` は配置の定義が入れる（記録の追いかけ番号にも使う）。8.11 |
| `TASKS_BUDGET_MS` `LOCAL_TIMERS` `LOG_FORMAT` `SHUTDOWN_GRACE_MS` | 定期の仕事 1 回の持ち時間（既定 150 秒）／アプリの中のタイマー（Cloud Run では動かさない）／記録の形（Cloud Run では JSON）／止まるときに待つ時間（既定 8 秒）。ふつうは入れない。`docs/gcp-runtime.md` の 6 章 |

`GOOGLE_OAUTH_BASE` など宛先を差しかえる変数は、自動テストと手元の確認のためだけのものです。本番では設定しないでください。`TASKS_SECRET`（定期の仕事の合い言葉）も、ふつうは本番では使いません（Cloud Scheduler の OIDC が通らないときだけ、8.5 の手順で 配置の定義が入れます）。そのほかの細かい設定（ログの形、止まるときの待ち時間など）は、`docs/gcp-runtime.md` と `server/` の各ファイルの先頭の説明を見てください。

## 7. テスト

```bash
npm test
```

手元用のデータベース（メモリ上）と見本の AI、にせの Google／Microsoft のサーバー（この機械の中だけ）で動きます。外には出ません。Google Cloud のアカウントも要りません。
確かめていること：法人どうしの分離、機能ごとの権限、ログインの 4 方式と共有アカウント、保存先（置く・読む・検索・移す・切れたとき）、相談と履歴、書類の流れ、お知らせ・リンク・テーマ、業務（シフト・台帳・給与の目安）、運営者画面と原価、はじめの設定、Google Cloud 向けの部分（つなぎ先の決め方、定期の仕事の入口の守り など）。

本物の PostgreSQL で確かめるときは `TEST_DATABASE_URL=postgres://…` を付けます。画面のファイルは `node --check web/js/*.js` で文法だけ確かめられます。

## 8. Google Cloud に置く

構成：**Cloud Run**（このアプリのコンテナ 1 つ。東京 `asia-northeast1`）→ **Cloud SQL for PostgreSQL 16**（Cloud Run の Cloud SQL 接続＝unix ソケット）。鍵は **Secret Manager**、イメージは **Artifact Registry**（**Cloud Build** で作る）、定期の仕事は **Cloud Scheduler** → アプリの `/tasks/…`。HTTPS は Cloud Run の既定の URL（`https://…run.app`）か、独自ドメイン。

```
利用者のブラウザ ──https──▶ Cloud Run「hoiku」（東京）──unix ソケット──▶ Cloud SQL（PostgreSQL 16）
                              │  ▲                                     参照情報だけ。試用モードの間だけ本文
                              │  └── Cloud Scheduler（OIDC 付きで /tasks/… を呼ぶ）
                              ├──▶ 法人の Google ドライブ／OneDrive（本文の置き場。法人の持ち物）
                              └──▶ AI（GPT／Gemini の API、または Vertex AI）
   Secret Manager ──(起動のときに環境変数へ)──▶ Cloud Run     Artifact Registry ◀── Cloud Build
```

**定義（`infra/`、`cloudbuild.yaml`、`Dockerfile`）は ありますが、まだ実際には配置していません**（この開発環境には Google Cloud の認証情報がないため。確かめた範囲は 12 章）。

置き方は 2 通りあります。どちらも同じものができます。

- **gcloud だけ**：`infra/deploy.sh`（下の手順は、こちらで書いています）
- **Terraform**：`infra/terraform/`（手順は `infra/terraform/README.md`）

### 8.1 用意するもの

- Google アカウントと、**課金を有効にした Google Cloud のプロジェクト**（[コンソール](https://console.cloud.google.com/) で作る。プロジェクト ID を控える）。Google Workspace の契約は要りません。
- 作業する人の権限：そのプロジェクトの「オーナー」（はじめの 1 回。API の有効化と権限の設定があるため）。
- [Google Cloud CLI（gcloud）](https://cloud.google.com/sdk/docs/install)。Docker は要りません（イメージは Cloud Build が作ります）。
- AI の鍵（GPT か Gemini。Vertex AI を使うなら鍵は要りません）。
- 独自ドメインを使うなら、そのドメインの DNS を変えられること。

```bash
gcloud auth login
gcloud config set project （プロジェクト ID）
export PROJECT_ID=（プロジェクト ID）
```

### 8.2 土台を作る（API・イメージの置き場・サービスアカウント・データベース）

```bash
infra/deploy.sh setup
```

- 使う API を有効にし、Artifact Registry、3 つのサービスアカウント、Cloud Build に渡すソースの置き場（Cloud Storage のバケット `（プロジェクト ID）-hoiku-build-src`。7 日で自動で消える）、Cloud SQL（PostgreSQL 16・東京）、データベース `hoiku` を作ります。Cloud SQL ができるまで 10 分ほど かかります。
- データベースのパスワードは自動で作り、Secret Manager（`hoiku-db-password`）に入れます。画面には出ません。
- データベースは、**保存データの暗号化（Google Cloud では はじめから有効）・毎日のバックアップ（7 回分）・時点を指定した復元（7 日分）・削除防止**つきです。試用モードの本文は、バックアップにも残ります。
- 小さく試すだけなら `DB_TIER=db-g1-small infra/deploy.sh setup`（安いが、Cloud SQL の SLA の対象外）。

### 8.3 鍵を入れる（Secret Manager）

```bash
infra/deploy.sh secrets
```

鍵を 1 つずつ たずねます（打った文字は画面に出ません）。**使わないものは、空のまま Enter** で とばします。`CONNECT_KEY` は、空のまま Enter で自動で作ります。あとから足すときは、もう一度 このコマンドを動かすか、次のようにします。

```bash
printf '%s' "（鍵の値）" | gcloud secrets versions add hoiku-openai-api-key --data-file=-
```

| シークレットの名前 | 環境変数 | 中身 |
|---|---|---|
| `hoiku-openai-api-key` | `OPENAI_API_KEY` | GPT の API キー |
| `hoiku-gemini-api-key` | `GEMINI_API_KEY` | Gemini の API キー |
| `hoiku-connect-key` | `CONNECT_KEY` | 保存先の更新用トークンを暗号化する鍵 |
| `hoiku-google-client-secret` | `GOOGLE_CLIENT_SECRET` | Google ドライブ連携のクライアント シークレット |
| `hoiku-ms-client-secret` | `MS_CLIENT_SECRET` | OneDrive 連携のクライアント シークレット |
| `hoiku-login-google-client-secret` | `LOGIN_GOOGLE_CLIENT_SECRET` | 「Google でログイン」・運営者画面のクライアント シークレット |
| `hoiku-login-ms-client-secret` | `LOGIN_MS_CLIENT_SECRET` | 「Microsoft でログイン」のクライアント シークレット |
| `hoiku-db-password` | `DB_PASSWORD` | データベースのパスワード（8.2 で自動で入る） |

- アプリのサービスアカウントが読めるのは、**値を入れたシークレットだけ**です。
- OAuth のクライアント（Google／Microsoft）は、8.6 で入口の URL が決まってから作っても かまいません。そのときは、あとで `secrets` と `deploy` を もう一度動かします。

### 8.4 イメージを作って、Cloud Run に出す

```bash
infra/deploy.sh build

OPERATOR_EMAILS=（運営者の Google アカウントのメール） \
ENV_VARS='AI_MODEL_CHAT=（モデルの名前）|GOOGLE_CLIENT_ID=（あれば）|LOGIN_GOOGLE_CLIENT_ID=（あれば）' \
infra/deploy.sh deploy
```

- `ENV_VARS` には、秘密でない設定を「名前=値」で、`|` で区切って書きます（全体を `'…'` で囲む）（モデルの名前、`AI_PROVIDER`、各クライアント ID、`LOGIN_MS_TENANT` など）。モデルの名前は、あとから運営者画面でも決められます。
- 出力の「入口」が、アプリの URL（`https://hoiku-….run.app`）です。**Cloud Run の URL は はじめから HTTPS** なので、マイク（音声入力・こえチャリ）と安全なクッキーが使えます。
- **Google Cloud では「見本の返事」は出ません**（`AI_SAMPLE` を入れていないため）。AI の鍵（または Vertex AI）とモデルの名前を入れないと、AI を使う所はエラーになります。
- 見本の法人も入れたいときは `SEED_DEMO=1` を付けます。**本番では付けないでください。** 見本の法人（法人コード `mihon`）は、全員のパスワードが この README に書いてある同じものです。Cloud Run の URL を知っていれば だれでも入れて、AI を使えてしまいます（原価がかかります）。ためしに入れたときは、使い終わったら運営者画面で その法人を「停止」にしてください。
- `infra/deploy.sh build` は、ソースを自分のバケット（上の `…-build-src`）に置いてから Cloud Build を動かします。イメージを作る係（`hoiku-build`）に付けているのは、そのバケットを読む・イメージを置く・ログを書く・**このサービスだけ**を入れかえる権限です。
- 台数：既定は **0〜1 台**（使われていない間は止まり、だれかが開くと数秒で起きる）。いつも 1 台 起こしておくなら `MIN_INSTANCES=1`。同じ相談への同時の書き込みは、DB の札（`work_locks`）で 台をまたいで 1 つずつに並べます（新しい版へ切りかえる間は、古い台と新しい台が同時に受けるため）。ただし **2 台以上（`MAX_INSTANCES=2` など）での運用は、MVP では まだ確かめていません**（手元の 2 台では、発言が落ちないことを確かめました。保存先のフォルダづくりなど、台ごとの控えに頼る所が残っています。`docs/connect.md` の 12 章）。
- 1 つのリクエストの長さの上限は 900 秒にしています（相談の答えを少しずつ流すため。Cloud Run の上限は 3600 秒）。1 回に送れる大きさは、Cloud Run の決まりで 32 MB までです。
- 起動のときだけ CPU を増やす設定（起動時 CPU ブースト）と、`/health` を見る起動・生存の確かめを入れています（Cloud Run では、`/healthz` のような「z で終わる道」が Google の入口で止められることがあるため、`/healthz` は使いません。手元と Docker では `/healthz` も使えます）。

### 8.5 定期の仕事（Cloud Scheduler）

```bash
infra/deploy.sh scheduler
```

| ジョブ | 呼ぶ入口 | 周期（日本時間） | すること |
|---|---|---|---|
| `hoiku-sync-drive` | `POST /tasks/sync-drive` | 毎時 7 分 | ドライブ連携の見回り（24 時間 取り込んでいない連携を、少しずつ取り込む） |
| `hoiku-cleanup` | `POST /tasks/cleanup` | 毎日 3:20 | 古くなった行の掃除（ログインの試行・切れたセッションなど。本文は さわらない） |

Cloud Run は、使われていない間は止まるので、アプリの中のタイマーには頼りません。Cloud Scheduler が、専用のサービスアカウント（`hoiku-scheduler`）の **OIDC トークン**を付けて呼び、アプリが Google の署名・あて先・メールを確かめます（ほかの人が `/tasks/…` を呼んでも 401）。

**作ったら、必ず 1 回 動かして確かめます**（ここは、本物の Google Cloud では まだ一度も確かめていない所です）。

```bash
gcloud scheduler jobs run hoiku-cleanup --location asia-northeast1          # 「今すぐ実行」
sleep 60
gcloud scheduler jobs describe hoiku-cleanup --location asia-northeast1 --format='yaml(lastAttemptTime,status)'
gcloud run services logs read hoiku --region asia-northeast1 --limit 20 | grep '\[task\]'   # 「[task] cleanup 終わりました …」が出ていれば成功
```

- `status` に `code` が出ていなければ成功です。
- **401（`UNAUTHENTICATED`）のとき**：Cloud Run が、Google の署名を外したトークンをアプリに渡している見こみです（アプリは、署名のないトークンを通しません）。そのときは、**合い言葉の道**に切りかえます。

  ```bash
  TASKS_AUTH=secret infra/deploy.sh deploy       # 合い言葉を自動で作って Secret Manager に入れ、アプリに渡す
  TASKS_AUTH=secret infra/deploy.sh scheduler    # ジョブに、合い言葉のヘッダー（x-tasks-secret）を付ける
  ```

  Terraform のときは、`terraform.tfvars` に `tasks_auth = "secret"` を足して apply します。切りかえたら、上の確かめを もう一度します。
  合い言葉は 48 文字の乱数で、Secret Manager と、Cloud Scheduler のジョブの設定の中に入ります（ジョブの設定を見られる人には見えます）。そのあとの `deploy`・`scheduler` にも、同じ `TASKS_AUTH=secret` を付けてください（付けないと、OIDC だけに戻ります）。
- 403・404・500 のときは、Cloud Run のログ（`gcloud run services logs read hoiku …`）を見てください。

### 8.6 独自ドメイン（使うとき）

独自ドメインを使わないなら、8.4 の `run.app` の URL のままで使えます（この節は とばす）。

| 方法 | 向き | 料金 | メモ |
|---|---|---|---|
| **外部アプリケーション ロードバランサ＋Google 管理の証明書** | 本番 | 月 およそ 18 ドル〜（転送ルールの料金。**料金表では未確認**）＋通信量 | Google がすすめる方法。東京の Cloud Run にも使える |
| **Cloud Run のドメイン マッピング** | 試用・小さな運用 | 追加なし | **プレビュー機能**。東京（asia-northeast1）は対象の地域に入っている。Google は本番での利用をすすめていない |

```bash
# ロードバランサ：できたら、表示された IP アドレスに、ドメインの A レコードを向ける
CUSTOM_DOMAIN=hoiku.example.jp infra/deploy.sh lb

# または ドメイン マッピング：先に gcloud domains verify hoiku.example.jp で持ち主を確かめる。表示されたレコードを DNS に入れる
CUSTOM_DOMAIN=hoiku.example.jp infra/deploy.sh mapping
```

DNS が向いて証明書ができたら（15 分〜数時間）、アプリに新しい住所を教えます。

```bash
APP_BASE_URL=https://hoiku.example.jp infra/deploy.sh deploy     # 前に入れた設定（OPERATOR_EMAILS など）は そのまま残る
```

**ロードバランサのときは、独自ドメインで開けるのを確かめたあと、もう 1 回**：

```bash
APP_BASE_URL=https://hoiku.example.jp LB_ONLY=1 infra/deploy.sh deploy
```

`LB_ONLY=1` は 1 回付ければ、そのあとの `deploy` でも保たれます（元に戻すときは `LB_ONLY=0`）。これは、(a) `run.app` の URL から直接は開けなくし（ロードバランサを通ったものだけ受ける）、(b) ログインの試行制限が見る「接続元」の数え方を、ロードバランサ用（`CLIENT_IP_FROM_RIGHT=2`）に切りかえます。**この 2 つは必ず いっしょに変えます**（片方だけだと、全員が同じ接続元に見えたり、接続元を いつわれたりします）。大量のアクセスそのものを止めたいときは、ロードバランサに Cloud Armor のレート制限を足します（MVP の定義には入っていません）。

**接続元の数え方の確かめ（配置したら 1 回。入口の形を変えたら もう 1 回）**

「接続元」は、`X-Forwarded-For` という見出しの、後ろから何番目かで決めています（`run.app` に直接：1、ロードバランサの後ろ：2）。この数は、広く知られている並びに合わせたもので、**本物の Google Cloud では まだ見ていません**。数がずれると、全員が同じ接続元に見えて みんなのログインが止まったり、送る側が書いた にせの値を信じたりします。次のようにして確かめます。

1. 運営者画面（`/operator`）に入る。
2. そのままブラウザの開発者ツール（F12）の「コンソール」で、次の 1 行を動かす。

   ```js
   fetch('/operator/api/client-ip', { headers: { 'X-Forwarded-For': '203.0.113.9' } }).then((r) => r.json()).then(console.log)
   ```

3. 返ってきた `picked` を見る。
   - **自分の回線のアドレス**（「IP アドレス 確認」などで調べたもの）と同じ → 合っています。
   - `203.0.113.9`（いま自分で書いた にせの値）→ 数が大きすぎます。`CLIENT_IP_FROM_RIGHT` を 1 つ減らします。
   - 自分のものでも にせの値でもないアドレス（Google の入口のもの）→ 数が小さすぎます。1 つ増やします。
   - 直すとき：`ENV_VARS='CLIENT_IP_FROM_RIGHT=（数）' infra/deploy.sh deploy`（Terraform は `env = { CLIENT_IP_FROM_RIGHT = "（数）" }`）。`count` は、届いた値の数です（数を決める手がかり）。
4. `run.app` の URL と、独自ドメイン（ロードバランサ）の**両方**で確かめます（`LB_ONLY=1` にしたあとは、独自ドメインだけ）。

### 8.7 Google／Microsoft の OAuth の戻り先 URL

「入口」＝独自ドメインを使うなら `https://hoiku.example.jp`、使わないなら `https://hoiku-….run.app`。

| 使うもの | 登録する戻り先（リダイレクト URI） | 登録する所 |
|---|---|---|
| Google でログイン | `（入口）/api/login/google/callback` | Google Cloud コンソール →「API とサービス」→「認証情報」→ OAuth クライアント |
| 運営者画面のログイン | `（入口）/operator/api/login/callback` | 同上 |
| Google ドライブ（保存先・取り込み） | `（入口）/api/connect/google/callback` | 同上（Google Drive API の有効化と、同意画面のスコープも。`docs/connect.md`） |
| Microsoft でログイン | `（入口）/api/login/microsoft/callback` | Microsoft Entra 管理センター →「アプリの登録」 |
| OneDrive（保存先・取り込み） | `（入口）/api/connect/microsoft/callback` | 同上 |

- **Google の OAuth 同意画面とクライアントは、Cloud Run を置いたのと同じ Google Cloud プロジェクトに作れます。** 同意画面はプロジェクトに 1 つで、ドライブ連携・Google でログイン・運営者画面のログインが共通で使います。OAuth クライアントも 1 つにまとめられます（上の 3 つの戻り先を並べて登録し、`GOOGLE_CLIENT_…` と `LOGIN_GOOGLE_CLIENT_…` に同じ値を入れる）。
- ドライブのスコープ（`drive.readonly` など）は Google の「制限付きスコープ」で、だれでも使える形で公開するには Google の確認が要ります（`docs/connect.md` の 2 章）。ログインだけなら、その確認は要りません。
- 入口を `run.app` から独自ドメインに変えたら、戻り先も登録し直します（両方を登録しておいても かまいません）。`APP_BASE_URL` と 1 文字でも ちがうと失敗します。
- クライアント ID は `ENV_VARS`（8.4）、シークレットは 8.3 で入れ、`infra/deploy.sh deploy` をもう一度動かします。

### 8.8 運営者画面に入る → 法人を作る

1. `（入口）/operator` を開き、`OPERATOR_EMAILS` に書いた Google アカウントでログインする（8.7 の「運営者画面のログイン」の戻り先が要る）。
2. 「モデルの設定」で標準のモデルを決め、「単価表」に単価を入れる。
3. 「法人を作る」で、法人コード・名前・代表管理者を入れる。**初期パスワードは 1 回だけ表示**されるので、代表管理者に安全な方法で伝える。
4. 代表管理者が `（入口）/o/（法人コード）` から入ると、パスワードを決めたあと「はじめの設定」（3 章）に案内される。

運営者は、出し直したパスワードで法人に入ってはいけません（10 章の「運用の決まり」）。

### 8.9 CLI（`tools/cli.ts`）を Google Cloud で動かす

法人の追加・パスワードの出し直しは、**運営者画面でできます**（8.8）。コマンドを使うのは、一覧を見たいとき・Excel からまとめて入れるとき・運営者画面に入れなくなったときです。

**(a) Cloud Run ジョブ**（Cloud Run と同じイメージ・同じサービスアカウント・同じ Cloud SQL 接続で、1 回だけ動かす）

```bash
infra/deploy.sh job        # ジョブ hoiku-cli を作る（イメージを入れかえたら、もう一度）
gcloud run jobs execute hoiku-cli --region asia-northeast1 --wait --args=tools/cli.ts,org:list
gcloud run jobs execute hoiku-cli --region asia-northeast1 --wait \
  --args=tools/cli.ts,org:create,--code,sakura-kai,--name,○○会,--owner-login,rijicho,--owner-name,代表管理者
```

- 出力は Cloud Logging（コンソールの Cloud Run →「ジョブ」→ 実行 →「ログ」）で見ます。
- **気をつけること**：`org:create` と `user:reset` は、初期パスワードを出力します。ジョブで動かすと、**初期パスワードが Cloud Logging に残ります**（ログを見られる人に見えます）。ジョブで作ったときは、代表管理者に すぐログインしてパスワードを変えてもらってください（最初のログインで必ず変える決まりです）。気になるときは、運営者画面か (b) を使います。
- `import:users`（初期パスワードをファイルに書く）と、手元のファイルを読む `import:classes` は、ジョブでは使えません（ジョブからは、手元のファイルが見えず、書いたファイルも取り出せないため）。(b) を使います。

**(b) 手元の機械から、Cloud SQL Auth Proxy で**（出力は自分の画面だけ）

```bash
# Cloud SQL Auth Proxy を入れておく（https://cloud.google.com/sql/docs/postgres/sql-proxy）。作業する人に「Cloud SQL クライアント」の権限が要る
cloud-sql-proxy --port 5433 "${PROJECT_ID}:asia-northeast1:hoiku-pg" &
export DATABASE_URL="postgres://hoiku:$(gcloud secrets versions access latest --secret=hoiku-db-password)@127.0.0.1:5433/hoiku"
npm run cli -- org:list
npm run cli -- import:users --code sakura-kai --file staff.xlsx --out passwords.csv
unset DATABASE_URL; kill %1
```

### 8.10 Cloud SQL の接続数の考え方

- アプリは、1 台ごとに DB への接続を `DB_POOL_MAX` 本まで持ちます（配置の定義は 10）。使っていない接続は 30 秒で返します。
- **「Cloud Run の最大の台数 × `DB_POOL_MAX` ＋ CLI やジョブの分（数本）」が、Cloud SQL の `max_connections` を超えない**ようにします。超えると「too many connections」で失敗します。
- Cloud SQL の `max_connections` の既定は、メモリの大きさで決まります（めやす：db-f1-micro 25、db-g1-small 50、3.75 GB で 100。**公式の表では未確認。コンソールの「フラグ」か `show max_connections;` で確かめてください**）。
- 既定（最大 1 台 × 10 本）なら、どの大きさでも足ります。台数を増やすときは、`DB_POOL_MAX` を下げるか、DB を大きくします。新しい版を出すとき、数分のあいだ新旧の台が同時に動くので、**2 倍**を見ておきます。
- Cloud Run の「Cloud SQL 接続」には、Cloud Run 1 台あたり 100 接続までの上限もあります（公式の説明では未確認）。

### 8.11 Vertex AI を使う（入・切）

Gemini は、API キー（`GEMINI_API_KEY`）でも、**Vertex AI**（鍵なし。Cloud Run のサービスアカウントの権限）でも呼べます。GPT（既定）は、どちらの場合も API キーです。

- **入れる**：`ENABLE_VERTEX_AI=1 infra/deploy.sh setup` → `ENABLE_VERTEX_AI=1 … infra/deploy.sh deploy`（Terraform は `enable_vertex_ai = true`）。Vertex AI の API を有効にし、アプリのサービスアカウントに「Vertex AI ユーザー」を付け、`GEMINI_VIA=vertex` を入れます。場所は東京が既定です。使いたいモデルが東京にないときは `ENV_VARS='VERTEX_LOCATION=global'` のように変えます（**データが通る場所が変わる**ので、決める前に確かめてください）。
- **切る**：`ENABLE_VERTEX_AI` を付けずに `gcloud run services update hoiku --region asia-northeast1 --remove-env-vars GEMINI_VIA`。権限も外すなら `gcloud projects remove-iam-policy-binding … --role roles/aiplatform.user`。
- モデルの名前は、運営者画面か `GEMINI_MODEL_CHAT` などで決めます。原価の単価は、Vertex AI と Gemini API で ちがうことがあるので、運営者画面の「単価表」で別々に入れます。

### 8.12 新しい版を出す・戻す・ログを見る

```bash
infra/deploy.sh build && infra/deploy.sh deploy       # 新しい版（設定も そろえ直す）
gcloud builds submit . --config=cloudbuild.yaml --region=asia-northeast1 \
  --service-account="projects/${PROJECT_ID}/serviceAccounts/hoiku-build@${PROJECT_ID}.iam.gserviceaccount.com" \
  --gcs-source-staging-dir="gs://${PROJECT_ID}-hoiku-build-src/source"   # イメージだけ入れかえ（ソースは、hoiku-build が読めるバケットに置く）

gcloud run revisions list --service hoiku --region asia-northeast1          # 版の一覧
gcloud run services update-traffic hoiku --region asia-northeast1 --to-revisions （前の版の名前）=100   # 前の版に戻す
gcloud run services logs read hoiku --region asia-northeast1 --limit 100    # ログ（本文・鍵は出さない作りです）
```

- 新しい版は、`/health` が通ってから切りかわります。通らなければ、前の版のまま動きつづけます。切りかえの間は、古い台と新しい台が同時に動きます（同じ相談への書き込みは、DB の札で 1 つずつに並びます）。
- `gcloud builds submit` の最後の段（Cloud Run への入れかえ）が 403 で止まるとき：`hoiku-build` の権限を「このサービスだけ」にしぼっているためかもしれません（**本物では まだ確かめていません**）。`infra/deploy.sh build && infra/deploy.sh deploy` なら、自分の権限で出せます。直すなら `gcloud projects add-iam-policy-binding ${PROJECT_ID} --member=serviceAccount:hoiku-build@${PROJECT_ID}.iam.gserviceaccount.com --role=roles/run.developer`。
- データベースの表は、起動のときに自動でそろえます（何台かが同時に起動しても、1 台だけが行います）。
- バックアップから戻す：コンソールの Cloud SQL →「バックアップ」→「復元」、または時点を指定して新しいインスタンスに複製（`gcloud sql instances clone hoiku-pg hoiku-pg-restore --point-in-time '2026-12-06T03:00:00Z'`）。
- うまくいかないとき：`infra/terraform/README.md` の「知っておくこと」、`docs/spec/50-infra-ops.md` の 7 章。

## 9. おおよその月額のめやす

**確かめた日：2026-12-06。** 公式の料金表（[Cloud Run](https://cloud.google.com/run/pricing)・[Cloud SQL](https://cloud.google.com/sql/pricing)）を読んで計算しました。AI の利用料、法人のドライブの料金は別です。1 ドル 160 円で計算。

| 構成 | 中身 | 月のめやす |
|---|---|---|
| ためす | Cloud Run 0〜1 台（使った時間だけ）＋ Cloud SQL `db-g1-small`（SLA の対象外） | 30〜50 ドル（約 5 千〜8 千円） |
| **ふつう（既定）** | Cloud Run 0〜1 台 ＋ Cloud SQL `db-custom-1-3840`（1 vCPU・3.75 GB） | 55〜90 ドル（約 9 千〜1.4 万円） |
| いつも 1 台 | 上に加えて `MIN_INSTANCES=1`（最初の 1 回の待ちをなくす） | ＋13〜30 ドル |
| 独自ドメイン（ロードバランサ） | 転送ルール ほか | ＋18 ドル〜（**料金表では未確認**） |

前提と、確かめられた・られなかったこと：

- **Cloud Run**：東京は「Tier 1」の料金（料金表で確認）。リクエスト課金で、CPU 1 vCPU 秒 0.000024 ドル、メモリ 1 GiB 秒 0.0000025 ドル、リクエスト 100 万回 0.40 ドル。最小台数で起こしてあるだけの時間は、CPU 1 vCPU 秒 0.0000025 ドル。毎月の無料枠（18 万 vCPU 秒・36 万 GiB 秒・200 万リクエスト）あり。1 vCPU・1 GiB で、月に 200 時間 リクエストを受けていたとして 約 14 ドル。
- **Cloud SQL**：料金表のページは、地域を選ぶと数字が入れかわる作りで、**東京の数字は この開発環境からは読めませんでした**。読めたのは既定の表示（アイオワ）の数字です：Enterprise エディションで 1 vCPU 時 0.0413 ドル、メモリ 1 GiB 時 0.007 ドル、SSD 1 GiB 月 約 0.17 ドル、バックアップ 1 GiB 月 約 0.08 ドル、`db-g1-small` 1 時間 0.035 ドル、`db-f1-micro` 1 時間 0.0105 ドル。この数字で `db-custom-1-3840`＋10 GB は 月 約 51 ドル。**東京は これより 2〜3 割ほど高いことが多い**ので、表では幅を持たせています。決める前に、料金表で東京を選ぶか、[料金計算ツール](https://cloud.google.com/products/calculator)で確かめてください。
- Secret Manager・Artifact Registry・Cloud Scheduler・Cloud Build・Cloud Logging は、この使い方なら月に数ドルまで（無料枠に おさまることが多い。**個別の料金表は確かめていません**）。
- 2 つのゾーンにまたがる Cloud SQL（止まりにくい構成）にすると、Cloud SQL の分が約 2 倍になります。

### 9.1 開発・テストの間は、使うときだけ動かす（`infra/devcost.sh`）

```bash
PROJECT_ID=my-project infra/devcost.sh start
```

```bash
PROJECT_ID=my-project infra/devcost.sh stop
```

```bash
PROJECT_ID=my-project infra/devcost.sh status
```

- `start`：Cloud SQL を起こす → 定期の仕事（Cloud Scheduler）を再開 → アプリの `/health` が 200 になるのを確かめる。
- `stop`：定期の仕事を一時停止 → Cloud SQL を止める。止めている間にアプリを開くとエラーになります（データベースが止まっているため）。
- `status`：動いているもの・止まっているもの・固定費のもとを表示する。
- Cloud Run は、どちらのときも「最小 0 台・リクエスト課金」に そろえます（ちがっていたときだけ直す）。
- **何も消しません。** 使うのは Cloud SQL の起動／停止、Cloud Scheduler の一時停止／再開、Cloud Run の設定の変更だけです。データベースの中身・バックアップ・設定・鍵（Secret Manager）・イメージは そのまま残ります。
- Terraform を使っていても、`terraform apply` が止めた Cloud SQL を勝手に起こさないようにしてあります（`activation_policy` の差を無視）。

**止めている間も かかるもの（固定費）**

| もの | 止めている間 | めやす（**料金表で東京の数字は未確認**） |
|---|---|---|
| Cloud SQL の CPU・メモリ | かからない | 動かしている間だけ。既定の大きさで 1 時間 0.07〜0.09 ドルほど |
| Cloud SQL のディスク（SSD 10 GB〜） | **かかる** | 月 2〜3 ドル（1 GB 月 約 0.17〜0.22 ドル） |
| Cloud SQL のバックアップ・時点復元のログ | **かかる** | 月 1 ドル前後（たまった GB ぶん。止めている間は新しく増えない） |
| Cloud SQL の公開 IP アドレス | かかることがある | 止めている間は「使っていない IP」あつかいで 月 数ドルの場合あり |
| Cloud Run | かからない | リクエストがなければ 0（開けば その時間だけ） |
| ロードバランサ（独自ドメインで付けたとき） | **かかる** | 月 18 ドル〜。固定費で いちばん大きい。開発中は付けず、`run.app` の URL を使う |
| Artifact Registry（イメージ） | かかる | 月 0〜1 ドル（0.5 GB まで無料。古いイメージがたまると増える） |
| Secret Manager | かかる | 月 0〜1 ドル（有効な版 6 つまで無料） |
| Cloud Scheduler | かかる | 0（ジョブ 3 つまで無料。一時停止でも数える） |
| Cloud Build のソース置き場・ログ | かかる | ほぼ 0（無料の枠の中） |

ロードバランサを付けていなければ、止めている間は **月 3〜8 ドルほど**の見こみです。実際の額は、コンソールの「お支払い → レポート」で確かめてください。使い忘れに備えて、「お支払い → 予算とアラート」で月の予算を決めておくと安心です。

## 10. 仕組みのメモ

- `server/`：API（Hono）。法人の分離はすべての問い合わせで `org_id` を条件にする。見えないものは「ない」と同じ返事（404）。書き込みは `x-hoiku: 1` のヘッダーが要る。
- `web/`：画面（ビルドなし の素の JavaScript）。入口は `web/js/core.js` の `addEntry` で足す。テーマは `web/css/themes/`。
- 機能ごとの権限は `server/features.ts`（画面だけでなくサーバーでも確かめる）。保存先は `server/storage.ts`（`storeFor`）。AI の利用の記録は `server/usage.ts`（`meteredAi`。本文は記録しない）。
- Google Cloud 向けの部分：`server/gcp.ts`（メタデータサーバー・Vertex AI。Google の SDK は使わない）、`server/tasks.ts`（定期の仕事の入口）、`server/db.ts`（Cloud SQL へのつなぎ方）。くわしくは `docs/gcp-runtime.md`。
- 書式：元のファイルの決めた欄だけを書き換える。数式・罫線・ほかのシートはそのまま。
- AI の下書きは、入力したメモにあることだけ。メモにない数字・「」の発言・名前には印が付く。
- 個人情報：名前だけでは止めない。名前と、持病・アレルギー・住所などが組み合わさったら警告を出す（**送信は止めない**）。言葉の組み合わせで見つけるだけなので、見のがしがある。
- はじめの設定：`server/setup.ts`・`web/js/v_setup.js`。覚え書きは `orgs.settings.setup`（済み／あとで／まだ と、動作確認の成否だけ）。
- あそびば：遊びは `web/js/play/` に 1 つ 1 ファイル。足すときは `web/js/play/index.js` に 1 行足す。
- 配置：`Dockerfile`（Node 22 slim・root でない利用者・`node` を直接起動するので SIGTERM がアプリに届く）、`cloudbuild.yaml`、`infra/deploy.sh`、`infra/terraform/`。設計の説明は `docs/spec/50-infra-ops.md`。

### ログインの試行制限と、運営者のパスワード出し直し（運用の決まり）

- ログインは、まちがいを 15 分の窓で数えて止めます：同じ接続元から同じ ID を 5 回／同じ接続元から ID を変えながら 30 回／どこからでも同じ ID を 20 回。接続元は、Google の入口が `X-Forwarded-For` の後ろに足すアドレスで見分けます（Cloud Run に直接＝いちばん後ろ、ロードバランサだけを入口にしたとき＝後ろから 2 番目。8.6 の `LB_ONLY`）。ID での入り方とメールでの入り方は、別々に数えます。大量のアクセスそのものは、ロードバランサの Cloud Armor で止めてください（MVP の定義には入っていません）。
- 運営者画面の「代表管理者のパスワード出し直し」は、新しい初期パスワードが運営者の画面に出ます。**運営者は、そのパスワードで法人に入ってはいけません**（入れば、書類や資料が見えます）。出し直すと、法人の記録に残り、「相談履歴を読める権限」は全員から外れ、本部の人のホームに知らせが出ます。技術的に閉じる方法（メール宛の一度きりの手順など）は、`docs/spec/70-integrated.md` の 6 章 7 でオーナーの判断待ちです。

## 11. AWS 版について

- それまでの AWS 前提の版（ALB → ECS Fargate → RDS、AWS CDK）は、となりの **`hoiku-aws/` に、1 文字も変えずにバックアップとして残しています**。AWS に置きたくなったら、そちらの README の手順が そのまま使えます。
- この `hoiku-gcp/` は、その写しを Google Cloud 前提に書きかえたものです。AWS の定義（`infra/bin/app.ts`・`cdk.json`・RDS の証明書など）は、こちらからは外しました。
- アプリの機能・画面・データベースの表は同じです（PostgreSQL のまま。Firebase や Firestore へは乗りかえていません。法人の分離と、これまでのテストを保つためです）。AWS 版のデータベースの中身を持ってくるときは、`pg_dump` ／ `pg_restore` で移せます（**まだ ためしていません**）。

## 12. MVP に入れていないもの・まだ確かめていないもの

**入れていないもの**（統合仕様 1 章）

- Box、行政メール、監査・契約・処遇改善の専用管理（書類機能で代用）
- Google カレンダー連携、顧客によるデザインの生成
- Google 形式（ドキュメント・スプレッドシート）への直接の書き戻し（保存先には Word／Excel のファイルとして置く）
- 招待メール、パスワードを忘れたときの自動手続き（本部・園長が出し直す）
- 給与の計算そのもの（シフトの時刻から出す「目安」まで）、PDF での出力、紙の書式（スキャン）
- データベース側での行単位の保護（RLS）、複数台での負荷の確認（Cloud Run の最大台数は 1 が既定）
- Google Cloud まわり：Cloud Armor（大量アクセスの制限）、監視のアラート、Cloud SQL のプライベート IP 構成、CMEK（自分で管理する暗号鍵）、ステージング環境

**本物のアカウント・実機で、まだ確かめていないもの**

- **Google Cloud への配置**：定義だけです。`terraform validate`・`bash -n`・shellcheck・手元の Docker（PostgreSQL 16 に unix ソケットでつないで起動、`/healthz`、SIGTERM での終了）までは確かめました。そのあとの修正（`/health`、ソースの置き場のバケット、`hoiku-build` の権限、`TASKS_AUTH=secret`）は、`terraform validate`・`bash -n`・自動テストと、手元の PostgreSQL 16 に 2 台でつないだ確かめまでです。最後の通し確認（2026-12-06）では、`Dockerfile` から作ったイメージを 2 台、空の PostgreSQL 16 に unix ソケットで同時に起動し（見本の法人は 1 つだけ入る）、2 台へ同時に送った相談の発言が落ちないこと、`/tasks` の守り、SIGTERM での終了、各役割の画面（390×844／1280×800、174 画面）にエラーがないことを見ました。**本物のプロジェクトでの `infra/deploy.sh`・`terraform apply`・Cloud Build・Cloud Scheduler・独自ドメイン・Vertex AI は、一度も動かしていません。** はじめて動かすときは、エラーが出る前提で、1 段ずつ進めてください
- Google Cloud の公式の説明のうち、説明書のサイト（docs.cloud.google.com）は この開発環境から開けませんでした。料金表と gcloud の手元のヘルプ、検索の要約で確かめた範囲で書いています（くわしくは `docs/spec/50-infra-ops.md` の 9 章）
- **Google ドライブ／OneDrive の保存先と取り込み**：にせのサーバーを相手にした自動テストと画面の確認まで。本物のアカウントでは一度も動かしていません（`docs/connect.md` の 12 章・13.4）
- **Google／Microsoft でログイン、運営者画面の Google ログイン**：同じく、にせのサーバーまで
- **本物の AI（GPT・Gemini・Vertex AI）**：鍵を入れての答えの品質・速さ・画像づくり・原価の突き合わせ
- 保存先の検索だけで、資料さがしが足りる速さ・当たりの良さか
- Cloud Run が止まっている状態からの最初の 1 回の待ち時間（`MIN_INSTANCES=0` のとき）
- 実機（iPad の Safari、園の Excel・Word）での見え方、あそびばの音と動き

**オーナーの確認待ち**（統合仕様 6 章）：試用モードの例外、園児・保護者の個人情報の扱い（止めずに警告）、「不採用」に補足がある 3 項目の作り方、共有アカウントでは相談履歴も共有になること、メモリ上の一時キャッシュ、既存データの移し方。免責の文は、法務の確認が まだです。
