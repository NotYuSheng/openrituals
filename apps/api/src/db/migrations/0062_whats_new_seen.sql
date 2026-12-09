-- What's new (#511): the entries each person has seen, on any device.
create table whats_new_seen (
  gitlab_user_id bigint not null,
  entry_id text not null,
  seen_at timestamptz not null default now(),
  primary key (gitlab_user_id, entry_id)
);
