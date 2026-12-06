# ほいくAI（Google Cloud 版・MVP）の構成：
#   Cloud Run（コンテナ 1 つ。東京）→ Cloud SQL for PostgreSQL 16（Cloud Run の Cloud SQL 接続＝unix ソケット /cloudsql/…）
#   鍵は Secret Manager、イメージは Artifact Registry、定期の仕事は Cloud Scheduler → アプリの /tasks/…
# 使い方は README.md（この階層）と、../../README.md の「Google Cloud に置く」を見てください。
# ここには、鍵・トークンの値も、AI のモデルの名前も書かない（モデルの名前は var.env か運営者画面で決める）。

terraform {
  required_version = ">= 1.5"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0, < 9.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.5"
    }
  }
  # 状態ファイルには DB のパスワードが入る。チームで使うときは、権限をしぼった Cloud Storage のバケットに置く：
  # backend "gcs" { bucket = "（バケット名）" prefix = "hoiku" }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

data "google_project" "this" {
  project_id = var.project_id
}

locals {
  deploy_app = var.image != ""

  # 環境変数の名前 → Secret Manager のシークレットの名前（値は Terraform では入れない）
  secret_ids = {
    OPENAI_API_KEY             = "${var.name}-openai-api-key"
    GEMINI_API_KEY             = "${var.name}-gemini-api-key"
    CONNECT_KEY                = "${var.name}-connect-key"
    GOOGLE_CLIENT_SECRET       = "${var.name}-google-client-secret"
    MS_CLIENT_SECRET           = "${var.name}-ms-client-secret"
    LOGIN_GOOGLE_CLIENT_SECRET = "${var.name}-login-google-client-secret"
    LOGIN_MS_CLIENT_SECRET     = "${var.name}-login-ms-client-secret"
  }

  # 秘密でない環境変数。PORT は Cloud Run が入れるので書かない。OPERATOR_DEV・AI_SAMPLE は本番では決して入れない。
  app_env = merge(
    var.env,
    {
      COOKIE_SECURE            = "1"
      INSTANCE_CONNECTION_NAME = google_sql_database_instance.db.connection_name # アプリは /cloudsql/<この名前> の unix ソケットへつなぐ
      DB_NAME                  = google_sql_database.app.name
      DB_USER                  = google_sql_user.app.name
      DB_POOL_MAX              = tostring(var.db_pool_max)
    },
    var.app_base_url != "" ? { APP_BASE_URL = var.app_base_url } : {},
    var.operator_emails != "" ? { OPERATOR_EMAILS = var.operator_emails } : {},
    var.seed_demo ? { SEED_DEMO = "1" } : {},
    # 定期の仕事の入口（/tasks/…）が、呼び出し元を確かめるための設定（server/tasks.ts、docs/gcp-runtime.md）
    # ・Google が署名した OIDC トークンで、email がこの係、aud が下の文字と同じものだけを通す
    # ・tasks_auth = "oidc"（既定）：合い言葉（TASKS_SECRET）は使えないようにする
    # ・tasks_auth = "secret"：合い言葉（x-tasks-secret）でも通す。「今すぐ実行」が 401 になるときの、代わりの道
    {
      TASKS_INVOKER_EMAIL  = google_service_account.scheduler.email
      TASKS_AUDIENCE       = local.tasks_audience
      TASKS_REQUIRE_OIDC   = local.tasks_secret ? "0" : "1"
      GOOGLE_CLOUD_PROJECT = var.project_id # 記録に、リクエストの追いかけ番号（trace）を付けるため
    },
    # ロードバランサだけを入口にしたとき：X-Forwarded-For の後ろから 2 番目が接続元になる（server/auth.ts の clientIp）
    local.lb_only ? { CLIENT_IP_FROM_RIGHT = "2" } : {},
    # Vertex AI を使うとき：Gemini を、API キーでなく このサービスアカウントの権限で呼ぶ
    var.enable_vertex_ai ? { GEMINI_VIA = "vertex" } : {},
  )

  # OIDC トークンの「あて先」。Cloud Scheduler が入れ、アプリが同じ文字かを確かめる（Cloud Run の決まった形の URL を使う）
  tasks_audience = "https://${var.name}-${data.google_project.this.number}.${var.region}.run.app"

  services = concat(
    [
      "run.googleapis.com",
      "sqladmin.googleapis.com",
      "secretmanager.googleapis.com",
      "artifactregistry.googleapis.com",
      "cloudbuild.googleapis.com",
      "cloudscheduler.googleapis.com",
      "iam.googleapis.com",
      "logging.googleapis.com",
      "storage.googleapis.com",
    ],
    var.enable_vertex_ai ? ["aiplatform.googleapis.com"] : [],
    var.custom_domain != "" && var.domain_method == "load_balancer" ? ["compute.googleapis.com"] : [],
  )

  use_lb      = local.deploy_app && var.custom_domain != "" && var.domain_method == "load_balancer"
  use_mapping = local.deploy_app && var.custom_domain != "" && var.domain_method == "domain_mapping"
  # ロードバランサを通ったものだけを受ける（run.app の URL からは開けなくする）。入口の形と CLIENT_IP_FROM_RIGHT は、必ず いっしょに変える
  lb_only = var.image != "" && var.custom_domain != "" && var.domain_method == "load_balancer" && var.lb_cutover

  tasks_secret = var.tasks_auth == "secret"
  # Cloud Build に渡すソースの置き場（バケットの名前は、世界で 1 つだけ。かぶるときは build_source_bucket で変える）
  build_bucket = var.build_source_bucket != "" ? var.build_source_bucket : "${var.project_id}-${var.name}-build-src"
}

