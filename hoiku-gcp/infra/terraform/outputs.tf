output "image_repository" {
  description = "イメージの置き場。この後ろに /app:タグ を付ける"
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.app.repository_id}"
}

output "service_url" {
  description = "アプリの入口（Cloud Run の既定の URL）。image が空のあいだは、まだ無い"
  value       = local.deploy_app ? google_cloud_run_v2_service.app[0].uri : null
}

output "app_service_account" {
  description = "アプリ（Cloud Run）のサービスアカウント"
  value       = google_service_account.app.email
}

output "scheduler_service_account" {
  description = "Cloud Scheduler が /tasks/… を呼ぶときのサービスアカウント"
  value       = google_service_account.scheduler.email
}

output "build_service_account" {
  description = "Cloud Build のサービスアカウント（gcloud builds submit --service-account に渡す形）"
  value       = var.create_build_account ? google_service_account.build[0].id : null
}

output "build_source_staging_dir" {
  description = "Cloud Build に渡すソースの置き場（gcloud builds submit --gcs-source-staging-dir に渡す形）"
  value       = var.create_build_account ? "gs://${google_storage_bucket.build_source[0].name}/source" : null
}

output "sql_connection_name" {
  description = "Cloud SQL の接続名（/cloudsql/ の後ろに付く名前。Cloud SQL Auth Proxy にも使う）"
  value       = google_sql_database_instance.db.connection_name
}

output "secret_names" {
  description = "値を入れるシークレットの名前（環境変数の名前 → シークレットの名前）"
  value       = local.secret_ids
}

output "lb_ip_address" {
  description = "ロードバランサの IP アドレス。独自ドメインの A レコードを、ここに向ける"
  value       = local.use_lb ? google_compute_global_address.lb[0].address : null
}

output "domain_mapping_records" {
  description = "ドメイン マッピングのとき、DNS に入れるレコード"
  value       = local.use_mapping ? google_cloud_run_domain_mapping.app[0].status[0].resource_records : null
}
