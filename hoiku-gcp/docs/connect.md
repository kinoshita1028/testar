# Google ドライブ・OneDrive 連携の設定（提供元の技術者向け）

法人が Google ドライブ や OneDrive / SharePoint に置いているフォルダを、ほいくAI の「資料」として取り込む機能です。
この文書は、提供元（アプリを用意する側）の技術者が、連携を使えるようにするための手順です。

- 設定は **環境変数だけ** で行います。設定がないあいだ、連携の画面（資料の画面から開けます。住所は `/connect`）には「準備中」と出て、これまでどおり ZIP での取り込みを案内します。
- **Google Workspace の契約は要りません。** 個人の Google アカウント、Microsoft の個人アカウント・職場アカウントのどれでも つなげます。
- この「取り込み」の連携では、アプリは保存先を **読むだけ** です。保存先のファイルを書きかえたり消したりする権限は もらいません。
- 書類・相談履歴などの本体を置く **法人の「保存先」**（読み書き。本部だけが つなぐ）は、べつの連携です。もらう許可と決まりは **13 章**。まだ つないでいない法人は「試用モード」で動きます（README の 4 章）。

## 1. 用意するもの（環境変数）

| 名前 | 中身 | 要るとき |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google Cloud で作る OAuth クライアント | Google ドライブを使うとき |
| `MS_CLIENT_ID` / `MS_CLIENT_SECRET` | Microsoft Entra で作るアプリの登録 | OneDrive / SharePoint を使うとき |
| `APP_BASE_URL` | 利用者が開く住所（例：`https://hoiku.example.jp`）。末尾の `/` は付けない | 本番では必ず |
| `CONNECT_KEY` | 更新用トークンを暗号化する鍵（32 バイトを base64 にしたもの） | 本番（PostgreSQL につなぐとき）では必ず |

- 片方の保存先だけを設定しても動きます（設定した保存先だけ「つなぐ」ボタンが出ます）。
- `APP_BASE_URL` がないときは、届いたリクエストの住所（`X-Forwarded-Proto` と `Host`）から戻り先を作ります。Cloud Run の既定の URL（`…run.app`）と独自ドメインの両方で開けるあいだは、どちらで開いたかで戻り先が変わり、保存先に登録した戻り先と合わずに失敗するので、本番では必ず入れてください。
- 手元・お試し（`DATABASE_URL` も `INSTANCE_CONNECTION_NAME` も `DB_HOST` もない）では、`CONNECT_KEY` がなくても動きます。そのときは起動のたびに鍵を作るので、**再起動すると つなぎ直しが要ります**（画面に「もう一度つなぐ」と出ます）。
- 本番で `CONNECT_KEY` がない・長さがちがうときは、どちらの保存先も「準備中」になります。

### CONNECT_KEY の作り方

```sh
openssl rand -base64 32
# または
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

この鍵を変えると、それまでに保存した更新用トークンは開けなくなります（利用者の画面に「もう一度つなぐ」と出ます。取り込んだ資料は そのまま残ります）。鍵はソースコード・ログ・DB には置かず、Secret Manager に入れてください（4 章）。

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

## 4. Google Cloud への入れ方（Secret Manager と Cloud Run）

秘密のもの（`GOOGLE_CLIENT_SECRET`・`MS_CLIENT_SECRET`・`CONNECT_KEY`）は **Secret Manager** に 1 つずつ入れ、Cloud Run が環境変数として差し込みます。秘密でないもの（`GOOGLE_CLIENT_ID`・`MS_CLIENT_ID`・`APP_BASE_URL`）は、ふつうの環境変数です。

| 環境変数 | 置き場所 | シークレットの名前（`NAME=hoiku` のとき） |
|---|---|---|
| `GOOGLE_CLIENT_SECRET` | Secret Manager | `hoiku-google-client-secret` |
| `MS_CLIENT_SECRET` | Secret Manager | `hoiku-ms-client-secret` |
| `CONNECT_KEY` | Secret Manager | `hoiku-connect-key` |
| `GOOGLE_CLIENT_ID` `MS_CLIENT_ID` `APP_BASE_URL` | Cloud Run の環境変数 | — |

**gcloud（`infra/deploy.sh`）のとき**

```sh
# 値を たずねられる（画面には出ない）。使わない保存先は、空のまま Enter で とばす。CONNECT_KEY は空のまま Enter で自動で作る
PROJECT_ID=my-project infra/deploy.sh secrets

# 秘密でないものを渡して、Cloud Run に出す（値のあるシークレットだけが差し込まれる）
PROJECT_ID=my-project APP_BASE_URL=https://hoiku.example.jp \
  ENV_VARS='GOOGLE_CLIENT_ID=（クライアント ID）|MS_CLIENT_ID=（クライアント ID）' infra/deploy.sh deploy