# ── 使う API を有効にする ──

resource "google_project_service" "enabled" {
  for_each           = toset(local.services)
  service            = each.value
  disable_on_destroy = false
}

# ── イメージの置き場（Artifact Registry） ──

resource "google_artifact_registry_repository" "app" {
  location      = var.region
  repository_id = var.name
  format        = "DOCKER"
  description   = "ほいくAI のイメージ"

  # 古いイメージをためない（新しい 10 個は残し、それより古くて 30 日たったものを消す）
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "2592000s"
    }
  }

  depends_on = [google_project_service.enabled]
}

# ── サービスアカウント（最小の権限） ──

# アプリ（Cloud Run）が名のる係。Cloud SQL につなぐ・決めた鍵を読む・（入れたときだけ）Vertex AI を使う。
resource "google_service_account" "app" {
  account_id   = "${var.name}-run"
  display_name = "ほいくAI（Cloud Run のアプリ）"
  depends_on   = [google_project_service.enabled]
}

resource "google_project_iam_member" "app_sql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.app.email}"
}

resource "google_project_iam_member" "app_vertex" {
  count   = var.enable_vertex_ai ? 1 : 0
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = "serviceAccount:${google_service_account.app.email}"
}

# Cloud Scheduler が名のる係。アプリの /tasks/… を呼ぶときの OIDC トークンに使う（ほかの権限は持たない）。
resource "google_service_account" "scheduler" {
  account_id   = "${var.name}-scheduler"
  display_name = "ほいくAI（定期の仕事を呼ぶ係）"
  depends_on   = [google_project_service.enabled]
}

# Cloud Build が名のる係。ソースを読む・イメージを置く・ログを書く・「このサービスだけ」を入れかえる、だけ。
resource "google_service_account" "build" {
  count        = var.create_build_account ? 1 : 0
  account_id   = "${var.name}-build"
  display_name = "ほいくAI（イメージを作って出す係）"
  depends_on   = [google_project_service.enabled]
}

resource "google_artifact_registry_repository_iam_member" "build_push" {
  count      = var.create_build_account ? 1 : 0
  location   = google_artifact_registry_repository.app.location
  repository = google_artifact_registry_repository.app.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.build[0].email}"
}

resource "google_project_iam_member" "build_roles" {
  for_each = var.create_build_account ? toset(["roles/logging.logWriter"]) : toset([])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:${google_service_account.build[0].email}"
}

# Cloud Run を入れかえる権限は、プロジェクト全体ではなく、このサービスだけに付ける（サービスができてから付く）
resource "google_cloud_run_v2_service_iam_member" "build_deploy" {
  count    = local.deploy_app && var.create_build_account ? 1 : 0
  name     = google_cloud_run_v2_service.app[0].name
  location = google_cloud_run_v2_service.app[0].location
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.build[0].email}"
}

# Cloud Build に渡すソースの置き場。`gcloud builds submit --gcs-source-staging-dir=gs://（このバケット）/source` で使う。
# 自分で決めた係（hoiku-build）でビルドするときは、その係がソースを読めないと 403 で止まるので、読む権限だけを付ける。
resource "google_storage_bucket" "build_source" {
  count                       = var.create_build_account ? 1 : 0
  name                        = local.build_bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true # 中身は、作り直せるソースの写しだけ

  lifecycle_rule { # 古いソースは 7 日で消す（ためない）
    action {
      type = "Delete"
    }
    condition {
      age = 7
    }
  }

  depends_on = [google_project_service.enabled]
}

