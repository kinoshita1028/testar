# ほいくAI を Terraform で Google Cloud に置く

Terraform を使わない人は、`../deploy.sh`（gcloud だけ）で同じものが作れます。全体の流れは、いちばん上の `README.md` の 8 章です。

## できるもの

| もの | 名前（`name = "hoiku"` のとき） | メモ |
|---|---|---|
| API の有効化 | Cloud Run、Cloud SQL Admin、Secret Manager、Artifact Registry、Cloud Build、Cloud Scheduler、IAM、Logging、Cloud Storage | Vertex AI・Compute Engine は、使うときだけ |
| Artifact Registry | `hoiku` | イメージの置き場。古いイメージは自動で消す |
| サービスアカウント | `hoiku-run`（アプリ）・`hoiku-scheduler`（定期の仕事を呼ぶ）・`hoiku-build`（イメージを作って出す） | アプリは Cloud SQL Client と、決めた鍵の読み取りだけ。`hoiku-build` は、ソースを読む・イメージを置く・ログを書く・**このサービスだけ**を入れかえる |
| Cloud Storage | `（project_id）-hoiku-build-src` | Cloud Build に渡すソースの置き場（7 日で自動で消える）。`hoiku-build` には読む権限だけ |
| Cloud SQL | `hoiku-pg`（PostgreSQL 16、東京） | 毎日のバックアップ 7 回分＋時点復元 7 日、削除防止、コネクタ必須 |
| Secret Manager | `hoiku-db-password`（値も入る）と、アプリの鍵の入れ物 7 つ（値は入らない） | 置き場所は東京だけ |
| Cloud Run | `hoiku` | `image` を入れたときだけ |
| Cloud Scheduler | `hoiku-sync-drive`・`hoiku-cleanup` | `image` を入れたときだけ |
| 独自ドメイン | ロードバランサ一式、または ドメイン マッピング | `custom_domain` を入れたときだけ |

## 手順

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars   # project_id を自分のものに直す
terraform init

# 1 回目：image は空のまま（イメージの置き場・DB・鍵の入れ物・サービスアカウントができる。10〜15 分）
terraform apply

# 鍵の値を入れる（使うものだけ。値は画面に残らないように、ファイルや入力から渡す）
printf '%s' "（GPT の API キー）" | gcloud secrets versions add hoiku-openai-api-key --data-file=-
openssl rand -base64 32 | tr -d '\n' | gcloud secrets versions add hoiku-connect-key --data-file=-

# イメージを作って置く（リポジトリのいちばん上で）
cd ../..
gcloud builds submit . --config=cloudbuild.yaml --region=asia-northeast1 \
  --service-account="$(terraform -chdir=infra/terraform output -raw build_service_account)" \
  --gcs-source-staging-dir="$(terraform -chdir=infra/terraform output -raw build_source_staging_dir)"

# 2 回目：terraform.tfvars に image と secrets_enabled（値を入れた鍵の名前）、env（モデルの名前など）を書いてから
cd infra/terraform
terraform apply
terraform output service_url
```

- `secrets_enabled` には、**値を入れ終わった鍵だけ**を書きます。値のないシークレットを差し込むと、Cloud Run が起動しません。
- 2 回目からのイメージの入れかえは、`gcloud builds submit`（`cloudbuild.yaml`）がします。Terraform は イメージの変更を見ません（`ignore_changes`）。環境変数・台数などを変えるときは `terraform apply`。
- `--gcs-source-staging-dir` を付けるのは、`hoiku-build` が読めるバケットにソースを置くためです（付けないと、gcloud が作る既定のバケットに置かれ、`hoiku-build` が読めずに 403 で止まります）。
- 2 回目の apply のあと、**定期の仕事が通るかを必ず確かめます**（いちばん上の `README.md` の 8.5）。401 になるときは、`terraform.tfvars` に `tasks_auth = "secret"` を足して もう一度 apply します（合い言葉のシークレット・Cloud Run の設定・Cloud Scheduler のヘッダーが、まとめて切りかわります）。
- 鍵の値を入れかえたとき（新しい版を足したとき）は、Cloud Run の新しいリビジョンを出すと読み直します（`gcloud builds submit` か、`gcloud run services update hoiku --region asia-northeast1 --update-labels restarted=$(date +%s)`）。

## 独自ドメイン

`terraform.tfvars` に `custom_domain` と `app_base_url` を入れて apply します。

- **`domain_method = "load_balancer"`（既定・本番むけ）**：`terraform output lb_ip_address` の IP アドレスに、ドメインの A レコードを向けます。Google 管理の証明書は、DNS が向いてから 15 分〜数時間でできます。独自ドメインで開けるのを確かめたら、**`lb_cutover = true` にして もう一度 apply** します（run.app の URL を閉じ、ログインの試行制限が見る「接続元」の数え方 `CLIENT_IP_FROM_RIGHT=2` に切りかえます。この 2 つは必ず いっしょに変えます）。
- **`domain_method = "domain_mapping"`**：Cloud Run のドメイン マッピング（プレビュー機能。東京は対象）。先に、ドメインの持ち主であることを Google に確かめておきます（`gcloud domains verify ドメイン`）。`terraform output domain_mapping_records` のレコードを DNS に入れます。追加の料金は かかりませんが、Google は本番での利用をすすめていません。

## 知っておくこと

- **状態ファイル（`terraform.tfstate`）には DB のパスワードが入ります。** git には入れません（`.gitignore` 済み）。チームで使うときは、`main.tf` の `backend "gcs"` を有効にして、権限をしぼった Cloud Storage のバケットに置いてください。
- データベースは `db_deletion_protection = true`（既定）のあいだ、`terraform destroy` でも コンソールからも消せません。
- Cloud SQL は公開 IP を持ちますが、承認済みネットワークは空で、コネクタ（Cloud Run の Cloud SQL 接続・Cloud SQL Auth Proxy）と IAM の権限を通る接続だけを受けます。公開 IP を持たせない形にする方法は `../../docs/spec/50-infra-ops.md` の 3.3。
- 組織のポリシーで `allUsers` への公開が禁止されているときは、`google_cloud_run_v2_service_iam_member.public` で失敗します。組織の管理者に、このプロジェクトだけ例外にしてもらうか、`allow_public = false` にして Cloud Run の「呼び出し元の IAM の確かめをしない」設定（`gcloud run services update hoiku --no-invoker-iam-check`）を使います。
- `tasks_auth = "secret"` のとき、合い言葉は 状態ファイルと、Cloud Scheduler のジョブの設定（ヘッダー）にも入ります。ジョブの設定を見られる人を しぼってください。
- 起動・生存の確かめは `/health` を見ます（Cloud Run では、`/healthz` のような「z で終わる道」が使えないことがあるため）。
- `hoiku-build` の「Cloud Run を入れかえる権限」は、サービスができてから（2 回目の apply で）付きます。**サービスだけに付けた権限で `gcloud run deploy --image` が通ることは、本物のプロジェクトでは確かめていません。** `cloudbuild.yaml` の deploy の段が 403 で止まるときは、`gcloud projects add-iam-policy-binding （プロジェクト ID） --member=serviceAccount:hoiku-build@（プロジェクト ID）.iam.gserviceaccount.com --role=roles/run.developer` で、プロジェクト全体に付け直してください。
- **確かめたこと**：`terraform fmt -check` と `terraform validate`（Terraform 1.17.3。google プロバイダ 6.50.0 と 8.12.0 の両方）。**本物のプロジェクトへの `plan`／`apply` は していません**（この開発環境には Google Cloud の認証情報がないため）。
