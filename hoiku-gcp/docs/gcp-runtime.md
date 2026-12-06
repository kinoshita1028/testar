# Google Cloud で動かすときの、アプリ側の決まり（Cloud Run ＋ Cloud SQL）

配置（Terraform・Dockerfile・手順）は別の文書です。ここは「アプリが何を読み、どう動くか」だけを書きます。
コードは `server/db.ts`・`server/gcp.ts`・`server/tasks.ts`・`server/log.ts`・`server/shutdown.ts`、確かめは `tests/gcp.test.ts` です。

## 1. データベース（Cloud SQL for PostgreSQL 16）

つなぎ先は、上から順に、最初に当てはまるものを使います。

| 順 | 環境変数 | つなぎ方 |
|---|---|---|
| 1 | `DATABASE_URL` | 接続文字列（手元の PostgreSQL、Cloud SQL Auth Proxy など） |
| 2 | `INSTANCE_CONNECTION_NAME`（例 `プロジェクト:asia-northeast1:インスタンス`） | Cloud Run の「Cloud SQL 接続」。unix ソケット `/cloudsql/<名前>` へ。TLS なし |
| 3 | `DB_HOST` | TCP（プライベート IP、Cloud SQL Auth Proxy、手元） |
| 4 | どれもない | 手元用の DB（PGlite、`./data/pg`）。Cloud Run の上では、起動のときにエラーの記録を出します |

- 2・3 のときは `DB_USER`・`DB_PASSWORD`・`DB_NAME`（既定 `hoiku`）・`DB_PORT`（既定 5432）を読みます。
- プールの上限は `DB_POOL_MAX`（既定 5）。**Cloud Run の台数の上限 × `DB_POOL_MAX` が、Cloud SQL の `max_connections` より小さく**なるように決めてください（例：台数 4 × 5 ＝ 20）。
- TCP で暗号化したいときは `DB_SSL=require`。相手の証明書も確かめるときは `DB_SSL_CA` に Cloud SQL の「サーバー CA」の PEM ファイルの場所を入れます。
- スキーマは起動のときに当てます。DB に残したしるし（`schema_meta`）が同じなら何もしません（問い合わせ 1 回）。ちがうときは advisory lock で 1 台ずつ当てるので、何台もが同時に起動しても壊れません。`DB_MIGRATE=0` で、起動のときには当てないようにもできます。
- unix ソケットの道（`/cloudsql/<接続名>/.s.PGSQL.5432`）は、OS の決まりで **107 バイトまで**です。超えるときは、起動のときに「DB の unix ソケットの道が長すぎます」と出して止まります（そのままつなぐと「見つかりません（ENOENT）」になって分かりにくいため）。ふつうの長さのプロジェクト ID・インスタンスの名前なら当たりません。
- AWS 版にあった RDS の証明書（`infra/certs`）の読み込みは外しました。

## 2. 定期の仕事（Cloud Scheduler → `POST /tasks/<名前>`）

Cloud Run は台数が 0 になったり、リクエストのない間は CPU が止まったりするので、メモリ上のタイマーには頼りません（タイマーは手元で動かすときだけ）。

| 入口 | すること | おすすめの間隔（日本時間） |
|---|---|---|
| `POST /tasks/sync-drive` | ドライブ連携の見回り（24 時間 取り込んでいない連携を、1 回に 3 つまで。途中で止めた連携は 次の回に続き） | 1 時間ごと（`7 * * * *`） |
| `POST /tasks/cleanup` | 古くなった行の掃除（1 日より古いログインの試行、切れたセッション、ログインの途中の合い札）。本文は さわりません | 1 日 1 回（`20 3 * * *`） |