resource "google_storage_bucket_iam_member" "build_source_read" {
  count  = var.create_build_account ? 1 : 0
  bucket = google_storage_bucket.build_source[0].name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.build[0].email}"
}

# Cloud Run に出すとき、アプリの係を「使う」権限が要る
resource "google_service_account_iam_member" "build_act_as_app" {
  count              = var.create_build_account ? 1 : 0
  service_account_id = google_service_account.app.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.build[0].email}"
}

# ── データベース（Cloud SQL for PostgreSQL 16） ──
# ・保存データの暗号化は、Cloud SQL では はじめから有効（Google が管理する鍵）。
# ・公開 IP は付けるが、「承認済みネットワーク」は空のまま（どこからも直接はつなげない）。
#   つなげるのは、Cloud SQL コネクタ（Cloud Run の Cloud SQL 接続・Cloud SQL Auth Proxy）を通り、IAM の権限（Cloud SQL Client）を持つものだけ。
#   connector_enforcement = REQUIRED で、コネクタを通らない接続を断る。通信は コネクタが暗号化する。
# ・公開 IP を持たせない形（プライベート IP ＋ VPC）にしたいときは、../../docs/spec/50-infra-ops.md の 3.3 を見てください。

resource "google_sql_database_instance" "db" {
  name                = "${var.name}-pg"
  region              = var.region
  database_version    = "POSTGRES_16"
  deletion_protection = var.db_deletion_protection # Terraform から消せないようにする

  settings {
    edition                     = "ENTERPRISE"
    tier                        = var.db_tier
    availability_type           = var.db_ha ? "REGIONAL" : "ZONAL"
    disk_type                   = "PD_SSD"
    disk_size                   = var.db_disk_gb
    disk_autoresize             = true
    disk_autoresize_limit       = var.db_disk_max_gb
    deletion_protection_enabled = var.db_deletion_protection # コンソール・gcloud からも消せないようにする
    connector_enforcement       = "REQUIRED"

    ip_configuration {
      ipv4_enabled = true
      ssl_mode     = "ENCRYPTED_ONLY"
      # authorized_networks は書かない（空）
    }

    backup_configuration {
      enabled                        = true
      start_time                     = "18:00" # UTC。日本時間の午前 3 時
      point_in_time_recovery_enabled = true    # 時点を指定して戻せる
      transaction_log_retention_days = 7
      backup_retention_settings {
        retained_backups = 7
        retention_unit   = "COUNT"
      }
    }

    maintenance_window {
      day          = 7  # 日曜
      hour         = 19 # UTC。日本時間の月曜 午前 4 時
      update_track = "stable"
    }

    dynamic "database_flags" {
      for_each = var.db_max_connections > 0 ? [var.db_max_connections] : []
      content {
        name  = "max_connections"
        value = tostring(database_flags.value)
      }
    }

    insights_config {
      query_insights_enabled  = true
      record_application_tags = false
      record_client_address   = false
    }
  }

  # infra/devcost.sh が「止める／起こす」で変える値。terraform apply で勝手に起こさない（止めたままにする）
  lifecycle {
    ignore_changes = [settings[0].activation_policy]
  }

  depends_on = [google_project_service.enabled]
}

resource "google_sql_database" "app" {
  name     = "hoiku"
  instance = google_sql_database_instance.db.name
}

# DB のパスワードは Terraform が作り、Secret Manager に入れる（画面にもログにも出さない。状態ファイルには入る）。
resource "random_password" "db" {
  length  = 32
  special = false
}

resource "google_sql_user" "app" {
  name     = "hoiku"
  instance = google_sql_database_instance.db.name
  password = random_password.db.result
}

# ── 鍵（Secret Manager） ──

resource "google_secret_manager_secret" "db_password" {
  secret_id = "${var.name}-db-password"
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
  depends_on = [google_project_service.enabled]
}

resource "google_secret_manager_secret_version" "db_password" {
  secret      = google_secret_manager_secret.db_password.id
  secret_data = random_password.db.result
}

