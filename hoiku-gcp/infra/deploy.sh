#!/usr/bin/env bash
# ほいくAI を Google Cloud に置く（Terraform を使わない人むけ。gcloud だけで、infra/terraform と同じものを作る）。
#
# 使い方（リポジトリのいちばん上で）：
#   PROJECT_ID=my-project infra/deploy.sh all          はじめから終わりまで（setup → secrets → build → deploy → scheduler）
#   PROJECT_ID=my-project infra/deploy.sh setup        API・イメージの置き場・サービスアカウント・Cloud SQL
#   PROJECT_ID=my-project infra/deploy.sh secrets      鍵の入れ物を作り、まだ値のないものを たずねる（画面には出ない）
#   PROJECT_ID=my-project infra/deploy.sh build        イメージを作って Artifact Registry に置く（Cloud Build）
#   PROJECT_ID=my-project infra/deploy.sh deploy       Cloud Run に出す（設定も そろえる）
#   PROJECT_ID=my-project infra/deploy.sh scheduler    定期の仕事（Cloud Scheduler）
#   PROJECT_ID=my-project infra/deploy.sh job          CLI（tools/cli.ts）用の Cloud Run ジョブ
#   PROJECT_ID=my-project CUSTOM_DOMAIN=hoiku.example.jp infra/deploy.sh lb       独自ドメイン（ロードバランサ＋証明書）
#   PROJECT_ID=my-project CUSTOM_DOMAIN=hoiku.example.jp infra/deploy.sh mapping  独自ドメイン（ドメイン マッピング。プレビュー）
#   PROJECT_ID=my-project infra/deploy.sh status       いまの入口の URL などを見る
#   （開発中に 止める／起こす のは infra/devcost.sh start・stop・status）
#
# ・何回 動かしてもよい（もう あるものは作らない。設定は そろえ直す）。
# ・鍵・トークンの値は、このファイルにも画面にもログにも出さない（Secret Manager にだけ入れる）。
# ・AI のモデルの名前は、ここには書かない。ENV_VARS で渡すか、運営者画面の「モデルの設定」で決める。
#
# 設定（環境変数）：
#   PROJECT_ID        （必ず）Google Cloud のプロジェクト ID
#   REGION            置く場所（既定 asia-northeast1＝東京）
#   NAME              名前の頭（既定 hoiku）
#   DB_TIER           Cloud SQL の大きさ（既定 db-custom-1-3840。試すだけなら db-g1-small など）
#   MIN_INSTANCES     いつも起こしておく台数（既定 0）    MAX_INSTANCES  上限（既定 1。2 以上は MVP では未確認）
#   CONCURRENCY       1 台が同時に受ける数（既定 80）     CPU（既定 1）  MEMORY（既定 1Gi）  TIMEOUT（秒。既定 900）
#   DB_POOL_MAX       1 台が DB に同時に張る接続の上限（既定 10）。MAX_INSTANCES × DB_POOL_MAX が Cloud SQL の max_connections を超えないように
#   APP_BASE_URL      利用者が開く https の住所（独自ドメインを使うとき。末尾の / は付けない）
#   OPERATOR_EMAILS   運営者画面に入れる Google アカウント（カンマ区切り）
#   SEED_DEMO=1       見本の法人を入れる
#   ENABLE_VERTEX_AI=1  Vertex AI を使えるようにする（API の有効化・権限・GEMINI_VIA=vertex）
#   ENV_VARS          そのほかの秘密でない環境変数。「名前=値」を | で区切る（例：ENV_VARS='AI_MODEL_CHAT=…|GOOGLE_CLIENT_ID=…'）。値に | は使えない
#   TAG               イメージのタグ（既定 latest）
#   CUSTOM_DOMAIN     独自ドメイン（lb・mapping のとき）
#   LB_ONLY=1         ロードバランサを通ったものだけを受ける（lb で独自ドメインが開けるのを確かめたあと、deploy に 1 回付ける。
#                     run.app の URL からは開けなくなり、接続元の見分け方も CLIENT_IP_FROM_RIGHT=2 に切りかわる）。
#                     LB_ONLY=0 で元に戻す。付けなければ、いまの設定のまま
#   TASKS_AUTH        定期の仕事の入口（/tasks/…）の守り方。oidc（既定）＝Google が署名したトークンだけ。
#                     secret＝合い言葉（x-tasks-secret。Secret Manager に自動で作る）でも通す。
#                     「今すぐ実行」で 401 になるときに使う（README の 8.5）。deploy と scheduler の両方に、同じ値を付ける
#   BUILD_BUCKET      Cloud Build に渡すソースの置き場（既定 <PROJECT_ID>-<NAME>-build-src。setup が作る）
#   ※ deploy は、渡した設定だけを足す・書きかえる（前に入れた環境変数は残る）。消すときは gcloud run services update --remove-env-vars
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-}"
REGION="${REGION:-asia-northeast1}"
NAME="${NAME:-hoiku}"
DB_TIER="${DB_TIER:-db-custom-1-3840}"
MIN_INSTANCES="${MIN_INSTANCES:-0}"
MAX_INSTANCES="${MAX_INSTANCES:-1}"
CONCURRENCY="${CONCURRENCY:-80}"
CPU="${CPU:-1}"
MEMORY="${MEMORY:-1Gi}"
TIMEOUT="${TIMEOUT:-900}"
DB_POOL_MAX="${DB_POOL_MAX:-10}"
APP_BASE_URL="${APP_BASE_URL:-}"
OPERATOR_EMAILS="${OPERATOR_EMAILS:-}"
SEED_DEMO="${SEED_DEMO:-}"
ENABLE_VERTEX_AI="${ENABLE_VERTEX_AI:-}"
ENV_VARS="${ENV_VARS:-}"
TAG="${TAG:-latest}"
CUSTOM_DOMAIN="${CUSTOM_DOMAIN:-}"
LB_ONLY="${LB_ONLY:-}"
TASKS_AUTH="${TASKS_AUTH:-oidc}"

say() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die() { printf 'できませんでした：%s\n' "$*" >&2; exit 1; }

[ -n "$PROJECT_ID" ] || die "PROJECT_ID を指定してください（例：PROJECT_ID=my-project infra/deploy.sh all）。"
command -v gcloud >/dev/null 2>&1 || die "gcloud が見つかりません。Google Cloud CLI を入れてください。"
case "$NAME" in *[!a-z0-9-]* | "" | -* | [0-9]*) die "NAME は、半角の小文字・数字・ハイフンだけにしてください。" ;; esac
case "$APP_BASE_URL" in "" | https://*) ;; *) die "APP_BASE_URL は https:// で始めてください。" ;; esac
case "$TASKS_AUTH" in oidc | secret) ;; *) die "TASKS_AUTH は oidc か secret です。" ;; esac
case "$ENV_VARS" in *_KEY=* | *_SECRET=* | *PASSWORD=* | *DATABASE_URL=* | *OPERATOR_DEV=* | *AI_SAMPLE=*) die "ENV_VARS に、鍵・トークンや OPERATOR_DEV・AI_SAMPLE は入れられません（鍵は secrets で Secret Manager に入れます）。" ;; esac

G=(gcloud --project "$PROJECT_ID" --quiet)
SQL_INSTANCE="${NAME}-pg"
SA_APP="${NAME}-run@${PROJECT_ID}.iam.gserviceaccount.com"
SA_SCHED="${NAME}-scheduler@${PROJECT_ID}.iam.gserviceaccount.com"
SA_BUILD="${NAME}-build@${PROJECT_ID}.iam.gserviceaccount.com"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${NAME}/app:${TAG}"
CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
SECRET_DB="${NAME}-db-password"
SECRET_TASKS="${NAME}-tasks-secret" # 定期の仕事の合い言葉（TASKS_AUTH=secret のときだけ使う）
# Cloud Build に渡すソースの置き場（自分で作るバケット。イメージを作る係には、ここを読む権限だけを付ける）
BUILD_BUCKET="${BUILD_BUCKET:-${PROJECT_ID}-${NAME}-build-src}"

