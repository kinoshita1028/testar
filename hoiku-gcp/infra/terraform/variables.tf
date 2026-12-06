# ほいくAI（Google Cloud 版）の設定。値は terraform.tfvars に書く（見本：terraform.tfvars.example）。
# 鍵・トークンの値は、ここには書かない（Secret Manager に、あとから自分で入れる。README の手順を見てください）。

variable "project_id" {
  description = "Google Cloud のプロジェクト ID"
  type        = string
}

variable "region" {
  description = "置く場所。東京が既定"
  type        = string
  default     = "asia-northeast1"
}

variable "name" {
  description = "作るものの名前の頭（Cloud Run のサービス名、Cloud SQL の名前など）"
  type        = string
  default     = "hoiku"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.name))
    error_message = "name は、半角の小文字・数字・ハイフンで 2〜21 文字にしてください。"
  }
}

# ── アプリ（Cloud Run） ──

variable "image" {
  description = "動かすイメージ（例：asia-northeast1-docker.pkg.dev/プロジェクト/hoiku/app:latest）。空のあいだは、Cloud Run と Cloud Scheduler を作らない（1 回目の apply 用）"
  type        = string
  default     = ""
}

variable "app_base_url" {
  description = "利用者が開く https の住所（例：https://hoiku.example.jp）。末尾の / は付けない。空なら Cloud Run の既定の URL を、届いたリクエストから読み取る"
  type        = string
  default     = ""
  validation {
    condition     = var.app_base_url == "" || can(regex("^https://[^/]+$", var.app_base_url))
    error_message = "app_base_url は https:// で始め、末尾の / は付けないでください。"
  }
}

variable "operator_emails" {
  description = "運営者画面 /operator に入れる Google アカウントのメール（カンマ区切り）。空なら、だれも入れない"
  type        = string
  default     = ""
}

variable "seed_demo" {
  description = "true で、見本の法人（みほん福祉会（デモ））を入れる"
  type        = bool
  default     = false
}

variable "env" {
  description = "そのほかの環境変数（秘密でないもの）。AI のモデルの名前（AI_MODEL_CHAT など）、AI_PROVIDER、GOOGLE_CLIENT_ID、MS_CLIENT_ID、LOGIN_GOOGLE_CLIENT_ID、LOGIN_MS_CLIENT_ID、LOGIN_MS_TENANT など。鍵・トークンは入れない"
  type        = map(string)
  default     = {}
  validation {
    condition     = length(setintersection(keys(var.env), ["PORT", "OPERATOR_DEV", "AI_SAMPLE", "TASKS_SECRET", "LOCAL_TIMERS", "OPENAI_API_KEY", "GEMINI_API_KEY", "CONNECT_KEY", "DB_PASSWORD", "DATABASE_URL", "GOOGLE_CLIENT_SECRET", "MS_CLIENT_SECRET", "LOGIN_GOOGLE_CLIENT_SECRET", "LOGIN_MS_CLIENT_SECRET"])) == 0
    error_message = "env には、鍵・トークン（…_KEY、…_SECRET、DB_PASSWORD、DATABASE_URL）と、PORT・OPERATOR_DEV・AI_SAMPLE・LOCAL_TIMERS を入れられません。鍵は Secret Manager に入れて secrets_enabled に名前を書いてください。"
  }
}

variable "secrets_enabled" {
  description = "Secret Manager から環境変数として差し込む鍵の名前。値を入れ終わったものだけを書く（値のないシークレットを差し込むと、Cloud Run が起動しない）。使える名前は main.tf の local.secret_ids"
  type        = set(string)
  default     = []
  validation {
    condition     = length(setsubtract(var.secrets_enabled, ["OPENAI_API_KEY", "GEMINI_API_KEY", "CONNECT_KEY", "GOOGLE_CLIENT_SECRET", "MS_CLIENT_SECRET", "LOGIN_GOOGLE_CLIENT_SECRET", "LOGIN_MS_CLIENT_SECRET"])) == 0
    error_message = "secrets_enabled に書ける名前は OPENAI_API_KEY, GEMINI_API_KEY, CONNECT_KEY, GOOGLE_CLIENT_SECRET, MS_CLIENT_SECRET, LOGIN_GOOGLE_CLIENT_SECRET, LOGIN_MS_CLIENT_SECRET です。"
  }
}

variable "enable_vertex_ai" {
  description = "true で、Vertex AI の API を有効にし、アプリのサービスアカウントに Vertex AI を使う権限を付ける（Gemini を API キーでなく Google Cloud の権限で呼ぶとき）。環境変数 GEMINI_VIA=vertex も入る。場所は env の VERTEX_LOCATION（既定は東京）"
  type        = bool
  default     = false
}

variable "min_instances" {
  description = "いつも起こしておく台数。0 なら、使われていない間は止まる（安いが、最初の 1 回が数秒おそい）。1 なら、いつも 1 台"
  type        = number
  default     = 0
}

variable "max_instances" {
  description = "増える台数の上限。既定の 1 は AWS 版と同じ 1 台。2 以上は、MVP では まだ確かめていない（同じ相談への同時の書き込みは DB の札で並べるが、保存先のフォルダづくりなど、台ごとの控えに頼る所が残っている）"
  type        = number
  default     = 1
}

variable "concurrency" {
  description = "1 台が同時に受けるリクエストの数（相談の答えを流している間も 1 つと数える）"
  type        = number
  default     = 80
}

