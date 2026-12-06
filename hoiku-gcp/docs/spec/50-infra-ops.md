# 50 インフラ・運用（ほいくAI Google Cloud 版）

> **2026-12-06 オーナー指示で、Google Cloud 前提に書き直しました。** AWS 前提だった前の版（ALB → ECS Fargate → RDS、AWS CDK。約 2,500 行）は、`hoiku-aws/docs/spec/50-infra-ops.md` に そのまま残っています。
> 前の版のうち、置き場所に関係しない章（7 章 セキュリティ、8 章 AI の費用、10 章 テストの進め方）は、いまも考え方の もとです。ほかの文書が「50 の 7.8」のように指しているときは、`hoiku-aws/` の前の版を開き、下の「読みかえ表」で言葉を読みかえてください。
> この文書と 70 統合仕様が食いちがうときは、70 が勝ちます。

- この文書が決めること：Google Cloud（東京）の構成、コンテナ、鍵、定期の仕事、独自ドメイン、提供元の運用の手順、費用のめやす、確かめたこと・確かめていないこと。
- 読む人：提供元の技術者・運用の担当。
- 配置の定義：`infra/terraform/`（Terraform）、`infra/deploy.sh`（gcloud だけ）、`cloudbuild.yaml`、`Dockerfile`。手順は `README.md` の 8 章。アプリ側の決まりは `docs/gcp-runtime.md`。
- 例の名前は架空：法人「みほん福祉会（デモ）」（コード `mihon`）、ドメインは `example.jp`。AI のモデル名は、この文書にも配置の定義にも書かない。

## 読みかえ表（AWS 版 → Google Cloud 版）

| AWS 版 | Google Cloud 版 | メモ |
|---|---|---|
| ALB（HTTPS）＋ ACM の証明書 | Cloud Run の既定の URL（はじめから HTTPS）／外部アプリケーション ロードバランサ＋Google 管理の証明書／Cloud Run のドメイン マッピング | 5 章 |
| ECS Fargate（タスク 1 つ） | Cloud Run（サービス 1 つ。0〜1 台） | 2 章 |
| RDS for PostgreSQL 16 | Cloud SQL for PostgreSQL 16 | 3 章。SQL・表は同じ |
| VPC・サブネット・セキュリティグループ | 使わない（Cloud Run の Cloud SQL 接続＝unix ソケット） | 3.3 |
| Secrets Manager（JSON にまとめた鍵） | Secret Manager（鍵 1 つにシークレット 1 つ） | 4 章 |
| ECR ＋ CDK の資産 | Artifact Registry ＋ Cloud Build | 2.4 |
| アプリの中のタイマー（1 時間ごとの見回り） | Cloud Scheduler → `POST /tasks/…`（OIDC） | 6 章 |
| CloudWatch Logs | Cloud Logging（1 行の JSON） | 7.4 |
| ECS のタスクの中で CLI | Cloud Run ジョブ／手元から Cloud SQL Auth Proxy | 7.3 |
| AWS WAF | Cloud Armor（ロードバランサに付ける。MVP の定義には入れていない） | 5.3 |
| AWS CDK（TypeScript） | Terraform／gcloud のスクリプト | 1 章 |
| `-c certArn=…` などの CDK の引数 | `terraform.tfvars`／`infra/deploy.sh` の環境変数 | README 8 章 |

## 0. 先に結論

