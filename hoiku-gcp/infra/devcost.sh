#!/usr/bin/env bash
# 開発・テストの間の料金をおさえる：使うときだけ起こし、終わったら止める。
#
# 使い方（リポジトリのいちばん上で）：
#   PROJECT_ID=my-project infra/devcost.sh start     テスト開始：Cloud SQL を起こす → 定期の仕事を再開 → アプリが動くか確かめる
#   PROJECT_ID=my-project infra/devcost.sh stop      テスト終了：定期の仕事を一時停止 → Cloud SQL を止める
#   PROJECT_ID=my-project infra/devcost.sh status    いまの ようす（動いているもの・止まっているもの・固定費のもと）
#
# 約束：
# ・このスクリプトは、何も消さない・作り直さない・初期化しない。
#   使う操作は「Cloud SQL の起動／停止（activation-policy）」「Cloud Scheduler の pause／resume」
#   「Cloud Run の最小台数 0・リクエスト課金への設定」と、読むだけの操作だけ。
# ・止めている間も、データベースの中身・バックアップ・設定・鍵（Secret Manager）・イメージ・ジョブの設定は そのまま残る。
# ・何回 動かしてもよい（もう その状態なら何もしない）。
#
# 設定（環境変数。infra/deploy.sh と同じ）：
#   PROJECT_ID   （必ず）Google Cloud のプロジェクト ID
#   REGION       置いた場所（既定 asia-northeast1）
#   NAME         名前の頭（既定 hoiku）
#   APP_URL      アプリの入口。付けなければ Cloud Run の既定の URL（独自ドメインだけで受けているときに付ける）
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-}"
REGION="${REGION:-asia-northeast1}"
NAME="${NAME:-hoiku}"
APP_URL="${APP_URL:-}"

say() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
warn() { printf '   ！ %s\n' "$*"; }
die() { printf 'できませんでした：%s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
case "${1:-}" in start | stop | status) ;; *) usage ;; esac
[ -n "$PROJECT_ID" ] || die "PROJECT_ID を付けてください（例：PROJECT_ID=my-project infra/devcost.sh status）"
command -v gcloud >/dev/null 2>&1 || die "gcloud が見つかりません"

G=(gcloud --project "$PROJECT_ID" --quiet)
SQL_INSTANCE="${NAME}-pg"

# ---- 読むだけの小道具 ----
sql_field() { "${G[@]}" sql instances describe "$SQL_INSTANCE" --format="value($1)" 2>/dev/null || true; }
sql_exists() { "${G[@]}" sql instances describe "$SQL_INSTANCE" --format='value(name)' >/dev/null 2>&1; }
run_field() { "${G[@]}" run services describe "$NAME" --region="$REGION" --format="value($1)" 2>/dev/null || true; }
run_exists() { "${G[@]}" run services describe "$NAME" --region="$REGION" --format='value(metadata.name)' >/dev/null 2>&1; }
# 定期の仕事（名前が「<NAME>-」で始まるもの）を「名前<TAB>状態」で並べる
jobs_list() {
  "${G[@]}" scheduler jobs list --location="$REGION" --format='value(name.basename(),state)' 2>/dev/null |
    awk -v p="${NAME}-" 'index($1, p) == 1 { print $1 "\t" $2 }' || true
}
app_url() {
  if [ -n "$APP_URL" ]; then printf '%s' "${APP_URL%/}"; else run_field 'status.url'; fi
}

# ---- Cloud Run：最小台数 0・リクエスト課金（リクエストを受けている間だけ CPU）にそろえる ----
ensure_run_cheap() {
  run_exists || { warn "Cloud Run のサービス ${NAME} が見つかりません（まだ deploy していない？）"; return 0; }
  local min throttle svcmin
  min="$(run_field 'spec.template.metadata.annotations."autoscaling.knative.dev/minScale"')"
  throttle="$(run_field 'spec.template.metadata.annotations."run.googleapis.com/cpu-throttling"')"
  svcmin="$(run_field 'metadata.annotations."run.googleapis.com/minScale"')"
  if [ "${min:-0}" = "0" ] && [ "${throttle:-true}" != "false" ]; then
    note "Cloud Run：最小 0 台・リクエスト課金（そのまま）"
  else
    note "Cloud Run：最小 0 台・リクエスト課金に そろえます（いま：最小 ${min:-0} 台、CPU ${throttle:-true}）"
    "${G[@]}" run services update "$NAME" --region="$REGION" --min-instances=0 --cpu-throttling >/dev/null
    note "Cloud Run：そろえました（新しい版が 1 つ できます。前の版・設定・鍵は残ります）"
  fi
  if [ -n "$svcmin" ] && [ "$svcmin" != "0" ]; then
    warn "サービス全体の最小台数が ${svcmin} になっています。0 に戻す：gcloud run services update ${NAME} --region ${REGION} --project ${PROJECT_ID} --min=0"
  fi
}