```

**Terraform（`infra/terraform`）のとき**

```sh
# 値を入れる（入れ物は terraform apply で できている）
printf '%s' "（クライアント シークレット）" | gcloud secrets versions add hoiku-google-client-secret --data-file=-
openssl rand -base64 32 | tr -d '\n' | gcloud secrets versions add hoiku-connect-key --data-file=-
```

```hcl
# terraform.tfvars
app_base_url    = "https://hoiku.example.jp"
secrets_enabled = ["CONNECT_KEY", "GOOGLE_CLIENT_SECRET"]          # 値を入れ終わったものだけ
env             = { GOOGLE_CLIENT_ID = "（クライアント ID）" }
```

- 使わない保存先のシークレットは、**値を入れず、差し込みもしません**（AWS 版のように、空の文字を入れておく必要は ありません）。値のないシークレットを差し込むと、Cloud Run が起動しません。
- どれも入れなければ、これまでどおり（連携は「準備中」）です。
- Cloud Run は、Google と Microsoft のサーバーへ https で出ていけます（追加のネットワークの設定は要りません）。
- シークレットの値を入れかえたとき（新しい版を足したとき）は、Cloud Run の新しいリビジョンを出してください（`infra/deploy.sh deploy` をもう一度、など）。動いている台は、起動したときの値を持ったままです。
- **同じ Google Cloud プロジェクトを使えます。** 2 章の「OAuth 同意画面」と OAuth クライアントは、Cloud Run を置くプロジェクトに作って かまいません。同意画面はプロジェクトに 1 つなので、「Google でログイン」・運営者画面のログイン（`docs/login.md`）とも共通です。OAuth クライアントも 1 つを共用でき、そのときは「承認済みのリダイレクト URI」に、連携・ログイン・運営者の 3 つの戻り先を並べ、`GOOGLE_CLIENT_…` と `LOGIN_GOOGLE_CLIENT_…` に同じ値を入れます。ログインの同意画面にドライブのスコープは出ません（アプリが、その場で要るスコープだけを求めるため）。
- 法人が Google Workspace を契約している必要は ありません（アプリを置く Google Cloud と、法人の Google ドライブは べつのものです）。OneDrive の連携も、Google Cloud の上で そのまま使えます。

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
- **自動の見回り**：1 時間ごとに、24 時間 取り込んでいない連携を取り込みます。Google Cloud では、Cloud Scheduler が OIDC トークン付きで `POST /tasks/sync-drive` を呼びます（Cloud Run は、使われていない間は止まるので、サーバーの中のタイマーには頼りません。手元で動かすときだけタイマーが動きます）。同じ連携を 2 台が同時に取り込まないよう、DB に印（`connections.sync_started_at`）を付けています。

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

## 13. 法人の「保存先」（読み書き）— 70 統合仕様 A01・A03・A07・A08・A09

資料・ひな形・書類・下書き・相談履歴などの**本体**を、法人の Google ドライブ か OneDrive に置くための仕組みです（`server/storage_drive.ts`）。上の 1〜12 章の「取り込み」の連携とは べつの連携として つなぎます（`connections.purpose = 'storage'`）。

### 13.1 もらう許可（スコープ）と、その理由

| | 取り込みの連携（これまでどおり） | 保存先の連携（新しい） |
|---|---|---|
| Google | `drive.readonly` | `drive.file` ＋ `drive.readonly` |
| Microsoft | `Files.Read.All offline_access` | `Files.ReadWrite` ＋ `Files.Read.All` ＋ `offline_access` |

- **Google：`drive`（全部の読み書き）は使わない。** `drive.file` は「このアプリが作ったファイル・フォルダだけ」書ける許可で、利用者が前から持っているファイルを書きかえたり消したりは できません。`drive.readonly` は、利用者が保存先のフォルダへ手で入れた資料を AI が読む・検索するために要ります（これは前から使っている制限付きスコープで、審査の重さは変わりません）。
- **Microsoft：`Files.ReadWrite.All` は使わない。** `Files.ReadWrite` は「つないだ人のドライブ」への読み書きです。Graph には「アプリが作ったものだけ」という細かい許可がフォルダ自由えらびの形では ないため、アプリの側で「決めたルートのフォルダの中にしか書かない」ことを守ります。`Files.Read.All` は、共有されたフォルダを読むために残しています。
- 保存先として つなげるのは**本部だけ**。取り込みだけの連携は、これまでどおり見るだけの許可です（許可を広げていません）。
- 設定の手順：2 章・3 章の同意画面／API の許可に、上の表の「保存先の連携」のスコープを**足して**ください（Google：OAuth 同意画面のスコープに `drive.file` を追加。Microsoft：API のアクセス許可に 委任の `Files.ReadWrite` を追加）。環境変数は同じものを使います。

### 13.2 この許可の えらび方から出る決まり

- Google では、**「ほいくAI」フォルダを新しく作る**のが おすすめです（作ったフォルダは あとでドライブの中の好きな場所へ動かせます。ID は変わりません）。前からあるフォルダを えらぶと、中にフォルダを作れずに断られることがあります（画面は「新しく作る ほうを ためしてください」と出します）。
- 人が手で入れたファイルは、読めるが、書きかえ・削除は できません（`STORE_DENIED`、409）。`putSafe` を使うと「（別保存 日時）」のコピーを置きます。原本は上書きしません（A03）。
- Google 形式（ドキュメント・スプレッドシート）は、読むときに Word／Excel に書き出します。**書き戻しはしません**（A07）。同じ名前の `.docx`／`.xlsx` を となりに置きます。
- 消すときは、保存先の「ごみ箱」へ入れます（保存先の側で戻せます）。
- OneDrive で使えない字（`" * : < > ? |`、終わりの `.` と空白）は `_` に置きかえて置きます（同じ道で読めます）。