# 環境変数の名前 → シークレットの名前（infra/terraform/main.tf の local.secret_ids と同じ）
SECRET_ENVS=(OPENAI_API_KEY GEMINI_API_KEY CONNECT_KEY GOOGLE_CLIENT_SECRET MS_CLIENT_SECRET LOGIN_GOOGLE_CLIENT_SECRET LOGIN_MS_CLIENT_SECRET)
secret_name() { printf '%s-%s' "$NAME" "$(printf '%s' "$1" | tr 'A-Z_' 'a-z-')"; }
secret_about() {
  case "$1" in
    OPENAI_API_KEY) echo "GPT の API キー" ;;
    GEMINI_API_KEY) echo "Gemini の API キー（Vertex AI を使うなら要らない）" ;;
    CONNECT_KEY) echo "保存先の更新用トークンを暗号化する鍵（空のまま Enter で、自動で作る）" ;;
    GOOGLE_CLIENT_SECRET) echo "Google ドライブ連携の OAuth クライアントのシークレット" ;;
    MS_CLIENT_SECRET) echo "OneDrive 連携のクライアント シークレット" ;;
    LOGIN_GOOGLE_CLIENT_SECRET) echo "「Google でログイン」と運営者画面の OAuth クライアントのシークレット（ドライブ連携と同じ値でもよい）" ;;
    LOGIN_MS_CLIENT_SECRET) echo "「Microsoft でログイン」のクライアント シークレット" ;;
  esac
}

exists() { "$@" >/dev/null 2>&1; }
has_version() { [ -n "$("${G[@]}" secrets versions list "$1" --filter='state=ENABLED' --limit=1 --format='value(name)' 2>/dev/null)" ]; }
project_number() { "${G[@]}" projects describe "$PROJECT_ID" --format='value(projectNumber)'; }
# Cloud Run の決まった形の URL。定期の仕事の OIDC トークンの「あて先」に使う（アプリは同じ文字かを確かめる）
tasks_audience() { printf 'https://%s-%s.%s.run.app' "$NAME" "$(project_number)" "$REGION"; }

ensure_secret() { # 入れ物だけを作る（置き場所は REGION だけ）
  exists "${G[@]}" secrets describe "$1" || "${G[@]}" secrets create "$1" --replication-policy=user-managed --locations="$REGION" >/dev/null
}
allow_app_to_read() {
  "${G[@]}" secrets add-iam-policy-binding "$1" --member="serviceAccount:${SA_APP}" --role=roles/secretmanager.secretAccessor --condition=None >/dev/null
}
ensure_sa() { # $1=名前（@ の前） $2=表示名
  exists "${G[@]}" iam service-accounts describe "$1@${PROJECT_ID}.iam.gserviceaccount.com" || "${G[@]}" iam service-accounts create "$1" --display-name="$2" >/dev/null
}
project_role() { # $1=サービスアカウント $2=ロール
  "${G[@]}" projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$1" --role="$2" --condition=None >/dev/null
}
ensure_build_bucket() { # ソースの置き場を作り、イメージを作る係に「読む」権限だけを付ける
  case "$BUILD_BUCKET" in *[!a-z0-9._-]* | "") die "BUILD_BUCKET の名前が使えません（半角の小文字・数字・ハイフンだけ）。BUILD_BUCKET=… で、別の名前を指定してください。" ;; esac
  [ "${#BUILD_BUCKET}" -le 63 ] || die "BUILD_BUCKET の名前が長すぎます（63 文字まで）。BUILD_BUCKET=… で、短い名前を指定してください。"
  if ! exists "${G[@]}" storage buckets describe "gs://${BUILD_BUCKET}"; then
    "${G[@]}" storage buckets create "gs://${BUILD_BUCKET}" --location="$REGION" --uniform-bucket-level-access --public-access-prevention >/dev/null
    # 古いソースは 7 日で消す（ためない）
    local tmp
    tmp="$(mktemp)"
    printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":7}}]}\n' >"$tmp"
    "${G[@]}" storage buckets update "gs://${BUILD_BUCKET}" --lifecycle-file="$tmp" >/dev/null || note "古いソースを自動で消す設定は、入れられませんでした（動きには かかわりません）。"
    rm -f "$tmp"
  fi
  "${G[@]}" storage buckets add-iam-policy-binding "gs://${BUILD_BUCKET}" --member="serviceAccount:${SA_BUILD}" --role=roles/storage.objectViewer >/dev/null
}
random_secret() { # $1=シークレットの名前。値が まだなければ、自動で作って入れる（画面には出さない）
  ensure_secret "$1"
  if ! has_version "$1"; then
    command -v openssl >/dev/null 2>&1 || die "openssl が見つかりません（合い言葉を作るのに使います）。"
    openssl rand -hex 24 | tr -d '\n' | "${G[@]}" secrets versions add "$1" --data-file=- >/dev/null
  fi
}

