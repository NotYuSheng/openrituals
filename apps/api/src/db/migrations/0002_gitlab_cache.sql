-- Per-person cache of GitLab data. Each row is what one person could see when it was fetched,
-- so permissions are respected. Safe to truncate at any time: everything is re-fetched.
create table gitlab_cache (
  gitlab_user_id  bigint      not null,
  key             text        not null,
  payload         jsonb       not null,
  fetched_at      timestamptz not null,
  viewed_at       timestamptz not null default now(),
  primary key (gitlab_user_id, key)
);

create index gitlab_cache_viewed_at_idx on gitlab_cache (viewed_at);