1. **構成**：東京（`asia-northeast1`）。Cloud Run（アプリ 1 種類。API・画面・定期の仕事の入口を同じコンテナで）→ Cloud SQL for PostgreSQL 16。鍵は Secret Manager、イメージは Artifact Registry（Cloud Build で作る）、定期の仕事は Cloud Scheduler。Firebase・Firestore・Cloud Storage は使わない（本文は法人のドライブ、参照情報は PostgreSQL。法人の分離と、これまでのテストを保つため）。
2. **台数は 0〜1 台が既定**。使われていない間は止まり、開くと数秒で起きる。2 台以上は、MVP では まだ確かめていない（2.3）。
3. **データベースへは、Cloud Run の「Cloud SQL 接続」（unix ソケット `/cloudsql/…`）でつなぐ。** VPC は作らない。Cloud SQL は公開 IP を持つが、承認済みネットワークは空で、コネクタと IAM を通る接続だけを受ける（3.3）。
4. **鍵は 1 つずつ Secret Manager に**。値のあるものだけを Cloud Run に差し込む。アプリのサービスアカウントが読めるのも、それだけ。
5. **定期の仕事は Cloud Scheduler が OIDC トークン付きで呼ぶ。** アプリが、Google の署名・あて先・サービスアカウントのメールを確かめる（Cloud Run 自体は、アプリがログインを持つので だれでも開ける設定）。
6. **独自ドメインは、本番はロードバランサ、試用はドメイン マッピング（プレビュー）**。どちらも東京で使える。使わなければ `run.app` の URL のまま。
7. **本物のプロジェクトには、まだ一度も配置していない**（認証情報がないため）。確かめた範囲は 9 章。

## 1. ファイル

| ファイル | 中身 |
|---|---|
| `Dockerfile`・`.dockerignore`・`.gcloudignore` | イメージ（Node 22 slim、root でない利用者、`node server/main.ts` を直接起動） |
| `cloudbuild.yaml` | イメージを作る → Artifact Registry に置く → （サービスが あれば）Cloud Run のイメージを入れかえる |
| `infra/deploy.sh` | gcloud だけで全部を作る（`setup`／`secrets`／`build`／`deploy`／`scheduler`／`job`／`lb`／`mapping`／`status`）。何回 動かしてもよい |
| `infra/terraform/` | 同じものを Terraform で（`main.tf`・`variables.tf`・`outputs.tf`・`README.md`・`terraform.tfvars.example`） |

`infra/deploy.sh` と `infra/terraform` は、**同じ名前のものを作ります**（片方で作ったものを、もう片方で作り直そうとすると「もう ある」で止まります。どちらか 1 つに決めてください。Terraform に取り込むなら `terraform import`）。

## 2. Cloud Run

### 2.1 サービスの設定

| 項目 | 値 | 理由 |
|---|---|---|
| 場所 | `asia-northeast1`（東京） | 利用者と DB の近く |
| 実行環境 | 第 2 世代（gen2） | ふつうの Linux と同じ動き |
| CPU・メモリ | 1 vCPU・1 GiB | AWS 版（0.5 vCPU・1 GB）より少し多め。Excel・Word・PDF の読み書きがある |
| CPU の割り当て | リクエストを受けている間だけ（リクエスト課金） | 定期の仕事は Cloud Scheduler が呼ぶので、合間の CPU は要らない |
| 起動時 CPU ブースト | 入 | 起動を速く |
| 台数 | 最小 0（`MIN_INSTANCES=1` で いつも 1 台）、最大 1 | 2.3 |
| 同時実行数 | 80（Cloud Run の既定） | 相談の答えを流している間も 1 つと数える |
| リクエストの長さの上限 | 900 秒 | 相談の答えを少しずつ流す（SSE。15 秒ごとに合図）。Cloud Run の上限は 3600 秒 |
| 入口 | すべて（ロードバランサを使うときは「内部とロードバランサ」に切りかえ。5.2） | |
| 公開 | `allUsers` に Cloud Run 起動元（アプリ自身がログインを持つ） | `/tasks/…` はアプリが OIDC を確かめる |
| 起動の確かめ | `GET /health`、5 秒ごと、24 回まで（2 分） | `/health` は DB に 1 回 問い合わせる。Cloud Run では「z で終わる道」が使えないことがあるので、`/healthz` は見ない（手元用に残してある） |
| 生存の確かめ | `GET /health`、30 秒ごと、3 回 失敗で入れかえ | |
| サービスアカウント | `hoiku-run`（2.5） | 既定のサービスアカウントは使わない |

### 2.2 起動と終了