do_setup() {
  say "使う API を有効にします"
  local apis=(run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com iam.googleapis.com logging.googleapis.com storage.googleapis.com)
  [ "$ENABLE_VERTEX_AI" = 1 ] && apis+=(aiplatform.googleapis.com)
  "${G[@]}" services enable "${apis[@]}"

  say "イメージの置き場（Artifact Registry）"
  exists "${G[@]}" artifacts repositories describe "$NAME" --location="$REGION" ||
    "${G[@]}" artifacts repositories create "$NAME" --repository-format=docker --location="$REGION" --description="ほいくAI のイメージ"

  say "サービスアカウント（最小の権限）"
  ensure_sa "${NAME}-run" "ほいくAI（Cloud Run のアプリ）"
  ensure_sa "${NAME}-scheduler" "ほいくAI（定期の仕事を呼ぶ係）"
  ensure_sa "${NAME}-build" "ほいくAI（イメージを作って出す係）"
  project_role "$SA_APP" roles/cloudsql.client
  [ "$ENABLE_VERTEX_AI" = 1 ] && project_role "$SA_APP" roles/aiplatform.user
  # イメージを作る係：ログを書く・イメージを置く・ソースを読む・アプリの係を使う。
  # Cloud Run を書きかえる権限（run.developer）は、プロジェクト全体には付けない。deploy のあとで、このサービスだけに付ける。
  project_role "$SA_BUILD" roles/logging.logWriter
  ensure_build_bucket
  "${G[@]}" artifacts repositories add-iam-policy-binding "$NAME" --location="$REGION" --member="serviceAccount:${SA_BUILD}" --role=roles/artifactregistry.writer >/dev/null
  "${G[@]}" iam service-accounts add-iam-policy-binding "$SA_APP" --member="serviceAccount:${SA_BUILD}" --role=roles/iam.serviceAccountUser >/dev/null

  say "データベース（Cloud SQL for PostgreSQL 16。できるまで 10 分ほど かかります）"
  if exists "${G[@]}" sql instances describe "$SQL_INSTANCE"; then
    note "もう あります：$SQL_INSTANCE"
  else
    # 公開 IP は付くが、承認済みネットワークは空（直接は つなげない）。Cloud SQL コネクタ＋IAM の権限を通る接続だけを受ける。
    "${G[@]}" sql instances create "$SQL_INSTANCE" \
      --database-version=POSTGRES_16 --edition=enterprise --tier="$DB_TIER" --region="$REGION" \
      --availability-type=zonal --storage-type=SSD --storage-size=10 --storage-auto-increase \
      --backup --backup-start-time=18:00 --retained-backups-count=7 \
      --enable-point-in-time-recovery --retained-transaction-log-days=7 \
      --maintenance-window-day=SUN --maintenance-window-hour=19 \
      --connector-enforcement=REQUIRED --ssl-mode=ENCRYPTED_ONLY \
      --insights-config-query-insights-enabled \
      --deletion-protection
  fi
  exists "${G[@]}" sql databases describe hoiku --instance="$SQL_INSTANCE" || "${G[@]}" sql databases create hoiku --instance="$SQL_INSTANCE" >/dev/null

  say "データベースのパスワード（自動で作って Secret Manager に入れます。画面には出しません）"
  ensure_secret "$SECRET_DB"
  local pw
  if has_version "$SECRET_DB"; then
    note "もう あります：$SECRET_DB"
    # 前の回が途中で止まって、DB の利用者が まだ いないとき：シークレットの値で作る
    if ! exists "${G[@]}" sql users describe hoiku --instance="$SQL_INSTANCE"; then
      note "DB の利用者 hoiku が まだ いないので、同じパスワードで作ります"
      pw="$("${G[@]}" secrets versions access latest --secret="$SECRET_DB")"
      [ -n "$pw" ] || die "DB のパスワードを読めませんでした（$SECRET_DB）。"
      "${G[@]}" sql users create hoiku --instance="$SQL_INSTANCE" --password="$pw" >/dev/null
      unset pw
    fi
  else
    command -v openssl >/dev/null 2>&1 || die "openssl が見つかりません（パスワードを作るのに使います）。"
    pw="$(openssl rand -hex 24)"
    # 先に DB の利用者に付けてから、シークレットへ入れる。
    # 途中で止まったら、シークレットは空のまま → 次の回に、新しいパスワードで もう一度 そろえ直す。
    if exists "${G[@]}" sql users describe hoiku --instance="$SQL_INSTANCE"; then
      "${G[@]}" sql users set-password hoiku --instance="$SQL_INSTANCE" --password="$pw" >/dev/null
    else
      "${G[@]}" sql users create hoiku --instance="$SQL_INSTANCE" --password="$pw" >/dev/null
    fi
    printf '%s' "$pw" | "${G[@]}" secrets versions add "$SECRET_DB" --data-file=- >/dev/null
    unset pw
  fi
  allow_app_to_read "$SECRET_DB"
}

