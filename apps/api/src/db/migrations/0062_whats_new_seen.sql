-- What's new (#511): the newest entry each person has seen, on any device.
create table whats_new_seen (
  gitlab_user_id bigint primary key,
  entry_id text not null,
  entry_date date not null,
  seen_at timestamptz not null default now()
);