variable "cpu" {
  description = "1 台の CPU"
  type        = string
  default     = "1"
}

variable "memory" {
  description = "1 台のメモリ"
  type        = string
  default     = "1Gi"
}

variable "request_timeout_seconds" {
  description = "1 つのリクエストの長さの上限（秒）。相談の答えを少しずつ流すので、長めにする。Cloud Run の上限は 3600"
  type        = number
  default     = 900
}

variable "cpu_always" {
  description = "true で、リクエストがない間も CPU を割り当てる（インスタンス課金）。アプリの中のタイマーで定期の仕事を動かしたいときだけ。既定は false（リクエスト課金。定期の仕事は Cloud Scheduler が呼ぶ）"
  type        = bool
  default     = false
}

variable "allow_public" {
  description = "true で、だれでも開けるようにする（アプリ自身がログインを持つため）。組織のポリシーで allUsers が禁止されているときは、README の「うまくいかないとき」を見てください"
  type        = bool
  default     = true
}

# ── データベース（Cloud SQL for PostgreSQL 16） ──

variable "db_tier" {
  description = "Cloud SQL の大きさ。db-custom-1-3840（1 vCPU・3.75 GB。既定）。試すだけなら db-g1-small や db-f1-micro（安いが、Cloud SQL の SLA の対象外）"
  type        = string
  default     = "db-custom-1-3840"
}

variable "db_disk_gb" {
  description = "はじめのディスクの大きさ（GB）。足りなくなると自動で増える（上限 db_disk_max_gb）"
  type        = number
  default     = 10
}

variable "db_disk_max_gb" {
  description = "ディスクが自動で増える上限（GB）"
  type        = number
  default     = 100
}

variable "db_ha" {
  description = "true で、2 つのゾーンにまたがる構成（止まりにくいが、料金は約 2 倍）"
  type        = bool
  default     = false
}

variable "db_max_connections" {
  description = "PostgreSQL の max_connections。0 なら Cloud SQL の既定（メモリの大きさで決まる）のまま"
  type        = number
  default     = 0
}

variable "db_pool_max" {
  description = "アプリ 1 台が DB に同時に張る接続の上限（DB_POOL_MAX）。「max_instances × db_pool_max」に、CLI や見回りの分の余裕を足しても、Cloud SQL の max_connections を超えないようにする"
  type        = number
  default     = 10
}

variable "db_deletion_protection" {
  description = "データベースを消せないようにする。本当に消すときだけ false にして apply してから destroy する"
  type        = bool
  default     = true
}

# ── 定期の仕事（Cloud Scheduler） ──

variable "scheduled_tasks" {
  description = "Cloud Scheduler がアプリの入口を呼ぶ仕事。path と周期（cron。日本時間）。入口の名前は docs/gcp-runtime.md に合わせる"
  type = map(object({
    path     = string
    schedule = string
  }))
  default = {
    sync-drive = { path = "/tasks/sync-drive", schedule = "7 * * * *" } # ドライブ連携の見回り（1 時間ごと）
    cleanup    = { path = "/tasks/cleanup", schedule = "20 3 * * *" }   # 古くなった行の掃除（毎日 午前 3 時 20 分）
  }
}

variable "tasks_auth" {
  description = "定期の仕事の入口（/tasks/…）の守り方。oidc（既定）＝Google が署名した OIDC トークンだけ。secret＝合い言葉（x-tasks-secret。Terraform が作って Secret Manager に入れる）でも通す。配置のあと「今すぐ実行」が 401 になるときに secret にする（README の 8.5）"
  type        = string
  default     = "oidc"
  validation {
    condition     = contains(["oidc", "secret"], var.tasks_auth)
    error_message = "tasks_auth は oidc か secret です。"
  }
}

# ── 独自ドメイン ──

variable "custom_domain" {
  description = "独自ドメイン（例：hoiku.example.jp）。空なら Cloud Run の既定の URL（…run.app）だけ"
  type        = string
  default     = ""
}

variable "domain_method" {
  description = "独自ドメインのつなぎ方。load_balancer（外部アプリケーション ロードバランサ＋Google 管理の証明書。本番むけ）か、domain_mapping（Cloud Run のドメイン マッピング。プレビュー機能。かんたん・追加料金なし）"
  type        = string
  default     = "load_balancer"
  validation {
    condition     = contains(["load_balancer", "domain_mapping"], var.domain_method)
    error_message = "domain_method は load_balancer か domain_mapping です。"
  }
}

variable "lb_cutover" {
  description = "load_balancer のとき。false（既定）＝ロードバランサは作るが、run.app の URL でも開ける（証明書ができるまでの間）。true＝ロードバランサを通ったものだけを受け、接続元の見分け方（CLIENT_IP_FROM_RIGHT=2）も切りかえる。証明書が有効になり、独自ドメインで開けるのを確かめてから true にする"
  type        = bool
  default     = false
}

# ── イメージを作る係（Cloud Build） ──

variable "create_build_account" {
  description = "true で、Cloud Build 用のサービスアカウント（ソースを読む・イメージを置く・このサービスを入れかえる権限だけ）と、ソースの置き場のバケットを作る"
  type        = bool
  default     = true
}

variable "build_source_bucket" {
  description = "Cloud Build に渡すソースの置き場のバケット名。空なら「<project_id>-<name>-build-src」。名前が ほかとかぶるとき・project_id に : や大文字が入るときだけ指定する"
  type        = string
  default     = ""
}
