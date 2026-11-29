-- Signed-in sessions. The browser holds a random session id; only its SHA-256 is stored.
-- GitLab tokens are encrypted by the API (AES-256-GCM) before they reach the database.
create table sessions (
  id_hash            text primary key,
  gitlab_user_id     bigint      not null,
  username           text        not null,
  name               text        not null,
  avatar_url         text,
  access_token_enc   text        not null,
  refresh_token_enc  text,
  access_expires_at  timestamptz,
  scopes             text        not null,
  created_at         timestamptz not null default now(),
  last_seen_at       timestamptz not null default now(),
  expires_at         timestamptz not null
);

create index sessions_gitlab_user_id_idx on sessions (gitlab_user_id);
create index sessions_expires_at_idx on sessions (expires_at);