# 定期の仕事の合い言葉（tasks_auth = "secret" のときだけ）。Terraform が作り、Secret Manager に入れる（状態ファイルには入る）。
# ※ Cloud Scheduler のジョブの設定（ヘッダー）にも、そのまま入る（ジョブの設定を見られる人には見える）。
resource "random_password" "tasks" {
  count   = local.tasks_secret ? 1 : 0
  length  = 48
  special = false
}

resource "google_secret_manager_secret" "tasks" {
  count     = local.tasks_secret ? 1 : 0
  secret_id = "${var.name}-tasks-secret"
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
  depends_on = [google_project_service.enabled]
}

resource "google_secret_manager_secret_version" "tasks" {
  count       = local.tasks_secret ? 1 : 0
  secret      = google_secret_manager_secret.tasks[0].id
  secret_data = random_password.tasks[0].result
}

resource "google_secret_manager_secret_iam_member" "app_tasks" {
  count     = local.tasks_secret ? 1 : 0
  secret_id = google_secret_manager_secret.tasks[0].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.app.email}"
}

# アプリの鍵の「入れ物」だけを作る。値は、あとから自分で入れる（README.md）。置き場所は東京だけ。
resource "google_secret_manager_secret" "app" {
  for_each  = local.secret_ids
  secret_id = each.value
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
  depends_on = [google_project_service.enabled]
}

# アプリの係が読めるのは、DB のパスワードと、secrets_enabled に書いた鍵だけ
resource "google_secret_manager_secret_iam_member" "app_db_password" {
  secret_id = google_secret_manager_secret.db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.app.email}"
}

resource "google_secret_manager_secret_iam_member" "app" {
  for_each  = var.secrets_enabled
  secret_id = google_secret_manager_secret.app[each.value].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.app.email}"
}

# ── アプリ（Cloud Run） ──

resource "google_cloud_run_v2_service" "app" {
  count               = local.deploy_app ? 1 : 0
  name                = var.name
  location            = var.region
  ingress             = local.lb_only ? "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" : "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  description         = "ほいくAI（Google Cloud 版 MVP）"

  template {
    service_account                  = google_service_account.app.email
    timeout                          = "${var.request_timeout_seconds}s"
    max_instance_request_concurrency = var.concurrency
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    # Cloud SQL 接続：/cloudsql/<接続名> に unix ソケットができる
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.db.connection_name]
      }
    }

    containers {
      image = var.image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = var.cpu
          memory = var.memory
        }
        cpu_idle          = !var.cpu_always # true＝リクエストを受けている間だけ CPU（リクエスト課金）
        startup_cpu_boost = true            # 起動のときだけ CPU を増やす
      }

      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }

      dynamic "env" {
        for_each = local.app_env
        content {
          name  = env.key
          value = env.value
        }
      }

      env {
        name = "DB_PASSWORD"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_password.secret_id
            version = "latest"
          }
        }
      }

      dynamic "env" {
        for_each = local.tasks_secret ? ["TASKS_SECRET"] : []
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.tasks[0].secret_id
              version = "latest"
            }
          }
        }
      }

      dynamic "env" {
        for_each = var.secrets_enabled
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app[env.value].secret_id
              version = "latest"
            }
          }
        }
      }

      # 起動の確かめ：/health（DB に届くことも見る）が 200 を返すまで、リクエストを流さない。
      # Cloud Run では「z で終わる道」が使えないことがあるので、/healthz ではなく /health を見る。
      startup_probe {
        http_get {
          path = "/health"
        }
        initial_delay_seconds = 0
        period_seconds        = 5
        timeout_seconds       = 4
        failure_threshold     = 24 # 5 秒 × 24 ＝ 2 分まで待つ（はじめての起動は表づくりがある）
      }

      # 動いている間の確かめ：続けて失敗したら、その台を入れかえる
      liveness_probe {
        http_get {
          path = "/health"
        }
        period_seconds    = 30
        timeout_seconds   = 5
        failure_threshold = 3
      }
    }
  }

  lifecycle {
    # イメージの入れかえは Cloud Build（cloudbuild.yaml）がする。Terraform は、はじめの 1 回だけ使う。
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    google_project_service.enabled,
    google_project_iam_member.app_sql,
    google_secret_manager_secret_iam_member.app_db_password,
    google_secret_manager_secret_iam_member.app,
    google_secret_manager_secret_version.db_password,
    google_secret_manager_secret_iam_member.app_tasks,
    google_secret_manager_secret_version.tasks,
  ]
}