do_secrets() {
  say "鍵（Secret Manager）。値は画面に出ません。使わないものは、空のまま Enter で とばします"
  local env sec val
  for env in "${SECRET_ENVS[@]}"; do
    sec="$(secret_name "$env")"
    ensure_secret "$sec"
    if has_version "$sec"; then
      note "$env：もう入っています（$sec）"
    elif [ -t 0 ]; then
      printf '   %s（%s）: ' "$env" "$(secret_about "$env")"
      IFS= read -rs val || val=""
      printf '\n'
      if [ -z "$val" ] && [ "$env" = CONNECT_KEY ]; then val="$(openssl rand -base64 32)"; note "CONNECT_KEY を自動で作りました"; fi
      if [ -n "$val" ]; then
        printf '%s' "$val" | "${G[@]}" secrets versions add "$sec" --data-file=- >/dev/null
        note "$env を入れました"
      else
        note "$env は とばしました（あとで：printf '%s' '値' | gcloud secrets versions add $sec --data-file=-）"
      fi
      unset val
    else
      note "$env：まだ値がありません（対話でないので たずねません）"
    fi
    if has_version "$sec"; then allow_app_to_read "$sec"; fi
  done
}

do_build() {
  say "イメージを作って置きます（Cloud Build）：$IMAGE"
  [ -f cloudbuild.yaml ] || die "リポジトリのいちばん上（cloudbuild.yaml のある所）で動かしてください。"
  ensure_build_bucket
  "${G[@]}" builds submit . --config=cloudbuild.yaml --region="$REGION" \
    --gcs-source-staging-dir="gs://${BUILD_BUCKET}/source" \
    --service-account="projects/${PROJECT_ID}/serviceAccounts/${SA_BUILD}" \
    --substitutions="_REGION=${REGION},_REPO=${NAME},_SERVICE=${NAME},_TAG=${TAG},_DEPLOY=false"
}

