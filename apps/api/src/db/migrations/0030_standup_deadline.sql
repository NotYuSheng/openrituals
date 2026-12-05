-- A standup deadline (#183). Telling people they're late happens on a timer, when nobody may be
-- signed in, so each team's people are kept as last seen (refreshed whenever someone loads the
-- team). Each team's deadline is handled once a day.

create table team_rosters (
  group_id    bigint primary key,
  group_path  text not null,
  scope       text not null,
  members     jsonb not null,
  updated_at  timestamptz not null default now()
);

create table standup_deadline_runs (
  group_id  bigint not null,
  date      date not null,
  primary key (group_id, date)
);

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('reply', 'help', 'reaction', 'thread_reply', 'mention', 'late', 'team_late'));

-- A mention in an update and a late notice share the shape (no response): told apart by kind.
drop index notifications_update_mention_idx;
create unique index notifications_update_mention_idx
  on notifications (group_id, recipient_id, owner_id, date, kind) where response_id is null;
