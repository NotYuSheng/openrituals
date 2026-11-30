-- Calendar feeds (#22): private .ics addresses. Only a hash of each token is kept; the token
-- is shown once, when the feed is made. A feed belongs to a person and a group (by GitLab ID,
-- so a rename keeps it working) and stops working when revoked or when they leave the group.

create table calendar_feeds (
  id              uuid primary key default gen_random_uuid(),
  token_hash      text        not null unique,
  gitlab_user_id  bigint      not null,
  group_id        bigint      not null,
  group_path      text        not null,
  kind            text        not null check (kind in ('me', 'team')),
  created_at      timestamptz not null default now(),
  last_used_at    timestamptz
);

create index calendar_feeds_owner_idx on calendar_feeds (gitlab_user_id, group_id);