- `CMD ["node", "server/main.ts"]`。npm やシェルをはさまないので、Cloud Run の SIGTERM が そのままアプリに届く。アプリは受付を止め、動いているリクエストを 8 秒まで待ち、DB を閉じて終わる（Cloud Run は SIGTERM のあと 10 秒で強制的に止める）。
- `PORT` は Cloud Run が入れる（8080）。配置の定義では設定しない（設定するとエラーになる）。
- データベースの表は、起動のときにそろえる。DB に残したしるしが同じなら何もしない。ちがうときは 1 台ずつ（`docs/gcp-runtime.md` の 1 章）。
- 最小 0 台のとき、止まっている状態からの最初の 1 回は、起動の分だけ待つ（**本物の Cloud Run での秒数は未計測**。手元の Docker では、表がそろっている DB に対して数秒）。気になるなら `MIN_INSTANCES=1`。

### 2.3 台数を 1 台までにしている理由

- 同じ相談への同時の書き込みを順番に並べる仕組み（`server/consult.ts` の `withLock`）は、点検のあと、DB の札（`work_locks`）で **台をまたいで働く**ようにした（新しい版へ切りかえる間は、最大 1 台でも 古い台と新しい台が同時に受けるため。手元の PostgreSQL 16 に 2 台でつないで、発言が落ちないことを確かめた）。
- メモリの中の控え（保存先のトークン、フォルダの場所、最長 10 分の一時キャッシュ）は台ごと。動きは変わらないが、効きが悪くなる。
- 定期の仕事・スキーマの適用・ドライブ連携の見回りは、DB の札で 1 台だけが動くようになっている（2 台でも安全）。
- AWS 版も 1 台で、複数台の確かめは MVP の範囲外（70 統合仕様）。相談の書き込みの札は DB に移したが、**2 台以上での運用そのものは、まだ確かめていない**（保存先のフォルダづくりの二重など。`docs/connect.md` の 12 章）。
- 1 台で足りなくなる めやす：同時に流れている相談（SSE）とリクエストの合計が 80 を超えると、Cloud Run が待たせる（長く待つと 429）。そのときは、まず `CONCURRENCY` と CPU・メモリを上げる。

### 2.4 イメージ

- もとは `node:22-bookworm-slim`（`--build-arg NODE_IMAGE=…` で差しかえ可）。2 段に分け、1 段目で `npm ci --omit=dev`、2 段目に `node_modules`・`server`・`web`・`tools` だけを写す。ビルドは ない（Node 22.18 以上が `.ts` をそのまま動かす）。
- root でない利用者（`node`、uid 1000）で動く。書きこむ所は `/tmp` だけ（Cloud Run の `/tmp` はメモリの上。本番では使わない）。
- プロキシの下で作るときのための任意の秘密マウント（`--secret id=npm_ca,src=…`）を残している。Cloud Build では要らない。
- Artifact Registry のリポジトリ `hoiku`（東京）。Terraform では、新しい 10 個を残し、30 日より古いものを消す決まりを付けている（`deploy.sh` では付けていない）。
- `cloudbuild.yaml`：`BUILD_ID` のタグと `latest` のタグを付けて置く。Cloud Run のサービスが もう あれば、イメージだけを入れかえる（環境変数・鍵・台数は そのまま）。まだ無ければ、置く所まで。

### 2.5 サービスアカウントと権限（最小）

| サービスアカウント | 使う所 | 権限 |
|---|---|---|
| `hoiku-run` | Cloud Run のサービス、CLI 用のジョブ | Cloud SQL クライアント（プロジェクト）、Secret Manager のシークレット アクセサー（**値を入れた鍵と DB のパスワードだけ**。シークレットごと）、Vertex AI ユーザー（入れたときだけ） |
| `hoiku-scheduler` | Cloud Scheduler の OIDC トークン | なし（アプリが、このメールであることを確かめるだけ） |
| `hoiku-build` | Cloud Build | Artifact Registry 書き込み（このリポジトリだけ）、ソースの置き場のバケット（`…-build-src`）の読み取り、Cloud Run デベロッパー（**`hoiku` サービスだけ**。サービスができてから付く）、ログ書き込み、`hoiku-run` を「使う」権限 |

