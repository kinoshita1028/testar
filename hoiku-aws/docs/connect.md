# Google ドライブ・OneDrive 連携の設定（提供元の技術者向け）

法人が Google ドライブ や OneDrive / SharePoint に置いているフォルダを、ほいくAI の「資料」として取り込む機能です。
この文書は、提供元（アプリを用意する側）の技術者が、連携を使えるようにするための手順です。

- 設定は **環境変数だけ** で行います。設定がないあいだ、連携の画面（資料の画面から開けます。住所は `/connect`）には「準備中」と出て、これまでどおり ZIP での取り込みを案内します。
- **Google Workspace の契約は要りません。** 個人の Google アカウント、Microsoft の個人アカウント・職場アカウントのどれでも つなげます。
- アプリは保存先を **読むだけ** です。保存先のファイルを書きかえたり消したりする権限は もらいません。

## 1. 用意するもの（環境変数）

| 名前 | 中身 | 要るとき |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud で作る OAuth クライアント | Google ドライブを使うとき |
| `MS_CLIENT_ID` / `MS_CLIENT_SECRET` | Microsoft Entra で作るアプリの登録 | OneDrive / SharePoint を使うとき |
| `APP_BASE_URL` | 利用者が開く住所（例：`https://hoiku.example.jp`）。末尾の `/` は付けない | 本番では必ず |
| `CONNECT_KEY` | 更新用トークンを暗号化する鍵（32 バイトを base64 にしたもの） | 本番（PostgreSQL につなぐとき）では必ず |

- 片方の保存先だけを設定しても動きます（設定した保存先だけ「つなぐ」ボタンが出ます）。
- `APP_BASE_URL` がないときは、届いたリクエストの住所（`X-Forwarded-Proto` と `Host`）から戻り先を作ります。ロードバランサーの名前と独自ドメインが食いちがうと、保存先に登録した戻り先と合わずに失敗するので、本番では必ず入れてください。
- 手元・お試し（`DATABASE_URL` も `DB_HOST` もない）では、`CONNECT_KEY` がなくても動きます。そのときは起動のたびに鍵を作るので、**再起動すると つなぎ直しが要ります**（画面に「もう一度つなぐ」と出ます）。
- 本番で `CONNECT_KEY` がない・長さがちがうときは、どちらの保存先も「準備中」になります。

### CONNECT_KEY の作り方

```sh
openssl rand -base64 32
# または
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

この鍵を変えると、それまでに保存した更新用トークンは開けなくなります（利用者の画面に「もう一度つなぐ」と出ます。取り込んだ資料は そのまま残ります）。鍵はソースコード・ログ・DB には置かず、Secrets Manager に入れてください。

## 2. Google 側の準備（Google Cloud）

1. [Google Cloud コンソール](https://console.cloud.google.com/) でプロジェクトを作る（提供元の持ち物として 1 つ）。
2. 「API とサービス」→「ライブラリ」で **Google Drive API** を有効にする。
3. 「OAuth 同意画面」（Google Auth Platform）を作る。
   - ユーザーの種類：**外部**（いろいろな法人の Google アカウントで使うため）。提供元の Workspace の中だけで試すなら「内部」でも動きます。
   - スコープに **`https://www.googleapis.com/auth/drive.readonly`** を足す。
4. 「認証情報」→「認証情報を作成」→「OAuth クライアント ID」。
   - アプリケーションの種類：**ウェブ アプリケーション**
   - 承認済みのリダイレクト URI：**`<APP_BASE_URL>/api/connect/google/callback`**
     （例：`https://hoiku.example.jp/api/connect/google/callback`。手元で試すなら `http://localhost:8080/api/connect/google/callback` も足す）
5. できた「クライアント ID」「クライアント シークレット」を `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` に入れる。

### 大事な注意：drive.readonly は「制限付きスコープ」です