do_deploy() {
  say "Cloud Run に出します：$NAME（$REGION）"
  has_version "$SECRET_DB" || die "先に setup をしてください（DB のパスワードが まだありません）。"
  local envs secrets env sec audience throttle ingress
  audience="$(tasks_audience)"
  # 値にカンマや @ が入ることがあるので、区切りを | にする（gcloud の ^|^ の書き方）
  envs="^|^COOKIE_SECURE=1|INSTANCE_CONNECTION_NAME=${CONNECTION}|DB_NAME=hoiku|DB_USER=hoiku|DB_POOL_MAX=${DB_POOL_MAX}"
  envs="${envs}|GOOGLE_CLOUD_PROJECT=${PROJECT_ID}" # 記録に、リクエストの追いかけ番号（trace）を付けるため
  # 定期の仕事の入口の守り方。oidc＝Google が署名したトークンだけ。secret＝合い言葉（x-tasks-secret）でも通す
  envs="${envs}|TASKS_INVOKER_EMAIL=${SA_SCHED}|TASKS_AUDIENCE=${audience}"
  if [ "$TASKS_AUTH" = secret ]; then envs="${envs}|TASKS_REQUIRE_OIDC=0"; else envs="${envs}|TASKS_REQUIRE_OIDC=1"; fi
  [ -n "$APP_BASE_URL" ] && envs="${envs}|APP_BASE_URL=${APP_BASE_URL%/}"
  [ -n "$OPERATOR_EMAILS" ] && envs="${envs}|OPERATOR_EMAILS=${OPERATOR_EMAILS}"
  [ "$SEED_DEMO" = 1 ] && envs="${envs}|SEED_DEMO=1"
  [ "$ENABLE_VERTEX_AI" = 1 ] && envs="${envs}|GEMINI_VIA=vertex"
  # 入口の形と、接続元の見分け方（X-Forwarded-For の後ろから何番目か）は、必ず いっしょに変える。
  # LB_ONLY を付けなければ、いまの設定のまま（はじめて作るときは、だれでも run.app の URL で開ける形）。
  ingress=()
  if [ "$LB_ONLY" = 1 ]; then
    ingress=(--ingress=internal-and-cloud-load-balancing)
    envs="${envs}|CLIENT_IP_FROM_RIGHT=2"
  elif [ "$LB_ONLY" = 0 ]; then
    ingress=(--ingress=all)
    envs="${envs}|CLIENT_IP_FROM_RIGHT=1"
  fi
  [ -n "$ENV_VARS" ] && envs="${envs}|${ENV_VARS}"
  secrets="DB_PASSWORD=${SECRET_DB}:latest"
  if [ "$TASKS_AUTH" = secret ]; then
    random_secret "$SECRET_TASKS"
    allow_app_to_read "$SECRET_TASKS"
    secrets="${secrets},TASKS_SECRET=${SECRET_TASKS}:latest"
  fi
  for env in "${SECRET_ENVS[@]}"; do
    sec="$(secret_name "$env")"
    if has_version "$sec"; then
      allow_app_to_read "$sec"
      secrets="${secrets},${env}=${sec}:latest"
    else note "$env は、値がないので差し込みません"; fi
  done
  throttle=--cpu-throttling # リクエストを受けている間だけ CPU（定期の仕事は Cloud Scheduler が呼ぶ）
  "${G[@]}" run deploy "$NAME" --image="$IMAGE" --region="$REGION" \
    --service-account="$SA_APP" --add-cloudsql-instances="$CONNECTION" \
    --update-env-vars="$envs" --update-secrets="$secrets" \
    --min-instances="$MIN_INSTANCES" --max-instances="$MAX_INSTANCES" --concurrency="$CONCURRENCY" \
    --cpu="$CPU" --memory="$MEMORY" --timeout="$TIMEOUT" --cpu-boost "$throttle" \
    --execution-environment=gen2 --port=8080 ${ingress[@]+"${ingress[@]}"} --allow-unauthenticated \
    --startup-probe="httpGet.path=/health,periodSeconds=5,timeoutSeconds=4,failureThreshold=24" \
    --liveness-probe="httpGet.path=/health,periodSeconds=30,timeoutSeconds=5,failureThreshold=3"
  # ↑ 確かめの道は /health（Cloud Run では「z で終わる道」が使えないことがあるので、/healthz は使わない）
  # イメージを作る係が、このサービスだけを入れかえられるようにする（プロジェクト全体には付けない）
  if exists "${G[@]}" iam service-accounts describe "$SA_BUILD"; then
    "${G[@]}" run services add-iam-policy-binding "$NAME" --region="$REGION" --member="serviceAccount:${SA_BUILD}" --role=roles/run.developer >/dev/null
    # 前の版の deploy.sh が付けた、プロジェクト全体の権限は外す（なければ何もしない）
    "${G[@]}" projects remove-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA_BUILD}" --role=roles/run.developer --condition=None >/dev/null 2>&1 || true
  fi
  do_status
}

do_scheduler() {
  say "定期の仕事（Cloud Scheduler → アプリの /tasks/…。OIDC トークン付き）"
  local url audience task path schedule verb hdr
  url="$("${G[@]}" run services describe "$NAME" --region="$REGION" --format='value(status.url)')"
  [ -n "$url" ] || die "先に deploy をしてください（Cloud Run のサービスが まだありません）。"
  audience="$(tasks_audience)"
  # 名前|入口|周期（cron。日本時間）。server/tasks.ts の TASKS と そろえる
  for task in "sync-drive|/tasks/sync-drive|7 * * * *" "cleanup|/tasks/cleanup|20 3 * * *"; do
    IFS='|' read -r task path schedule <<<"$task"
    if exists "${G[@]}" scheduler jobs describe "${NAME}-${task}" --location="$REGION"; then verb=update; else verb=create; fi
    # 合い言葉（TASKS_AUTH=secret のときだけ）。値は Secret Manager から読み、画面には出さない。
    # ※ 合い言葉は、Cloud Scheduler のジョブの設定の中に そのまま入る（ジョブの設定を見られる人には見える）。
    hdr=()
    if [ "$TASKS_AUTH" = secret ]; then
      has_version "$SECRET_TASKS" || die "先に TASKS_AUTH=secret を付けて deploy をしてください（合い言葉が まだありません）。"
      if [ "$verb" = update ]; then
        hdr=(--update-headers="x-tasks-secret=$("${G[@]}" secrets versions access latest --secret="$SECRET_TASKS")")
      else
        hdr=(--headers="x-tasks-secret=$("${G[@]}" secrets versions access latest --secret="$SECRET_TASKS")")
      fi
    elif [ "$verb" = update ]; then
      # oidc に戻すとき：前に付けた合い言葉のヘッダーが残っていたら、ジョブを作り直して消す
      case "$("${G[@]}" scheduler jobs describe "${NAME}-${task}" --location="$REGION" --format='value(httpTarget.headers)' 2>/dev/null)" in
        *x-tasks-secret*) "${G[@]}" scheduler jobs delete "${NAME}-${task}" --location="$REGION" >/dev/null; verb=create ;;
      esac
    fi
    "${G[@]}" scheduler jobs "$verb" http "${NAME}-${task}" --location="$REGION" \
      --schedule="$schedule" --time-zone=Asia/Tokyo --uri="${url}${path}" --http-method=POST \
      --oidc-service-account-email="$SA_SCHED" --oidc-token-audience="$audience" \
      --attempt-deadline=320s --max-retry-attempts=1 ${hdr[@]+"${hdr[@]}"} >/dev/null
    note "${NAME}-${task}：${schedule}（日本時間）→ ${path}"
  done
  note "かならず確かめる（README の 8.5）：gcloud scheduler jobs run ${NAME}-cleanup --project $PROJECT_ID --location $REGION"
  note "  1 分ほど待って：gcloud scheduler jobs describe ${NAME}-cleanup --project $PROJECT_ID --location $REGION --format='yaml(lastAttemptTime,status)'"
  note "  status に code が出ていなければ成功。401（UNAUTHENTICATED）のときは、TASKS_AUTH=secret を付けて deploy → scheduler を もう一度。"
}