- 鍵ファイル（JSON キー）は作らない。Cloud Run の中では、メタデータサーバーからトークンを取る（`server/gcp.ts`）。
- Cloud Storage・Firestore・Pub/Sub などの権限は付けない（使わない）。

## 3. Cloud SQL for PostgreSQL 16

### 3.1 設定

| 項目 | 値 |
|---|---|
| 版・エディション | PostgreSQL 16、Enterprise |
| 大きさ | `db-custom-1-3840`（1 vCPU・3.75 GB）が既定。試すだけなら `db-g1-small`・`db-f1-micro`（Cloud SQL の SLA の対象外） |
| ディスク | SSD 10 GB から、自動で増える（Terraform は上限 100 GB） |
| 置き方 | 1 つのゾーン（`db_ha = true` で 2 つのゾーン。料金は約 2 倍） |
| 暗号化 | 保存データは はじめから暗号化（Google が管理する鍵）。自分で管理する鍵（CMEK）は MVP では使わない |
| バックアップ | 毎日（日本時間 午前 3 時ごろ）、7 回分。時点を指定した復元（7 日分のログ） |
| 削除防止 | 入（Terraform からも、コンソール・gcloud からも消せない） |
| メンテナンス | 日本時間 月曜 午前 4 時ごろ |
| 接続 | コネクタ必須（`connector_enforcement = REQUIRED`）、暗号化のみ（`ssl_mode = ENCRYPTED_ONLY`）、承認済みネットワークは空 |
| DB・利用者 | `hoiku`／`hoiku`（パスワードは自動で作って Secret Manager に） |

- AWS 版の `pgvector` は、いまの MVP では使っていない（保存先の検索に頼る。70 統合仕様）。
- 試用モードの本文（`blobs` 表）は DB に入るので、**バックアップにも残る**。保存先へ移して DB から消しても、最長 7 日はバックアップの中にある（70 統合仕様 6 章でオーナー確認）。

### 3.2 接続数

- アプリは 1 台あたり `DB_POOL_MAX` 本まで（配置の定義は 10）。使っていない接続は 30 秒で返す。
- 「最大の台数 × `DB_POOL_MAX` ＋ CLI・ジョブの分」が Cloud SQL の `max_connections` を超えないこと。新しい版を出すときは新旧が重なるので 2 倍を見る。既定（1 台 × 10）なら、どの大きさでも足りる。
- `max_connections` の既定はメモリで決まる（めやす：0.6 GB で 25、1.7 GB で 50、3.75 GB で 100。**公式の表は未確認**）。Terraform の `db_max_connections` で変えられる。

### 3.3 公開 IP か、プライベート IP か

**選んだ形：公開 IP ＋ コネクタ必須 ＋ 承認済みネットワークなし。**

- Cloud Run の「Cloud SQL 接続」（`--add-cloudsql-instances`）は、Cloud Run の中で Cloud SQL Auth Proxy と同じ仕組みが動き、`/cloudsql/<接続名>` に unix ソケットを作る。接続は、サービスアカウントの IAM の権限（Cloud SQL クライアント）で確かめられ、Google 側で暗号化される。DB の IP アドレスに直接つなぐのでは ない。
- 承認済みネットワークが空なので、インターネットから DB のポートへ直接は つなげない。さらに「コネクタ必須」にして、コネクタを通らない接続（パスワードだけでの直接の接続）を断る。
- VPC・サーバーレス VPC アクセス コネクタ／ダイレクト VPC 下り（外向き）が要らないので、作るものが少なく、月の固定費も増えない。

**プライベート IP にしたいとき**（組織の決まりで公開 IP が禁止されている、など）：

1. VPC を作り、プライベート サービス アクセス（Google のサービスとのピアリング）を設定する。
2. Cloud SQL を「プライベート IP あり・公開 IP なし」にする。
3. Cloud Run に「ダイレクト VPC 下り（外向き）」を付け、その VPC のサブネットにつなぐ。
4. アプリは `INSTANCE_CONNECTION_NAME` の かわりに `DB_HOST`（プライベート IP）と `DB_SSL=require` で TCP でつなぐ（`docs/gcp-runtime.md` の 1 章）。

