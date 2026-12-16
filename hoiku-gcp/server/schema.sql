-- ほいくAI（Google Cloud 版 MVP）の表。何度流しても同じ結果になる書き方にする。
create table if not exists orgs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create table if not exists nurseries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  name text not null,
  sort int not null default 0
);
create table if not exists classes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  nursery_id uuid not null references nurseries(id) on delete cascade,
  name text not null,
  age text not null default '',
  headcount int not null default 0,
  fiscal_year int not null,
  sort int not null default 0
);
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  login_id text not null,
  name text not null,
  role text not null check (role in ('hq','director','chief','staff')),
  nursery_id uuid references nurseries(id) on delete set null,
  pw_hash text not null,
  must_change boolean not null default true,
  status text not null default 'active' check (status in ('active','stopped')),
  is_owner boolean not null default false,
  can_audit boolean not null default false,
  audit_granted_by uuid,
  audit_granted_at timestamptz,
  counters jsonb not null default '{}',
  prefs jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (org_id, login_id)
);
create table if not exists class_staff (
  org_id uuid not null references orgs(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  primary key (class_id, user_id)
);
create table if not exists sessions (
  token_hash text primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  personal boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create table if not exists login_attempts (
  id bigserial primary key,
  org_code text not null,
  login_id text not null,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_idx on login_attempts (org_code, login_id, at);
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  title text not null default '',
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists conversations_user_idx on conversations (org_id, user_id, updated_at desc);
create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null,
  citations jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index if not exists messages_conv_idx on messages (conversation_id, created_at);
create table if not exists materials (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  nursery_id uuid references nurseries(id) on delete cascade,
  audience text not null default 'all' check (audience in ('all','leaders','hq')),
  title text not null,
  kind text not null default 'その他',
  fiscal_year int,
  filename text not null,
  bytes bytea not null,
  status text not null default 'ready' check (status in ('ready','failed')),
  note text not null default '',
  chunk_count int not null default 0,
  created_by uuid,
  created_at timestamptz not null default now()
);
create table if not exists chunks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  material_id uuid not null references materials(id) on delete cascade,
  ordinal int not null,
  heading text not null default '',
  locator text not null default '',
  body text not null,
  tokens text not null default '',
  emb bytea
);
create index if not exists chunks_org_idx on chunks (org_id, material_id);
create table if not exists templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  nursery_id uuid references nurseries(id) on delete cascade,
  name text not null,
  filename text not null,
  kind text not null check (kind in ('xlsx','docx')),
  bytes bytea not null,
  fields jsonb not null default '[]',
  notices jsonb not null default '[]',
  published boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now()
);
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  nursery_id uuid references nurseries(id) on delete set null,
  class_id uuid references classes(id) on delete set null,
  user_id uuid not null references users(id) on delete cascade,
  template_id uuid references templates(id) on delete set null,
  title text not null,
  doc_date text not null,
  memo text not null default '',
  vals jsonb not null default '{}',
  flags jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft','done','requested','confirmed','returned','recheck')),
  version int not null default 1,
  review_comment text not null default '',
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists documents_org_idx on documents (org_id, nursery_id, updated_at desc);
create table if not exists audit_log (
  id bigserial primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  actor_id uuid,
  action text not null,
  target text not null default '',
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index if not exists audit_log_idx on audit_log (org_id, at desc);
create table if not exists ai_usage (
  id bigserial primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid,
  kind text not null,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  at timestamptz not null default now()
);
create index if not exists ai_usage_idx on ai_usage (org_id, at);

-- ドライブ・OneDrive との連携。鍵（更新用トークン）は暗号化した文字だけを置く。
create table if not exists connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  provider text not null check (provider in ('google','microsoft')),
  created_by uuid references users(id) on delete set null,
  owner_nursery_id uuid references nurseries(id) on delete cascade,
  label text not null default '',
  token_enc text not null,
  needs_reconnect boolean not null default false,
  folder_id text not null default '',
  folder_name text not null default '',
  kind text not null default '',
  fiscal_year int,
  nursery_id uuid references nurseries(id) on delete set null,
  audience text not null default 'all' check (audience in ('all','leaders','hq')),
  last_sync_at timestamptz,
  last_sync jsonb,
  sync_started_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists connections_org_idx on connections (org_id);
create table if not exists connect_states (
  state_hash text primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,
  connection_id uuid,
  nonce_hash text not null,
  verifier_enc text not null,
  created_at timestamptz not null default now()
);
alter table materials add column if not exists connection_id uuid references connections(id) on delete set null;
alter table materials add column if not exists remote_id text;
alter table materials add column if not exists remote_rev text;
alter table materials add column if not exists source_missing boolean not null default false;
alter table materials add column if not exists updated_at timestamptz;
create index if not exists materials_source_idx on materials (org_id, connection_id);

-- ===== 土台（70 統合仕様）：共有アカウント・機能キー・保存先（試用モード）・AI の利用記録 =====
alter table users add column if not exists is_shared boolean not null default false;   -- 主任用・職員用の共有アカウント
alter table users add column if not exists email text;                                  -- Google／Microsoft／メールでのログイン用
alter table users add column if not exists tier text not null default 'standard';       -- 'standard' | 'premium'（上位モデルを使える人）
alter table users add column if not exists theme text not null default '';              -- 見た目のテーマ（空＝法人の既定）
alter table users add column if not exists features jsonb not null default '{}';        -- アカウントごとの機能の増減 { add:[], remove:[] }
create index if not exists users_email_idx on users (lower(email)) where email is not null;
-- 保存先がまだつながっていない法人（試用モード）の置き場。つないだら保存先へ移して消す。かならず org_id で絞る。
create table if not exists blobs (
  org_id uuid not null references orgs(id) on delete cascade,
  path text not null,
  bytes bytea not null,
  mime text not null default 'application/octet-stream',
  size int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (org_id, path)
);
-- 運営者の設定（法人をまたぐもの。例：key='ai' に標準・上位モデルの指定）。顧客のデータは入れない。
create table if not exists app_settings (
  key text primary key,
  value jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
-- AI の利用記録（本文は入れない）。原価は運営者の画面が単価表から計算する。
alter table ai_usage add column if not exists nursery_id uuid;
alter table ai_usage add column if not exists feature text not null default '';
alter table ai_usage add column if not exists provider text not null default '';
alter table ai_usage add column if not exists model text not null default '';
alter table ai_usage add column if not exists tier text not null default 'standard';
alter table ai_usage add column if not exists images int not null default 0;
alter table ai_usage add column if not exists ms int not null default 0;
alter table ai_usage add column if not exists ok boolean not null default true;
alter table ai_usage add column if not exists error text not null default '';
create index if not exists ai_usage_feature_idx on ai_usage (org_id, feature, at);

-- ===== 保存先（server/storage_drive.ts）：法人の保存先として つないだ連携の目印 =====
-- purpose：'ingest'＝資料の取り込み（見るだけ）／'storage'＝法人の保存先（読み書き）。保存先の場所そのものは orgs.settings.storage に置く。
alter table connections add column if not exists purpose text not null default 'ingest';
alter table connect_states add column if not exists purpose text not null default 'ingest';

-- ===== アカウント（B01・B02・B03）：メールは全体で一意、消した人の印、Google／Microsoft ログインの途中の state =====
alter table users add column if not exists deleted_at timestamptz;                      -- 「消す」をした日時（一覧に出さない。書類は残す）
create unique index if not exists users_email_uniq on users (lower(email)) where email is not null and email <> '';
create unique index if not exists users_shared_uniq on users (nursery_id, role) where is_shared and deleted_at is null;   -- 共有アカウントは、園ごとに主任用 1 つ・職員用 1 つ
create table if not exists login_states (
  state_hash text primary key,
  provider text not null,
  browser_hash text not null,
  created_at timestamptz not null default now()
);

-- ===== 運営者（B08・E01）：運営者画面のセッション・操作の記録・単価表・原価 =====
-- 運営者は、法人のアカウントとは別（users 表に入れない）。入れるのは OPERATOR_EMAILS に書かれた Google アカウントだけ。
create table if not exists operator_sessions (
  token_hash text primary key,
  email text not null,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
-- 運営者の操作の記録（だれが・いつ・何を）。顧客の本文は入れない。
create table if not exists operator_log (
  id bigserial primary key,
  email text not null,
  action text not null,
  target text not null default '',
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index if not exists operator_log_idx on operator_log (at desc);
-- 法人の停止と、運営者だけが決められる法人ごとの設定（標準モデル・上位モデルの可否・画像の月の上限・原価を本部に見せるか）。
-- orgs.settings（本部が変えられる）とは別の列にして、本部の API からは書けないようにする。
alter table orgs add column if not exists stopped_at timestamptz;
alter table orgs add column if not exists op_settings jsonb not null default '{}';
-- 単価表：モデルごとの 100 万トークンあたりの入力・出力の単価、画像 1 枚の単価、通貨、適用開始日。直さずに足していく（前の単価も残る）。
create table if not exists ai_prices (
  id bigserial primary key,
  provider text not null,
  model text not null,
  in_per_m numeric(18,6) not null default 0,
  out_per_m numeric(18,6) not null default 0,
  per_image numeric(18,6) not null default 0,
  currency text not null default 'USD',
  effective_from date not null,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists ai_prices_idx on ai_prices (provider, model, effective_from desc);
-- 原価は、記録した時点の単価で確定して残す（あとで単価表を変えても、過去の原価は変わらない）。単価がまだ無いときは null。
alter table ai_usage add column if not exists cost numeric(18,6);
alter table ai_usage add column if not exists currency text not null default '';
alter table ai_usage add column if not exists price_id bigint;
alter table ai_usage add column if not exists estimated boolean not null default false;   -- トークン数が概算（提供元が数を返さなかった）
create index if not exists ai_usage_at_idx on ai_usage (at);

-- ===== 資料と検索（A01・A02）：保存先がつながっている法人では、materials は「参照」だけ（本文は保存先） =====
alter table materials alter column bytes drop not null;                                  -- 参照だけの行は、本文を持たない
alter table materials add column if not exists store_path text;                         -- 保存先の中の場所（例：資料/年間行事計画.xlsx）。null＝試用モードで DB に置いた資料
alter table materials add column if not exists store_ref text;                          -- 保存先でのファイルの ID
alter table materials add column if not exists pinned boolean not null default false;   -- 「いつも読む資料」（年間計画など）
create unique index if not exists materials_store_idx on materials (org_id, store_path);

-- ===== AI 相談（A05・E05・E06・E07）：相談の本文は保存先（相談履歴/<userId>/<会話ID>.json）。DB の conversations は参照情報だけ =====
-- msg_count＝やりとりの数（本文ではない）。store_path／store_ref＝保存先での場所とファイルの ID。messages 表には新しく書かない（古い行は、開いたときに保存先へ移して消す）。
alter table conversations add column if not exists msg_count int not null default 0;
alter table conversations add column if not exists store_path text not null default '';
alter table conversations add column if not exists store_ref text not null default '';
update conversations cv set msg_count = (select count(*)::int from messages m where m.conversation_id = cv.id)
  where cv.msg_count = 0 and cv.store_path = '' and exists (select 1 from messages m where m.conversation_id = cv.id);

-- ===== ポータル（C01〜C04・C07）：お知らせ・必須タスク、外部リンク、テーマの切替の回数 =====
-- お知らせの本文は短い連絡なので DB に置く（保存方針の対象は 相談・書類・資料。置き場所は未決事項に書いてある）。
create table if not exists notices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  nursery_id uuid references nurseries(id) on delete cascade,            -- 出した園（null＝本部が出した）
  kind text not null default 'notice' check (kind in ('notice','task')),  -- notice＝お知らせ／task＝必須タスク（「済み」を押せる）
  title text not null,
  body text not null default '',
  due date,                                                               -- 期限（なくてもよい）
  target jsonb not null default '{}',                                     -- 見せる相手 { nurseries: [園の ID], roles: [役割] }。空＝みんな
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz                                                   -- 「おわりにする」をした日時
);
create index if not exists notices_org_idx on notices (org_id, created_at desc);
-- 必須タスクの「済み」。アカウント単位（共有アカウントは、そのアカウントで 1 つ）。
create table if not exists notice_done (
  notice_id uuid not null references notices(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  org_id uuid not null references orgs(id) on delete cascade,
  done_at timestamptz not null default now(),
  primary key (notice_id, user_id)
);
-- 本部が足す外部リンク（https だけ）。
create table if not exists portal_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  name text not null,
  url text not null,
  icon text not null default 'link',
  color text not null default 'sky',
  target jsonb not null default '{}',                                     -- 見せる相手 { nurseries: [], roles: [] }。空＝みんな
  sort int not null default 0,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists portal_links_org_idx on portal_links (org_id, sort);
-- かんたんな回数の記録（AI ではない）。例：kind='theme_switch'、value='simple'。本文や名前は入れない。
create table if not exists ui_counts (
  org_id uuid not null references orgs(id) on delete cascade,
  kind text not null,
  value text not null,
  n int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (org_id, kind, value)
);

-- ===== 書類（D01〜D07・A03・A04・A08）：業務カテゴリー → 書類ボタン → ひな形。本文は保存先、DB は参照情報と状態だけ =====
-- 業務カテゴリー（階層。本部が作る。標準の並びは、はじめて開いたときに入る）
create table if not exists doc_categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  parent_id uuid references doc_categories(id) on delete cascade,
  name text not null,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists doc_categories_org_idx on doc_categories (org_id, sort);
-- 書類ボタン（書類ごとの設定）。template_id＝法人のひな形／std_key＝運営者の標準ひな形（アプリに同梱）／どちらも空＝確認してから新しく作る。
create table if not exists doc_buttons (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id) on delete cascade,
  category_id uuid references doc_categories(id) on delete set null,
  name text not null,
  note text not null default '',
  template_id uuid references templates(id) on delete set null,
  std_key text not null default '',
  level text not null default 'all' check (level in ('all','leader','hq')),   -- 使える役割：みんな／園長・主任から／本部だけ（機能キー docs・docs_leader・docs_hq）
  user_ids jsonb not null default '[]',                                       -- 名指しで使えるアカウント
  nursery_id uuid references nurseries(id) on delete cascade,                 -- null＝全園
  instruction text not null default '',                                       -- AI への指示
  inputs jsonb not null default '[]',                                         -- 入力項目（足りないときだけ AI が聞く）
  refs jsonb not null default '{}',                                           -- 参照する資料 { materials: [資料の ID], folders: [保存先のフォルダ] }
  save_dir text not null default '',                                          -- 完成書類の保存先フォルダ（完成書類/ の下）。空＝そのつど選ぶ
  need_review boolean not null default false,                                 -- D05 確認依頼（既定は切）
  need_grounding boolean not null default false,                              -- D06 裏付けチェック（既定は切）
  published boolean not null default true,
  sort int not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists doc_buttons_org_idx on doc_buttons (org_id, sort);
-- ひな形の本体は保存先（ひな形/…）。古い行だけ bytes に残っている（移すまで）。
alter table templates alter column bytes drop not null;
alter table templates add column if not exists store_path text;
alter table templates add column if not exists store_ref text;
-- 書類：下書きの中身（メモ・欄・印）は保存先の 下書き/<userId>/<id>.json、完成したファイルは 完成書類/…。DB は参照と状態だけ。
-- memo・vals・flags の列には新しく書かない（古い行は、開いたときに保存先へ移して空にする）。
alter table documents add column if not exists button_id uuid;
alter table documents add column if not exists std_key text not null default '';        -- 標準ひな形の名前（'adhoc'＝その場で決めた形。形は下書きの中）
alter table documents add column if not exists store_path text;
alter table documents add column if not exists store_ref text;
alter table documents add column if not exists store_at text;                           -- 下書きを最後に置いたときの、保存先の更新日時（同時保存の見分け）
alter table documents add column if not exists open_flags int not null default 0;       -- 片づいていない「たしかめてね」の数（中身は保存先）
alter table documents add column if not exists need_review boolean not null default false;
alter table documents add column if not exists need_grounding boolean not null default false;
alter table documents add column if not exists save_dir text;                           -- 完成書類の置き場所（null＝まだ決めていない／ダウンロードだけ）
alter table documents add column if not exists final_path text;
alter table documents add column if not exists final_ref text;
alter table documents add column if not exists final_at text;

-- ===== 業務（A06・F01・F02・F07・F09）：職員台帳・シフト・給与の目安。本体は保存先（業務/…）の JSON と Excel。DB は設定と参照だけ =====
-- 設定：scope＝''（法人ぜんたい）か 園の ID。key＝'shift_patterns'（勤務の型）／'shift_slots'（必要人数）／'pay_rules'（給与の計算基準）／'staff_columns'（取り込みの列の対応）。
create table if not exists biz_settings (
  org_id uuid not null references orgs(id) on delete cascade,
  scope text not null default '',
  key text not null,
  value jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (org_id, scope, key)
);
-- 保存先に置いたファイルの参照。kind＝'staff'｜'shift'｜'payroll'、scope＝園の ID（台帳は ''）、period＝月（'2026-12'。台帳は ''）。
-- stats には数だけ（人数・埋まり具合・不足の日数）。氏名・金額は入れない。version＝同時保存の見分け。
create table if not exists biz_files (
  org_id uuid not null references orgs(id) on delete cascade,
  kind text not null,
  scope text not null default '',
  period text not null default '',
  path text not null,
  ref text not null default '',
  xlsx_path text not null default '',
  xlsx_ref text not null default '',
  status text not null default '',
  stats jsonb not null default '{}',
  version int not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (org_id, kind, scope, period)
);

-- ===== 修正（点検のあと）=====
-- ログインの試行制限を、接続元ごとにも数える（共有アカウントを、ほかの人が かんたんに締め出せないように）
alter table login_attempts add column if not exists ip text not null default '';
create index if not exists login_attempts_ip_idx on login_attempts (ip, at);

-- ===== Google Cloud（Cloud Run）で動かすための表 =====
-- スキーマのしるし：起動のたびに全部を当て直さないため（db.ts の applySchema）
create table if not exists schema_meta (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
-- 同じ相談への書き込みを、何台あっても 1 つずつにするための札（server/consult.ts の withLock）。
-- 中身は、札の名前（相談の ID など）・持ち主（その場で作った番号）・期限だけ。本文は入れない。終わったら行を消す。
create table if not exists work_locks (
  key text primary key,
  owner text not null,
  until timestamptz not null
);
-- 定期の仕事（Cloud Scheduler → POST /tasks/<名前>）：同じ仕事を 2 台で同時に走らせないための札と、前回の結果（数だけ。本文は入れない）
create table if not exists task_runs (
  name text primary key,
  owner text not null default '',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  result jsonb not null default '{}'::jsonb
);

-- あそびばに渡した端末のセッションだけ、業務APIを止める
alter table sessions add column if not exists kids boolean not null default false;