### 13.3 設定と API（本部だけ）

- 設定の置き場：`orgs.settings.storage = { kind, connectionId, folderId, folderName, aiFolders: [{ path, scope }], zipImport }`。鍵は入れません（`connectionId` で引く）。
- ルートの中に用意するフォルダ：`資料` `ひな形` `下書き` `完成書類` `相談履歴` `添付` `画像` `業務`（70 統合仕様 5 章 a の名前）。
- `GET /api/storage`（ようす）／`POST /api/storage/choose`（`{ connectionId, create: true }` か `{ connectionId, folderId }`）／`PUT /api/storage/ai-folders`／`GET /api/storage/browse?dir=`／`POST /api/storage/migrate`（試用モードの中身を保存先へ。置けたものから DB を消す。やり直せる）／`PUT /api/storage/options`（`{ zipImport }`）／`POST /api/storage/zip`（A09。「入」のときだけ。`資料/<ZIP の名前>/…` に そのまま置く。同じ名前は とばす）。
- つなぐ：`POST /api/connect/:provider/start` に `{ purpose: 'storage' }`。
- 保存先として使っている連携は「やめる」ことが できません（`STORAGE_IN_USE`）。つながりが切れたときは、試用モードには落とさず 503（`STORE_UNAVAILABLE`）を返します（本文が DB に入らないように）。
- ほかの担当が使う口：`aiFoldersFor(me)`（その人の相談・検索で AI が見てよいフォルダの道。`store.search(q, dirs)` に そのまま渡す。範囲は `org`／`leaders`／`hq`／園の ID。決めていなければ `資料` を法人全体に）、`putSafe(store, path, bytes, baseUpdatedAt, mime?)`（A08。戻りの `conflict` が true なら別名で置いた。`path` が じっさいの場所）。
- 検索：Google は `files.list` の `fullText contains`（指定のフォルダと その下 3 段・80 フォルダまでを親に指定。全部の言葉で 0 件なら「どれか 1 つ」で もう一度）。OneDrive は Graph の `search(q='…')` をフォルダごとに。20 件まで。

### 13.4 まだ確かめていないこと（にせのサーバーでしか動かしていません）

本物の Google／Microsoft のアカウントでは **一度も動かしていません**。`tests/helpers/drive_mock.ts` の にせサーバーは、こちらの理解で作ったものです。本番の前に、かならず実機で確かめてください。

1. `drive.file` ＋ `drive.readonly` の組み合わせで、(a) いちばん上にフォルダを作れるか、(b) 利用者が前から持っているフォルダの中に作れるか（にせサーバーは「できない」としている）、(c) 人が入れたファイルを `fullText` 検索・読み取りできるか。
2. Google の resumable アップロード（送り先の URL の形、0 バイトのファイル、20MB 超）。Google 形式の書き出しは 10MB まで。
3. OneDrive：道での指定（`items/{id}:/名前:/content`）、`search(q=…)` の当たり方（日本語・複数の言葉）、検索結果の `parentReference.id` の有無、250MB までの単純アップロード、共有フォルダ／SharePoint をルートにしたときの書き込み（`Files.ReadWrite` では書けないはず）。
4. 置いたファイルが検索に出るまでの遅れ（Drive・Graph とも、すぐには出ないことがある）。API の回数制限（1 回の保存で 2〜4 回、検索で 数回〜十数回 呼びます）。
5. 同じ名前のフォルダ・ファイル：Google は同じ名前を 2 つ持てます。1 つのサーバーの中では二重に作りませんが、**サーバーが 2 台以上のとき、同時の保存でフォルダが二重に できることがあります**。`putSafe` の「確かめる → 置く」も 1 回の操作ではありません（わずかな すきまで、あとの人が上書きすることがある）。
6. 保存先を べつのフォルダ・べつの連携に変えたとき、前の保存先の中身は**自動では移りません**（画面で知らせるだけ）。
7. 「保存先へ移す」が移すのは 試用モードの `blobs` 表だけです。古い表（`materials.bytes` など）の移行は、それぞれの担当の仕事です。
8. 共有ドライブ（Google）をルートにしたときの動き。つないだ人が退職してアカウントが消えたときの引き継ぎ。