# ---- Cloud SQL：起こす／止める（データ・バックアップ・設定は残る） ----
sql_wait() { # $1=待つ状態（RUNNABLE / STOPPED 相当）
  local i state policy
  for i in $(seq 1 60); do
    state="$(sql_field state)"; policy="$(sql_field settings.activationPolicy)"
    if [ "$1" = up ] && [ "$state" = RUNNABLE ] && [ "$policy" = ALWAYS ]; then return 0; fi
    if [ "$1" = down ] && [ "$policy" = NEVER ] && [ "$state" != RUNNABLE ]; then return 0; fi
    # 止めた直後は state が RUNNABLE のまま、activationPolicy だけ NEVER になることがある（それで止まっている）
    if [ "$1" = down ] && [ "$policy" = NEVER ] && [ "$i" -ge 6 ]; then return 0; fi
    sleep 10
  done
  return 1
}
sql_start() {
  sql_exists || die "Cloud SQL の ${SQL_INSTANCE} が見つかりません（PROJECT_ID・NAME を確かめてください）"
  if [ "$(sql_field settings.activationPolicy)" = ALWAYS ] && [ "$(sql_field state)" = RUNNABLE ]; then
    note "Cloud SQL：もう動いています"
    return 0
  fi
  note "Cloud SQL：起こします（数分かかります）"
  "${G[@]}" sql instances patch "$SQL_INSTANCE" --activation-policy=ALWAYS >/dev/null || true
  sql_wait up || die "Cloud SQL が 10 分たっても動きません。コンソールで ${SQL_INSTANCE} のようすを見てください"
  note "Cloud SQL：動きました"
}
sql_stop() {
  sql_exists || die "Cloud SQL の ${SQL_INSTANCE} が見つかりません（PROJECT_ID・NAME を確かめてください）"
  if [ "$(sql_field settings.activationPolicy)" = NEVER ]; then
    note "Cloud SQL：もう止まっています"
    return 0
  fi
  note "Cloud SQL：止めます（データ・バックアップ・設定は残ります）"
  "${G[@]}" sql instances patch "$SQL_INSTANCE" --activation-policy=NEVER >/dev/null || true
  sql_wait down || die "Cloud SQL が止まったか確かめられません。コンソールで ${SQL_INSTANCE} のようすを見てください"
  note "Cloud SQL：止めました"
}

# ---- Cloud Scheduler：一時停止／再開（ジョブの設定は残る） ----
jobs_set() { # $1=pause / resume
  local want name state n=0
  if [ "$1" = pause ]; then want=PAUSED; else want=ENABLED; fi
  while IFS=$'\t' read -r name state; do
    [ -n "$name" ] || continue
    n=$((n + 1))
    if [ "$state" = "$want" ]; then
      note "定期の仕事 ${name}：そのまま（${state}）"
    else
      "${G[@]}" scheduler jobs "$1" "$name" --location="$REGION" >/dev/null
      note "定期の仕事 ${name}：${state} → ${want}"
    fi
  done < <(jobs_list)
  [ "$n" -gt 0 ] || warn "定期の仕事（${NAME}-…）が見つかりません（まだ infra/deploy.sh scheduler をしていない？）"
}

# ---- アプリが動くか（/health は DB に 1 回 問い合わせる） ----
app_check() {
  local url code i
  url="$(app_url)"
  [ -n "$url" ] || { warn "アプリの URL が分かりません（APP_URL を付けてください）"; return 1; }
  command -v curl >/dev/null 2>&1 || { warn "curl がないので、ブラウザで ${url}/health を開いて確かめてください"; return 1; }
  note "アプリを確かめます：${url}/health（止まっていた台が起きるまで、少し待つことがあります）"
  for i in 1 2 3 4 5 6; do
    code="$(curl -s -o /dev/null -m 60 -w '%{http_code}' "${url}/health" || true)"
    if [ "$code" = 200 ]; then
      note "アプリ：動いています（200）　入口：${url}"
      return 0
    fi
    note "  ${i} 回目：${code:-つながらない}。10 秒 待って もう一度"
    sleep 10
  done
  warn "アプリが 200 を返しません。ログを見てください：gcloud run services logs read ${NAME} --region ${REGION} --project ${PROJECT_ID} --limit 50"
  return 1
}