do_job() {
  say "CLI 用の Cloud Run ジョブ：${NAME}-cli"
  "${G[@]}" run jobs deploy "${NAME}-cli" --image="$IMAGE" --region="$REGION" \
    --service-account="$SA_APP" --set-cloudsql-instances="$CONNECTION" \
    --set-env-vars="INSTANCE_CONNECTION_NAME=${CONNECTION},DB_NAME=hoiku,DB_USER=hoiku" \
    --set-secrets="DB_PASSWORD=${SECRET_DB}:latest" \
    --command=node --args=tools/cli.ts,org:list --max-retries=0 --task-timeout=600
  note "動かし方：gcloud run jobs execute ${NAME}-cli --project $PROJECT_ID --region $REGION --wait --args=tools/cli.ts,org:list"
  note "初期パスワードが出る命令（org:create・user:reset）は、出力が Cloud Logging に残ります。README の 8.9 を読んでから使ってください。"
}

do_lb() {
  [ -n "$CUSTOM_DOMAIN" ] || die "CUSTOM_DOMAIN を指定してください（例：CUSTOM_DOMAIN=hoiku.example.jp）。"
  say "独自ドメイン：外部アプリケーション ロードバランサ＋Google 管理の証明書（$CUSTOM_DOMAIN）"
  "${G[@]}" services enable compute.googleapis.com
  local C=("${G[@]}" compute) ip
  exists "${C[@]}" addresses describe "${NAME}-lb-ip" --global || "${C[@]}" addresses create "${NAME}-lb-ip" --global --ip-version=IPV4
  exists "${C[@]}" network-endpoint-groups describe "${NAME}-neg" --region="$REGION" ||
    "${C[@]}" network-endpoint-groups create "${NAME}-neg" --region="$REGION" --network-endpoint-type=serverless --cloud-run-service="$NAME"
  # 入口のアクセスログは取らない（検索の言葉が URL に入る所があるため）
  exists "${C[@]}" backend-services describe "${NAME}-backend" --global ||
    "${C[@]}" backend-services create "${NAME}-backend" --global --load-balancing-scheme=EXTERNAL_MANAGED --protocol=HTTPS --no-enable-logging
  # つなぎ先（NEG）が まだ入っていなければ足す（前の回が途中で止まったときも、ここで そろう）
  case "$("${C[@]}" backend-services describe "${NAME}-backend" --global --format='value(backends[].group)' 2>/dev/null)" in
    *"/networkEndpointGroups/${NAME}-neg"*) ;;
    *) "${C[@]}" backend-services add-backend "${NAME}-backend" --global --network-endpoint-group="${NAME}-neg" --network-endpoint-group-region="$REGION" ;;
  esac
  exists "${C[@]}" url-maps describe "${NAME}-lb" --global || "${C[@]}" url-maps create "${NAME}-lb" --global --default-service="${NAME}-backend"
  exists "${C[@]}" ssl-certificates describe "${NAME}-cert" --global || "${C[@]}" ssl-certificates create "${NAME}-cert" --global --domains="$CUSTOM_DOMAIN"
  exists "${C[@]}" target-https-proxies describe "${NAME}-https" --global ||
    "${C[@]}" target-https-proxies create "${NAME}-https" --global --url-map="${NAME}-lb" --ssl-certificates="${NAME}-cert"
  exists "${C[@]}" forwarding-rules describe "${NAME}-https" --global ||
    "${C[@]}" forwarding-rules create "${NAME}-https" --global --load-balancing-scheme=EXTERNAL_MANAGED --address="${NAME}-lb-ip" --target-https-proxy="${NAME}-https" --ports=443
  # http で来たら https へ送る
  if ! exists "${C[@]}" url-maps describe "${NAME}-http-redirect" --global; then
    local tmp
    tmp="$(mktemp)"
    printf 'name: %s-http-redirect\ndefaultUrlRedirect:\n  httpsRedirect: true\n  redirectResponseCode: MOVED_PERMANENTLY_DEFAULT\n' "$NAME" >"$tmp"
    "${C[@]}" url-maps import "${NAME}-http-redirect" --global --source="$tmp"
    rm -f "$tmp"
  fi
  exists "${C[@]}" target-http-proxies describe "${NAME}-http" --global || "${C[@]}" target-http-proxies create "${NAME}-http" --global --url-map="${NAME}-http-redirect"
  exists "${C[@]}" forwarding-rules describe "${NAME}-http" --global ||
    "${C[@]}" forwarding-rules create "${NAME}-http" --global --load-balancing-scheme=EXTERNAL_MANAGED --address="${NAME}-lb-ip" --target-http-proxy="${NAME}-http" --ports=80
  ip="$("${C[@]}" addresses describe "${NAME}-lb-ip" --global --format='value(address)')"
  note "DNS に入れるもの：${CUSTOM_DOMAIN} の A レコード → ${ip}"
  note "証明書は、DNS が向いてから 15 分〜数時間で使えるようになります。"
  note "そのあと：APP_BASE_URL=https://${CUSTOM_DOMAIN} を付けて deploy をもう一度。Google／Microsoft 側の戻り先 URL も、この住所で登録します。"
  note "独自ドメインで開けるのを確かめたら、LB_ONLY=1 も付けて deploy をもう一度（run.app の URL を閉じ、接続元の見分け方を切りかえます）。"
}