この形は **MVP の定義には入れていません**（確かめられないものを増やさないため）。公式の検索の要約では「プライベート IP のときは、ダイレクト VPC 下りか コネクタを通して TCP でつなぐ」とあります。unix ソケットの接続がプライベート IP だけの DB でも使えるかは、**確かめられていません**。

## 4. 鍵（Secret Manager）

| シークレット（`NAME=hoiku`） | 環境変数 | だれが値を入れるか |
|---|---|---|
| `hoiku-db-password` | `DB_PASSWORD` | 自動（`deploy.sh setup`／Terraform） |
| `hoiku-openai-api-key` | `OPENAI_API_KEY` | 提供元 |
| `hoiku-gemini-api-key` | `GEMINI_API_KEY` | 提供元（Vertex AI を使うなら要らない） |
| `hoiku-connect-key` | `CONNECT_KEY` | `deploy.sh secrets` が自動で作れる／`openssl rand -base64 32` |
| `hoiku-google-client-secret` | `GOOGLE_CLIENT_SECRET` | 提供元 |
| `hoiku-ms-client-secret` | `MS_CLIENT_SECRET` | 提供元 |
| `hoiku-login-google-client-secret` | `LOGIN_GOOGLE_CLIENT_SECRET` | 提供元 |
| `hoiku-login-ms-client-secret` | `LOGIN_MS_CLIENT_SECRET` | 提供元 |

- 置き場所は東京だけ（利用者が管理するレプリケーション）。
- Cloud Run には `latest` の版を環境変数として差し込む。**値は、台が起動したときに読まれる。** 入れかえたら、新しいリビジョンを出す。
- 値のないシークレットは差し込まない（差し込むと起動しない）。AWS 版のように「使わないキーも空の文字で入れておく」必要は ない。
- クライアント ID・モデルの名前・`APP_BASE_URL`・`OPERATOR_EMAILS` は秘密でないので、ふつうの環境変数。
- `CONNECT_KEY` を変えると、保存した更新用トークンが開けなくなる（法人が つなぎ直す）。**消さない・変えない。** Secret Manager の版を「無効」にしても同じことが起こる。
- Terraform の状態ファイルには DB のパスワードが入る（`infra/terraform/README.md`）。`deploy.sh` は、パスワードを手元のファイルに残さない（作った値を、そのまま Secret Manager と Cloud SQL に渡す。gcloud の引数として渡すので、その瞬間だけ手元の機械のプロセス一覧に見える）。
- `OPERATOR_DEV`・`AI_SAMPLE`・`TASKS_SECRET` は、配置の定義では入れられないようにしてある。

## 5. 入口と独自ドメイン

### 5.1 既定の URL

Cloud Run の `https://hoiku-….run.app`。はじめから HTTPS（証明書は Google が用意）。マイクと安全なクッキーが使える。独自ドメインが要らなければ、これだけでよい。

### 5.2 独自ドメイン

| | 外部アプリケーション ロードバランサ | Cloud Run のドメイン マッピング |
|---|---|---|
| 向き | 本番 | 試用・小さな運用 |
| 状態 | 一般提供 | **プレビュー**。Google は本番での利用をすすめていない |
| 東京で使えるか | 使える（サーバーレス NEG） | 使える（対象の地域：asia-east1、**asia-northeast1**、asia-southeast1、europe-north1、europe-west1、europe-west4、us-central1、us-east1、us-east4、us-west1。検索で読んだ公式の一覧） |
| 証明書 | Google 管理の証明書（DNS が向いてから発行） | 自動 |
| 料金 | 転送ルールの固定費＋通信量（月 およそ 18 ドル〜。**料金表は未確認**） | 追加なし |
| DNS | A レコード → ロードバランサの IP | 表示された CNAME／A レコード |
| 足せるもの | Cloud Armor（レート制限・国の制限）、CDN | なし |