- 守り方：Cloud Scheduler の **OIDC トークン**（`Authorization: Bearer …`）。アプリが、Google の署名・発行元・期限・`aud`・`email`（＝`TASKS_INVOKER_EMAIL`）を確かめます。
  - `aud` として受け付けるのは、`TASKS_AUDIENCE`（カンマ区切り）。なければ `APP_BASE_URL` と `APP_BASE_URL＋/tasks/<名前>`（Cloud Scheduler は、あて先を決めないと「呼ぶ URL 全体」を入れます）。リクエストの Host は信用しません。
- 合い言葉の道：`x-tasks-secret` ヘッダーが `TASKS_SECRET`（16 文字以上）と同じなら通します。`TASKS_REQUIRE_OIDC=1` にすると、この道は閉じます。手元用ですが、Cloud Run で OIDC が通らないとき（下の 7 章の 1）の代わりの道にもなります。配置の定義では、`TASKS_AUTH=secret`（deploy.sh）／`tasks_auth = "secret"`（Terraform）で、合い言葉のシークレット・Cloud Scheduler のヘッダー・`TASKS_REQUIRE_OIDC=0` に まとめて切りかわります。
- どちらの設定もなければ、入口は いつも 401 です。
- 排他：`task_runs` の行を札にします。ほかの台が実行中なら、何もしないで 200（`skipped: true`）。15 分たっても終わっていない札は、止まった台のものとして引きつぎます。
- 1 回に使う時間は `TASKS_BUDGET_MS`（既定 150 秒）。Cloud Scheduler の待ち時間（既定 3 分）と Cloud Run のリクエストの制限時間より短くしてください。
- 失敗したときは 500（Cloud Scheduler が やり直します）。返事と記録は数だけです。

## 3. Cloud Run の性質に合わせたところ

- **止まるとき**：SIGTERM で受付を止め、動いているリクエストを 8 秒まで待ち（`SHUTDOWN_GRACE_MS`）、DB を閉じて終わります（全体で 10 秒以内）。8 秒で終わらない相談の返事は切れます（質問は、答えの前に保存先へ書いてあります）。
- **少しずつ流す相談（SSE）**：`x-accel-buffering: no`・`cache-control: no-cache, no-transform` を付け、15 秒ごとに合図（ping）を送ります。Cloud Run のリクエストの制限時間（既定 5 分）より長い返事は切れます。
- **アップロード**：1 回のリクエストは 32MB まで（HTTP/1）なので、ZIP の上限を 60MB → **30MB** に下げました（画面の文言も）。添付 10MB・資料 20MB は そのままです。
- **接続元の IP**（ログインの試行制限）：`X-Forwarded-For` を後ろから数えます。`CLIENT_IP_FROM_RIGHT`（既定 1）。
  - Cloud Run に直接つなぐ（run.app の URL・ドメインのマッピング）：1（いちばん後ろ）
  - 外部アプリケーション ロードバランサを前に置く：2（ロードバランサが「接続元, ロードバランサのアドレス」を足すため）
- **記録**：Cloud Run の上（`K_SERVICE` がある）では、1 行の JSON（`severity`・`message`、エラーのときは `httpRequest`）。`LOG_FORMAT=json／text` で決めることもできます。本文・鍵・トークン・メール・接続元のアドレスは出しません。
- 動いているかの確かめは **`/health`**（DB に 1 回 問い合わせます）。Cloud Run では「z で終わる道」が Google の入口で止められることがあるので、配置の定義（起動・生存の確かめ）は `/health` を見ます。`/healthz` も同じ答えを返します（手元と Dockerfile 用）。ポートは `PORT`。
- **同じ相談への同時の書き込み**は、DB の `work_locks` の行を札にして、台をまたいで 1 つずつに並べます（`server/consult.ts` の `withLock`）。札には 60 秒の期限があり、持っている間は 15 秒ごとに のばします。台が急に止まっても、期限が切れれば ほかの台が引きつぎます。5 分待っても取れないときは「ほかの人が送っているところです」と返します。Cloud Run は、新しい版へ切りかえる間、古い台と新しい台が同時に受けるので、最大 1 台でも これが要ります。
- メモリの中だけの控え（保存先のトークン、フォルダの場所、AI のモデル設定の読み直し）は、台ごとに持ちます。モデル設定は、どの台も 1 分以内に DB から読み直します。（同じ相談への書き込みの札は、上のとおり DB にあります）。