do_start() {
  say "テスト開始"
  ensure_run_cheap
  sql_start
  jobs_set resume
  app_check || die "Cloud SQL と定期の仕事は動かしましたが、アプリの確かめが通りませんでした"
  say "使えます。終わったら：PROJECT_ID=${PROJECT_ID} infra/devcost.sh stop"
}

do_stop() {
  say "テスト終了"
  jobs_set pause # 先に止める（止まった DB を定期の仕事が呼んで失敗し続けないように）
  sql_stop
  ensure_run_cheap
  say "止めました。データ・設定・鍵は そのまま残っています"
  note "止めている間、アプリを開くとエラーになります（データベースが止まっているため）。"
  note "また使うとき：PROJECT_ID=${PROJECT_ID} infra/devcost.sh start"
  note "止めている間もかかる料金は：PROJECT_ID=${PROJECT_ID} infra/devcost.sh status"
}

do_status() {
  say "いまの ようす（${PROJECT_ID}／${REGION}／${NAME}）"
  local policy state name jstate lb
  if sql_exists; then
    policy="$(sql_field settings.activationPolicy)"; state="$(sql_field state)"
    if [ "$policy" = NEVER ]; then
      note "Cloud SQL ${SQL_INSTANCE}：止まっている（CPU・メモリの料金は かからない）"
    else
      note "Cloud SQL ${SQL_INSTANCE}：動いている（${state}）← 動かしている間は 時間で料金がかかる"
    fi
    note "  大きさ $(sql_field settings.tier)／ディスク $(sql_field settings.dataDiskSizeGb)GB／冗長 $(sql_field settings.availabilityType)／削除防止 $(sql_field settings.deletionProtectionEnabled)"
  else
    warn "Cloud SQL ${SQL_INSTANCE}：見つからない"
  fi
  local found=0
  while IFS=$'\t' read -r name jstate; do
    [ -n "$name" ] || continue
    found=1
    note "定期の仕事 ${name}：${jstate}"
  done < <(jobs_list)
  [ "$found" = 1 ] || note "定期の仕事：なし"
  if run_exists; then
    note "Cloud Run ${NAME}：最小 $(run_field 'spec.template.metadata.annotations."autoscaling.knative.dev/minScale"' | sed 's/^$/0/') 台／最大 $(run_field 'spec.template.metadata.annotations."autoscaling.knative.dev/maxScale"') 台／リクエスト課金 $(run_field 'spec.template.metadata.annotations."run.googleapis.com/cpu-throttling"' | sed 's/^$/true/')（true＝リクエストを受けている間だけ）"
    note "  入口：$(app_url)"
  else
    warn "Cloud Run ${NAME}：見つからない"
  fi

  say "止めていても かかるもの（固定費のもと）"
  note "・Cloud SQL のディスク（SSD）とバックアップ：止めていても、確保している GB ぶん かかる"
  note "・Cloud SQL の公開 IP アドレス：止めている間は「使っていない IP」として少し かかることがある"
  lb="$("${G[@]}" compute forwarding-rules list --filter="name~^${NAME}" --format='value(name)' 2>/dev/null | tr '\n' ' ' || true)"
  if [ -n "${lb// /}" ]; then
    warn "・ロードバランサ（${lb% }）：使っていなくても 時間で かかる（固定費のいちばん大きいもの）。開発中は外すことを検討（消すのは このスクリプトでは しません）"
  else
    note "・ロードバランサ：なし（独自ドメインをロードバランサで付けると、止めていても時間で かかる）"
  fi
  note "・Artifact Registry のイメージ、Cloud Build のソース置き場：たまった GB ぶん"
  note "・Secret Manager：有効な版の数ぶん（数が少ないうちは わずか）"
  note "・Cloud Scheduler：ジョブの数ぶん（一時停止でも数える。数個までは無料の枠）"
  note "・ログ：たまった量ぶん（無料の枠を超えたとき）"
  note "くわしい めやすは README の 9 章。実際の額は、コンソールの「お支払い → レポート」で見てください。"
}

case "$1" in
  start) do_start ;;
  stop) do_stop ;;
  status) do_status ;;
esac