- ロードバランサの手順：作る → DNS を向ける → 証明書ができるのを待つ → `APP_BASE_URL` を入れて出し直す → 独自ドメインで開けるのを確かめる → **`LB_ONLY=1`（Terraform は `lb_cutover = true`）**。
- `LB_ONLY`／`lb_cutover` は 2 つのことを同時にする：(a) Cloud Run の入口を「内部とロードバランサ」にして、`run.app` から直接は開けなくする (b) `CLIENT_IP_FROM_RIGHT=2`（ログインの試行制限が見る接続元を、`X-Forwarded-For` の後ろから 2 番目にする）。**片方だけにしない。** (a) なしで (b) だけだと、`run.app` から来た人が接続元を いつわれる。(b) なしで (a) だけだと、全員がロードバランサのアドレスに見えて、共有アカウントが まとめて止まりやすい。
- 「内部とロードバランサ」にしても、同じプロジェクトの Cloud Scheduler からの呼び出しは通る、という理解で定義を書いている（**本物では未確認**。通らなければ、Cloud Scheduler の呼び先を独自ドメインに変える）。
- Firebase Hosting を前に置く方法も あるが、使わない（Firebase に乗りかえない方針。SSE の時間の上限も短い）。

### 5.3 大量のアクセス

- アプリのログインの試行制限（15 分の窓。README 10 章）は、そのまま動く。
- 大量のアクセスそのものは、ロードバランサに Cloud Armor を付けて止める（MVP の定義には入れていない）。ドメイン マッピングと `run.app` には付けられない。
- Cloud Run の最大台数が 1 なので、アクセスが増えても料金が はね上がることは ない（かわりに待たされる）。

## 6. 定期の仕事（Cloud Scheduler）

| ジョブ | 入口 | 周期（日本時間） | 待ち時間 |
|---|---|---|---|
| `hoiku-sync-drive` | `POST /tasks/sync-drive` | `7 * * * *`（毎時 7 分） | 320 秒 |
| `hoiku-cleanup` | `POST /tasks/cleanup` | `20 3 * * *`（毎日 3:20） | 320 秒 |

- 入口の名前と周期は `server/tasks.ts` の `TASKS` と そろえる（`docs/gcp-runtime.md` の 2 章）。
- 守り：Cloud Scheduler が `hoiku-scheduler` の OIDC トークンを付ける。アプリは、Google の署名・発行元・期限・あて先（`TASKS_AUDIENCE`）・メール（`TASKS_INVOKER_EMAIL`）を確かめる。`TASKS_REQUIRE_OIDC=1` で、合い言葉の道は閉じる（既定）。配置のあと「今すぐ実行」で必ず確かめ、401 のときは `TASKS_AUTH=secret`（Terraform は `tasks_auth = "secret"`）で、合い言葉（`x-tasks-secret`）の道に切りかえる（README の 8.5）。
- あて先（audience）は、Cloud Run の決まった形の URL（`https://hoiku-（プロジェクト番号）.asia-northeast1.run.app`）の文字。Cloud Scheduler とアプリの両方に同じ文字を入れているので、URL の形が変わっても、確かめは通る。
- アプリの 1 回の持ち時間は 150 秒（`TASKS_BUDGET_MS`）。Cloud Scheduler の待ち時間（320 秒）と Cloud Run の上限（900 秒）より短い。終わらなかった分は、次の回に続きから。
- 失敗（500）は 1 回だけ やり直す。同じ仕事が重なっても、DB の札で 1 つだけが動く。

## 7. 運用の手順（提供元むけ）

くわしい打ち方は `README.md` の 8 章。ここは、決まりと理由だけ。

### 7.1 はじめての立ち上げ

`setup` → `secrets` → `build` → `deploy` → `scheduler` →（独自ドメイン）→ OAuth の戻り先の登録 → 運営者画面で法人を作る。途中で止まったら、同じコマンドを もう一度（もう あるものは作らない）。

### 7.2 新しい版・戻す