## 4. 鍵（Secret Manager）

アプリは環境変数を読むだけです。Secret Manager の値を、Cloud Run が 1 つずつ環境変数として渡してください（JSON にまとめた鍵は読みません）。

`DB_PASSWORD`、`OPENAI_API_KEY`、`GEMINI_API_KEY`（Vertex AI を使うなら不要）、`CONNECT_KEY`、`GOOGLE_CLIENT_ID`／`GOOGLE_CLIENT_SECRET`、`MS_CLIENT_ID`／`MS_CLIENT_SECRET`、`LOGIN_GOOGLE_CLIENT_ID`／`LOGIN_GOOGLE_CLIENT_SECRET`、`LOGIN_MS_CLIENT_ID`／`LOGIN_MS_CLIENT_SECRET`、（使うなら）`TASKS_SECRET`。

## 5. AI（既定は GPT。Gemini は 鍵か、鍵なしの Vertex AI）

- 既定は今までどおり GPT（`OPENAI_API_KEY`）。モデル名は環境変数か運営者設定で、コードには書きません。
- Gemini を鍵で使う：`GEMINI_API_KEY`（今までどおり）。
- Gemini を **Vertex AI** で使う（鍵なし）：`GEMINI_VIA=vertex`。Cloud Run のサービスアカウントのトークンをメタデータサーバーから取り、Vertex AI の `generateContent`／`streamGenerateContent` を呼びます。
  - プロジェクト：`VERTEX_PROJECT` → `GOOGLE_CLOUD_PROJECT` → メタデータサーバー。場所：`VERTEX_LOCATION`（既定 `asia-northeast1`。使いたいモデルが東京にないときは `global` など）。
  - サービスアカウントに「Vertex AI ユーザー」（`roles/aiplatform.user`）が要ります。
  - `gemini:名前` と書いた指定（環境変数・運営者設定）は、そのまま Vertex AI で動きます。利用の記録と単価表の提供元は **`vertex`** です（単価は運営者画面で `vertex` として入れてください）。
  - 既定の提供元にするなら `AI_PROVIDER=gemini`（または `vertex`）。絵をつくる（`AI_MODEL_IMAGE`）も同じ道を通ります。

## 6. 足した環境変数（一覧）

| 環境変数 | 既定 | 意味 |
|---|---|---|
| `INSTANCE_CONNECTION_NAME` | なし | Cloud SQL の接続名。あれば unix ソケットでつなぐ |
| `DB_SOCKET_DIR` | `/cloudsql` | ソケットの親フォルダ（確かめ用） |
| `DB_POOL_MAX` | 5 | 1 台あたりの接続数の上限 |
| `DB_POOL_IDLE_MS`／`DB_CONNECT_TIMEOUT_MS` | 30000／10000 | 使っていない接続を返すまで／つなぐのを待つ時間 |
| `DB_SSL`／`DB_SSL_CA` | なし | TCP のときの TLS（`require`）／サーバー CA の PEM の場所 |
| `DB_MIGRATE` | （当てる） | `0` で、起動のときにスキーマを当てない |
| `TASKS_INVOKER_EMAIL` | なし | Cloud Scheduler が使うサービスアカウントのメール |
| `TASKS_AUDIENCE` | `APP_BASE_URL` から | OIDC トークンの `aud` として受け付ける値（カンマ区切り） |
| `TASKS_SECRET` | なし | 合い言葉（16 文字以上。`x-tasks-secret` ヘッダー）。手元用と、OIDC が通らないときの代わりの道 |
| `TASKS_REQUIRE_OIDC` | なし | `1` で、合い言葉の道を閉じる（配置の既定）。`TASKS_AUTH=secret` のときは `0` |
| `TASKS_BUDGET_MS` | 150000 | 1 回の仕事に使う時間 |
| `LOCAL_TIMERS` | Cloud Run の外だけ動く | `1`／`0` で、メモリ上のタイマーを動かす／止める |
| `CLIENT_IP_FROM_RIGHT` | 1 | `X-Forwarded-For` の後ろから何番目が接続元か（ロードバランサの後ろは 2） |
| `GEMINI_VIA` | なし | `vertex` で、Gemini を Vertex AI 経由（鍵なし）にする |
| `VERTEX_PROJECT`／`GOOGLE_CLOUD_PROJECT` | メタデータサーバー | Vertex AI のプロジェクト（`GOOGLE_CLOUD_PROJECT` は記録の追いかけ番号にも使う） |
| `VERTEX_LOCATION` | `asia-northeast1` | Vertex AI の場所 |
| `LOG_FORMAT` | Cloud Run の上は json | `json`／`text` |
| `SHUTDOWN_GRACE_MS` | 8000 | 止まるとき、動いているリクエストを待つ時間（9000 まで） |
| `GCP_METADATA_BASE`／`VERTEX_BASE_URL` | Google の本物 | 確かめ（テスト）用の差しかえ。本番では入れない |

