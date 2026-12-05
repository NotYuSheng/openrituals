-- Standup cadence (#133): someone's own standup days in a team, when they differ from the
-- team's (all false: they don't post standups). No row: the team's days.

create table standup_days (
  group_id       bigint not null,
  gitlab_user_id bigint not null,
  days           jsonb not null,
  updated_by     bigint not null,
  updated_at     timestamptz not null default now(),
  primary key (group_id, gitlab_user_id)
);