- 出す：`build` → `deploy`（または `gcloud builds submit` でイメージだけ）。`/health` が通ってから切りかわる。通らなければ前の版のまま。
- 戻す：`gcloud run services update-traffic hoiku --to-revisions 前の版=100`。**表の形を変えた版のあとで戻すときは、前の版がその表で動くかを先に確かめる**（新しい版が起動のときに表をそろえ直しているため）。
- Cloud Run は、切りかえのあいだ新旧の台が同時に動く。DB の接続数（3.2）と、相談の書き込みの札（2.3）に気をつける。切りかえは、利用の少ない時間に。

### 7.3 CLI（法人の追加・パスワードの出し直し・まとめて登録）

- ふだんは運営者画面。
- Cloud Run ジョブ `hoiku-cli`：`org:list` など。**初期パスワードが出る命令（`org:create`・`user:reset`）をジョブで動かすと、出力が Cloud Logging に残る。** 使ったら、代表管理者に すぐパスワードを変えてもらう。気になるなら、手元から Cloud SQL Auth Proxy 経由で動かす（出力は自分の画面だけ）。
- `import:users`・`import:classes` は手元のファイルを読み書きするので、手元から Cloud SQL Auth Proxy 経由で。

### 7.4 ログと見はり

- アプリは、Cloud Run の上では 1 行の JSON で出す（`severity`・`message`）。本文・鍵・トークン・メール・接続元のアドレスは出さない。Cloud Logging の保存期間は既定（30 日）。変えるならログ バケットの設定で。
- ロードバランサのアクセスログは取らない設定にしてある（検索の言葉が URL に入る所があるため）。Cloud Run のリクエストのログ（URL を含む）は、Cloud Run が自動で残す。**気になるときは、ログの除外フィルタで `run.googleapis.com/requests` を外す**（MVP の定義には入れていない）。
- 見はり（アラート）は MVP の定義には入っていない。入れるなら：Cloud Run の 5xx の割合、Cloud SQL の CPU・ディスク・接続数、Cloud Scheduler のジョブの失敗、稼働時間チェック（`/healthz`）。

### 7.5 バックアップから戻す

- 毎日のバックアップから：コンソールの Cloud SQL →「バックアップ」→「復元」（同じインスタンスに上書き、または別のインスタンスへ）。
- 時点を指定：`gcloud sql instances clone hoiku-pg hoiku-pg-restore --point-in-time '…Z'` で新しいインスタンスを作り、中身を確かめてから、`INSTANCE_CONNECTION_NAME` を差しかえて出し直す。
- 本文は法人のドライブに あるので、DB を戻しても本文は戻らない・消えない。参照情報（ファイル ID）と食いちがうことがある（戻した時点より あとに作った書類は、ドライブには あるが一覧に出ない）。
- **戻す手順は、本物では まだ ためしていない。**

### 7.6 やめるとき（消す）

Cloud SQL は削除防止を外してから（Terraform：`db_deletion_protection = false` で apply → destroy）。Secret Manager・Artifact Registry・Cloud Scheduler・ロードバランサも消す。法人のドライブの中身は、法人の持ち物なので さわらない。

### 7.7 うまくいかないとき

| ようす | 見る所 |
|---|---|
| `deploy` で「リビジョンの準備ができません」 | `gcloud run services logs read hoiku`。多いのは：値のないシークレットを差し込んだ、DB につながらない（Cloud SQL クライアントの権限・接続名）、`/healthz` が 2 分で通らない |
| `allUsers` を付けられない | 組織のポリシー（ドメインで制限された共有）。例外にしてもらうか、Cloud Run の「起動元の IAM の確かめをしない」設定を使う |
| Cloud SQL が作れない（公開 IP が禁止） | 組織のポリシー。3.3 のプライベート IP の形にする |
| 定期の仕事が 401 | `TASKS_INVOKER_EMAIL`・`TASKS_AUDIENCE` と、Cloud Scheduler のサービスアカウント・あて先が同じか |
| 定期の仕事が 403・404 | 入口を「内部とロードバランサ」にしたあとなら 5.2 の注意。Cloud Scheduler の呼び先の URL |
| Google／Microsoft の同意画面で `redirect_uri_mismatch` | `APP_BASE_URL` と、登録した戻り先が 1 文字もちがわないか（README 8.7） |
| 「too many connections」 | 3.2 |
| 証明書が いつまでも できない | DNS の A レコードがロードバランサの IP を向いているか。CAA レコードで Google の発行を止めていないか |

