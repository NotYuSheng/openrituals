-- Push reminders (#29): a browser's push subscription, per person and team, with when they
-- want the standup reminder (their own time zone). One per browser endpoint and team.

create table push_subscriptions (
  id                uuid primary key default gen_random_uuid(),
  gitlab_user_id    bigint      not null,
  group_id          bigint      not null,
  group_path        text        not null,
  scope             text        not null,
  endpoint          text        not null check (length(endpoint) <= 2000),
  p256dh            text        not null,
  auth              text        not null,
  standup_time      text        not null check (standup_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  time_zone         text        not null,
  last_reminded_on  date,
  created_at        timestamptz not null default now(),
  unique (endpoint, group_id)
);

create index push_subscriptions_user_idx on push_subscriptions (gitlab_user_id);