do_mapping() {
  [ -n "$CUSTOM_DOMAIN" ] || die "CUSTOM_DOMAIN を指定してください（例：CUSTOM_DOMAIN=hoiku.example.jp）。"
  say "独自ドメイン：Cloud Run のドメイン マッピング（プレビュー機能。$CUSTOM_DOMAIN）"
  note "先に、そのドメインの持ち主であることを Google に確かめておきます（gcloud domains verify ${CUSTOM_DOMAIN}）。"
  exists "${G[@]}" beta run domain-mappings describe --domain="$CUSTOM_DOMAIN" --region="$REGION" ||
    "${G[@]}" beta run domain-mappings create --service="$NAME" --domain="$CUSTOM_DOMAIN" --region="$REGION"
  "${G[@]}" beta run domain-mappings describe --domain="$CUSTOM_DOMAIN" --region="$REGION" --format='table(status.resourceRecords[].name,status.resourceRecords[].type,status.resourceRecords[].rrdata)'
  note "上のレコードを DNS に入れます。そのあと：APP_BASE_URL=https://${CUSTOM_DOMAIN} を付けて deploy をもう一度。"
}

do_status() {
  say "いまの ようす"
  note "入口（Cloud Run の既定の URL）：$("${G[@]}" run services describe "$NAME" --region="$REGION" --format='value(status.url)' 2>/dev/null || true)"
  note "Cloud SQL の接続名：$CONNECTION"
  note "イメージ：$IMAGE"
}

case "${1:-}" in
  setup) do_setup ;;
  secrets) do_secrets ;;
  build) do_build ;;
  deploy) do_deploy ;;
  scheduler) do_scheduler ;;
  job) do_job ;;
  lb) do_lb ;;
  mapping) do_mapping ;;
  status) do_status ;;
  all)
    do_setup
    do_secrets
    do_build
    do_deploy
    do_scheduler
    ;;
  *)
    sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