## 8. 費用のめやす

`README.md` の 9 章（確かめた日：2026-12-06）。Cloud Run は料金表で東京（Tier 1）の単価を確かめた。Cloud SQL は、料金表の東京の数字が この環境から読めず、既定の表示（アイオワ）の数字に幅を持たせている。AI の利用料は別（運営者画面の「利用量と原価」で見る）。

## 9. 確かめたこと・確かめていないこと

### 9.1 動かして確かめたこと（2026-12-06、この開発環境）

- `docker build`（プロキシの下なので `--network host --secret id=npm_ca,src=…` 付き）→ できたイメージは約 520 MB、Node 22、利用者は `node`（uid 1000）、`/app` に `node_modules`・`server`・`web`・`tools`・`package.json` だけ。
- PostgreSQL 16（コンテナ）に、**Cloud Run と同じ形の unix ソケット**（`/cloudsql/<プロジェクト:地域:インスタンス>/.s.PGSQL.5432`）でつないで起動 → `/healthz` が 200、見本の法人の入口が 200。
- `docker stop`（SIGTERM）→ 1 秒以内に、終了コード 0 で終わる。
- `terraform fmt -check`・`terraform validate`：Terraform 1.17.3、google プロバイダ 6.50.0 と 8.12.0 の両方で通る。
- `infra/deploy.sh`：`bash -n`、shellcheck 0.10.0（指摘なし）。にせの gcloud（呼ばれ方を記録するだけ）で `all` を 2 回流し、2 回目は何も作らないこと、環境変数の区切り（メールの `@`・カンマが入っても こわれない）を見た。gcloud 570.0.0 の手元のヘルプで、使っているフラグが あることを見た（`beta run domain-mappings` だけは、beta の部品が入っておらず見られなかった）。
- `cloudbuild.yaml`：YAML として読めること。

### 9.2 まだ動かしていないこと

- **本物の Google Cloud への配置の全部**（`terraform plan`／`apply`、`deploy.sh` の本物の実行、Cloud Build、Cloud Run、Cloud SQL、Secret Manager、Cloud Scheduler の OIDC、ロードバランサ、ドメイン マッピング、Vertex AI、Cloud Run ジョブ）。
- とくに、はじめて動かすときに確かめたい所：
  1. Cloud Build の docker で、`Dockerfile` の `RUN --mount=type=secret`（BuildKit）が通るか（`DOCKER_BUILDKIT=1` を入れてある）。
  2. 「コネクタ必須」「暗号化のみ」の Cloud SQL に、Cloud Run の Cloud SQL 接続で つながるか。
  3. 入口を「内部とロードバランサ」にしたあと、Cloud Scheduler が `run.app` の URL を呼べるか。
  4. ロードバランサを通したときの `X-Forwarded-For` の並び（後ろから 2 番目が接続元か）。`run.app` に直接のとき（いちばん後ろか）。
  5. 最小 0 台からの最初の 1 回の待ち時間。
  6. 組織のポリシー（`allUsers` の禁止、公開 IP の禁止）に当たらないか。

### 9.3 調べたもの

- 公式の料金表（`cloud.google.com/run/pricing`・`cloud.google.com/sql/pricing`）は、直接 開いて読んだ（Cloud SQL の東京の数字は、ページの作りのため読めなかった）。
- **公式の説明書（`docs.cloud.google.com`）は、この開発環境から開けなかった。** ドメイン マッピングの対象の地域、Cloud Run から Cloud SQL へのつなぎ方、Cloud Scheduler の OIDC は、検索の要約で読んだ範囲。そのほか（Cloud Run の 32 MB・3600 秒・SIGTERM のあと 10 秒、接続数の上限、`max_connections` の既定、入口の設定と Cloud Scheduler、ドメイン マッピングがプレビューであること、ロードバランサの料金）は、**これまでの知識で書いており、今回は公式の説明で確かめ直せていない**。配置の前に、公式の説明で確かめること。