- `drive.readonly` は Google が **制限付き（restricted）** としているスコープです。だれでも使える形（公開ステータス「本番環境」）で出すには、Google による **アプリの確認（OAuth 検証）と、年 1 回のセキュリティ評価（CASA）** が要ります。期間と費用がかかるので、早めに計画してください。
- 試験導入（パイロット）のあいだは、次のどちらかで始められます。
  - 公開ステータスを **「テスト」** のままにして、つなぐ人の Google アカウントを **テストユーザー**（100 人まで）に登録する。この形では、**更新用トークンが 7 日で切れます**（画面に「もう一度つなぐ」と出るので、押せば直ります）。
  - 法人が Google Workspace を使っているなら、その法人の管理者に、管理コンソールの「API の制御」でこのアプリ（クライアント ID）を **信頼できるアプリ** にしてもらう。
- 確認が済むまでは、同意画面に「このアプリは Google で確認されていません」と出ます。つなぐ人には、あらかじめ伝えておいてください。
- アプリが求めるのは、このスコープ 1 つだけです（`access_type=offline`、`prompt=consent`、PKCE 付きの認可コードフロー）。メールアドレスなどのプロフィールは求めません。

## 3. Microsoft 側の準備（Microsoft Entra）

1. [Microsoft Entra 管理センター](https://entra.microsoft.com/) →「アプリの登録」→「新規登録」。
   - サポートされているアカウントの種類：**任意の組織ディレクトリ内のアカウントと、個人用 Microsoft アカウント**（アプリは `common` の入口を使います）
   - リダイレクト URI：種類は **Web**、値は **`<APP_BASE_URL>/api/connect/microsoft/callback`**
     （例：`https://hoiku.example.jp/api/connect/microsoft/callback`。手元で試すなら `http://localhost:8080/api/connect/microsoft/callback` も足す）
2. 「API のアクセス許可」→「Microsoft Graph」→ **委任されたアクセス許可** で **`Files.Read.All`** と **`offline_access`** を足す。
   （どちらも利用者本人が同意できる許可です。法人の設定で利用者の同意が止められているときは、その法人の管理者に同意してもらいます。）
3. 「証明書とシークレット」→「新しいクライアント シークレット」。**値**（シークレット ID ではなく）を `MS_CLIENT_SECRET` に、概要にある「アプリケーション（クライアント）ID」を `MS_CLIENT_ID` に入れる。
   - シークレットには期限があります（最長 24 か月）。切れる前に作り直して入れかえてください。切れると、取り込みが「保存先から返事がありませんでした」で止まります。
4. SharePoint のフォルダを取り込みたい法人には、SharePoint（または Teams）のそのフォルダで **「OneDrive へのショートカットを追加」** をしてもらいます。すると、つないだ人の OneDrive の中にそのフォルダが見え、えらべるようになります（追加の許可は要りません）。

## 4. AWS への入れ方（CDK）

Secrets Manager に、次の 5 つのキーを持つ JSON のシークレットを 1 つ作ります。**使わない保存先のキーも、空の文字（`""`）で入れておいてください**（キーがないと、タスクが起動しません）。

```json
{ "GOOGLE_CLIENT_ID": "…", "GOOGLE_CLIENT_SECRET": "…", "MS_CLIENT_ID": "…", "MS_CLIENT_SECRET": "…", "CONNECT_KEY": "…" }
```

デプロイのときに、そのシークレットの ARN と、利用者が開く住所を渡します。

```sh
cd infra
npx cdk deploy -c certArn=… -c connectSecretArn=arn:aws:secretsmanager:ap-northeast-1:…:secret:hoiku/connect-XXXXXX -c baseUrl=https://hoiku.example.jp
```

- `connectSecretArn`：5 つのキーが、コンテナのシークレットとして入ります（値はテンプレートにもログにも出ません）。
- `baseUrl`：`APP_BASE_URL` として入ります。
- どちらも指定しなければ、これまでどおり（連携は「準備中」）です。
- アプリのタスクは、Google と Microsoft のサーバーへ https で出ていきます（いまの構成は公開サブネットなので、追加の設定は要りません）。
- シークレットの中身を変えたときは、サービスを入れかえ（新しいデプロイ）てください。

## 5. だれが・何を できるか

| 役割 | できること |
|---|---|
| 本部 | 保存先をつなぐ。取り込んだ資料を「法人全体」か、どれかの園の資料にする。見せる範囲（みんな／園長・主任まで／本部だけ）を決める。園がつないだ連携も見られる。 |
| 園長・主任 | 自分の園の連携をつなぐ。取り込んだ資料は **自分の園の資料** になる（見せる範囲は みんな／園長・主任まで）。 |
| 保育士 | 使えません（画面も API も）。 |

- **フォルダをたどれる・えらび直せるのは、つないだ本人だけ** です（ほかの人に、つないだ人のドライブの中身が見えないようにするため）。同じ範囲のほかの人は、取り込み・決まりの変更・連携をやめる、ができます。
- ほかの法人・ほかの園の連携は、「ない」のと同じ答え（404）になります。
- つなぐ・つなぎ直す・フォルダを変える・取り込む・やめる、は操作の記録（`audit_log`）に残ります（`connect_create` / `connect_reconnect` / `connect_folder` / `connect_update` / `connect_sync` / `connect_keep` / `connect_delete`、資料の入れかえは `material_replace`）。

## 6. 取り込みの決まり

- えらんだフォルダと、その下 **3 段** までを見ます。1 回に **300 件**、1 ファイル **20MB**、合計 **200MB** まで。こえた分は、理由を付けて「とばしました」と出します。
- 読める種類：Excel（.xlsx）・Word（.docx）・PDF・テキスト（.txt / .md / .csv）。Google ドキュメントは Word に、Google スプレッドシートは Excel に書き出して読みます。ほか（画像・スライドなど）は とばします。
- **新しいファイル** → 資料として足します。
- **変わったファイル**（保存先の版の印がちがう）→ 同じ資料の中身を入れかえます。**資料の id は変わらない** ので、前の相談の出典は同じ資料を指し続けます。新しい中身が読めなかったときは、前の中身を残して知らせます。
- **変わっていないファイル** → 何もしません（ダウンロードもしません）。
- **保存先から なくなったファイル** → 資料は消さずに「保存先から なくなりました」の印を付け、画面で知らせます。消すか、このまま残すかは人が決めます（自動では消しません）。
- 画面の「いま取り込む」は、長くなると約 1 分で いったん止まります。もう一度押すと、続きから取り込みます。
- **自動の見回り**：サーバーが 1 時間ごとに、24 時間 取り込んでいない連携を取り込みます。同じ連携を 2 つのタスクが同時に取り込まないよう、DB に印（`connections.sync_started_at`）を付けています。

## 7. 保存するもの・しないもの

| 置き場所 | 中身 |
|---|---|
| `connections` | 法人・保存先の種類・つないだ人・どの園の連携か・表示名（例：「〇〇 さんの Google ドライブ」）・**暗号化した更新用トークン**・えらんだフォルダの id と名前・取り込むときの決まり・さいごの取り込みの時刻と結果 |
| `connect_states` | つなぐ手続きの途中だけ使う合言葉（state のハッシュ、暗号化した PKCE の検証用の値）。10 分で無効、使ったら消します |
| `materials` の追加の列 | どの連携の・どのファイルから来たか（`connection_id` / `remote_id` / `remote_rev`）と、「保存先から なくなった」印（`source_missing`） |

- 更新用トークンは **AES-256-GCM** で暗号化します（どの法人・どの連携の行のものかを一緒に固めるので、ほかの行へ写しても開けません）。平文では、DB にもログにも画面への答えにも出しません。
- アクセストークンは、サーバーのメモリの中にだけ短い時間 置きます。
- **つないだアカウントのメールアドレスは、取得も保存もしません。** 表示名は、保存先が返す「持ち主の表示名」だけです。
- 「連携をやめる」と、Google には鍵の取り消しを伝え（できなくても）、こちらの更新用トークンは必ず消します。取り込んだ資料は残ります。
  Microsoft には取り消しの窓口がないので、利用者が自分で外すときは「マイ アプリ」や `https://account.live.com/consent/Manage` から行います。

## 8. 外へ出る通信

アプリが自分から出ていく先は、次の決まった所だけです（利用者が入れた URL には行きません）。

- Google：`accounts.google.com`（同意画面。ブラウザが開く）、`oauth2.googleapis.com`（トークン・取り消し）、`www.googleapis.com`（ドライブ）
- Microsoft：`login.microsoftonline.com`（同意画面とトークン）、`graph.microsoft.com`（OneDrive）
- OneDrive のファイルの中身は、Graph が別の名前のサーバー（SharePoint など）へ転送します。転送先は Graph が返したものだけをたどり、**https であること・社内や自分の機械の住所でないこと** を確かめ、アクセストークンは付けません。
- どの通信にも、時間切れ（20〜60 秒）と大きさの上限があります。

## 9. API（画面が使っているもの）

| メソッドと道 | 用途 |
|---|---|
| `GET /api/connect` | 使える保存先と、自分に見える連携の一覧 |
| `POST /api/connect/:provider/start` | つなぎ始める。同意画面の住所 `{ url }` を返す（`{ reconnect: 連携の id }` でつなぎ直し） |
| `GET /api/connect/:provider/callback` | 同意画面からの戻り先。`/connect?ok=…` か `/connect?e=…` へ送る |
| `GET /api/connect/:id/folders?parent=…` | フォルダをたどる（つないだ本人だけ） |
| `PUT /api/connect/:id` | フォルダ（`folderId`）と、取り込むときの決まり（`kind` / `fiscalYear` / `nurseryId` / `audience`） |
| `POST /api/connect/:id/sync` | いま取り込む。ファイルごとの結果を返す |
| `POST /api/connect/:id/keep` | 保存先から なくなった資料を「このまま残す」（連携から外す） |
| `DELETE /api/connect/:id` | 連携をやめる |
| `POST /api/materials/:id/replace` | 資料のファイルを手で入れかえる（multipart、項目名 `file`）。資料の id はそのまま |

## 10. 手元で確かめる

- `node --test tests/connect.test.ts`：Google と Microsoft の役をする にせのサーバーを この機械の中に立てて、つなぐ・取り込む・入れかえる・やめる を通しで確かめます（外には出ません）。
- 確かめのためだけに、宛先の土台を環境変数で差しかえられます：`GOOGLE_OAUTH_BASE` / `GOOGLE_TOKEN_BASE` / `GOOGLE_API_BASE` / `MS_LOGIN_BASE` / `MS_GRAPH_BASE`。受け付けるのは https か、自分の機械（`127.0.0.1` / `localhost`）だけです。**本番では設定しないでください。**

## 11. うまくいかないとき

| 画面に出ること | 見る所 |
|---|---|
| 「準備中」のまま | `GOOGLE_*` / `MS_*` の 2 つがそろっているか。本番なら `CONNECT_KEY` が 32 バイト（base64）か |
| 同意画面で `redirect_uri_mismatch`（Google）／ `AADSTS50011`（Microsoft） | 保存先に登録したリダイレクト URI と、`APP_BASE_URL` + `/api/connect/<google または microsoft>/callback` が 1 文字もちがわないか |
| 「つなぐ手続きが、とちゅうで切れました」 | 10 分以上かかった、別のブラウザで戻ってきた、途中でログアウトした、など。もう一度「つなぐ」から |
| 「続けて使うための許可がもらえませんでした」 | 同意画面で、すべての項目を許可したか（Microsoft は `offline_access`） |
| 「うまく つなげませんでした」 | サーバーのログに `[connect] つなぐのに失敗` が出ます（トークンは出しません）。クライアント シークレットのまちがい・期限切れが多いです |
| 何日かすると「もう一度つなぐ」と出る | Google の公開ステータスが「テスト」だと 7 日で切れます（上の 2 を見てください） |
| 「保存先から「見てはいけない」と言われました」 | つないだ人が、そのフォルダを見られなくなっていないか。Google ドキュメントの書き出しは 10MB までです |

## 12. まだ確かめていないこと

- この機能は、にせのサーバーを相手にした自動の確かめと画面の通し確認までを行っています。**本物の Google・Microsoft のアカウントでの通し確認は、クライアント ID を用意してから行ってください**（とくに、共有ドライブ・共有アイテム・SharePoint へのショートカット・大きなフォルダ）。