# だれでも開ける（アプリ自身がログインを持つ）。/tasks/… は、アプリが OIDC トークンを確かめて守る。
resource "google_cloud_run_v2_service_iam_member" "public" {
  count    = local.deploy_app && var.allow_public ? 1 : 0
  name     = google_cloud_run_v2_service.app[0].name
  location = google_cloud_run_v2_service.app[0].location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# ── 定期の仕事（Cloud Scheduler → アプリの /tasks/…。OIDC トークン付き） ──

resource "google_cloud_scheduler_job" "task" {
  for_each         = local.deploy_app ? var.scheduled_tasks : {}
  name             = "${var.name}-${each.key}"
  region           = var.region
  schedule         = each.value.schedule
  time_zone        = "Asia/Tokyo"
  attempt_deadline = "320s" # アプリの 1 回の仕事の持ち時間（既定 150 秒。TASKS_BUDGET_MS）より長くする

  retry_config {
    retry_count = 1
  }

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.app[0].uri}${each.value.path}"
    # tasks_auth = "secret" のときだけ、合い言葉をヘッダーに付ける（OIDC トークンも いっしょに送る）
    headers = local.tasks_secret ? { "x-tasks-secret" = random_password.tasks[0].result } : null
    oidc_token {
      service_account_email = google_service_account.scheduler.email
      # あて先（audience）。アプリは、これが TASKS_AUDIENCE と同じか、呼び出した係のメールが合うかを確かめる
      audience = local.tasks_audience
    }
  }

  depends_on = [google_project_service.enabled]
}

# ── 独自ドメイン（その 1）：Cloud Run のドメイン マッピング（プレビュー機能。東京で使える） ──

resource "google_cloud_run_domain_mapping" "app" {
  count    = local.use_mapping ? 1 : 0
  location = var.region
  name     = var.custom_domain

  metadata {
    namespace = var.project_id
  }
  spec {
    route_name = google_cloud_run_v2_service.app[0].name
  }
}

# ── 独自ドメイン（その 2）：外部アプリケーション ロードバランサ ＋ Google 管理の証明書（本番むけ） ──

resource "google_compute_global_address" "lb" {
  count      = local.use_lb ? 1 : 0
  name       = "${var.name}-lb-ip"
  depends_on = [google_project_service.enabled]
}

resource "google_compute_region_network_endpoint_group" "app" {
  count                 = local.use_lb ? 1 : 0
  name                  = "${var.name}-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run {
    service = google_cloud_run_v2_service.app[0].name
  }
  depends_on = [google_project_service.enabled]
}

resource "google_compute_backend_service" "app" {
  count                 = local.use_lb ? 1 : 0
  name                  = "${var.name}-backend"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTPS"
  backend {
    group = google_compute_region_network_endpoint_group.app[0].id
  }
  log_config {
    enable = false # 検索の言葉が URL に入る所があるので、入口のアクセスログは取らない
  }
}

resource "google_compute_url_map" "app" {
  count           = local.use_lb ? 1 : 0
  name            = "${var.name}-lb"
  default_service = google_compute_backend_service.app[0].id
}

resource "google_compute_managed_ssl_certificate" "app" {
  count = local.use_lb ? 1 : 0
  name  = "${var.name}-cert"
  managed {
    domains = [var.custom_domain]
  }
}

resource "google_compute_target_https_proxy" "app" {
  count            = local.use_lb ? 1 : 0
  name             = "${var.name}-https"
  url_map          = google_compute_url_map.app[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.app[0].id]
}

resource "google_compute_global_forwarding_rule" "https" {
  count                 = local.use_lb ? 1 : 0
  name                  = "${var.name}-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.lb[0].address
  port_range            = "443"
  target                = google_compute_target_https_proxy.app[0].id
}

# http で来たら https へ送る
resource "google_compute_url_map" "redirect" {
  count = local.use_lb ? 1 : 0
  name  = "${var.name}-http-redirect"
  default_url_redirect {
    https_redirect         = true
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
    strip_query            = false
  }
}

resource "google_compute_target_http_proxy" "redirect" {
  count   = local.use_lb ? 1 : 0
  name    = "${var.name}-http"
  url_map = google_compute_url_map.redirect[0].id
}

resource "google_compute_global_forwarding_rule" "http" {
  count                 = local.use_lb ? 1 : 0
  name                  = "${var.name}-http"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.lb[0].address
  port_range            = "80"
  target                = google_compute_target_http_proxy.redirect[0].id
}
