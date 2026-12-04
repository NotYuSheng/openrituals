-- Personal API tokens (#30): agents and scripts act as a person, never with more access than
-- they have. Only the token's hash is stored; the token itself is shown once.

create table api_tokens (
  id             uuid primary key default gen_random_uuid(),
  gitlab_user_id bigint not null,
  name           text not null check (length(name) between 1 and 60),
  scopes         text[] not null,
  token_hash     text not null unique,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  last_used_at   timestamptz,
  revoked_at     timestamptz
);

create index api_tokens_user_idx on api_tokens (gitlab_user_id);
