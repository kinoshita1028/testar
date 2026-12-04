-- ほいくAI（AWS版 MVP）の表。何度流しても同じ結果になる書き方にする。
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