今までの環境変数（`PORT`、`APP_BASE_URL`、`COOKIE_SECURE=1`、`OPERATOR_EMAILS`、`AI_MODEL_*`、`GEMINI_MODEL_*`、`AI_PROVIDER` など）は そのままです。Cloud Run では `COOKIE_SECURE=1` と `APP_BASE_URL` を必ず入れてください。

## 7. 確かめたこと・確かめられなかったこと

- ソケットのテスト（`TEST_DB_SOCKET_DIR`）を動かすときは、**ソケットの親フォルダを短い道にしてください**（例 `/cloudsql`、`/tmp/cs`）。長い道（スクラッチのフォルダなど）だと、上の 107 バイトの決まりに当たって失敗します。
- 確かめた（手元）：本物の PostgreSQL 16 に unix ソケット（`<フォルダ>/<接続名>/.s.PGSQL.5432`）でつなぎ、4 台同時の起動・ログイン・相談（SSE）・`/tasks`・SIGTERM まで通しました。`npm test` は 185 本（うち 1 本は、ソケットの DB があるときだけ動きます：`TEST_DB_SOCKET_DIR`・`TEST_INSTANCE_CONNECTION_NAME`）。
- 確かめられなかった（Google Cloud の認証情報がなく、公式の説明のページも この環境から開けませんでした）：
  1. **公開の Cloud Run に届く OIDC トークンの署名**。Cloud Run は、自分で確かめたトークンの署名を外してからコンテナへ渡すことがあります（外されたものは、アプリは通しません）。公開（だれでも呼べる）のサービスでも外されるなら、`/tasks` は OIDC では 401 になります。そのときは、Cloud Scheduler のヘッダーに `x-tasks-secret`（Secret Manager の値）を付ける道を使ってください（`TASKS_AUTH=secret`／`tasks_auth = "secret"` で切りかわります）。配置のあと、Cloud Scheduler の「今すぐ実行」で通るかを必ず見てください（手順は README の 8.5）。
  2. **`X-Forwarded-For` の並び**（Cloud Run に直接：いちばん後ろ、ロードバランサの後ろ：後ろから 2 番目）。広く知られている並びに合わせましたが、本物では見ていません。配置のあと、運営者画面に入って `/operator/api/client-ip` で、自分の回線のアドレスが選ばれるかを確かめてください（手順は README の 8.6。にせの `X-Forwarded-For` を付けて送り、にせの値が選ばれないことも見ます）。
  3. Vertex AI の本物の呼び出し（あて先の形とモデル名、東京で使えるモデル）。にせのサーバーでしか確かめていません。
