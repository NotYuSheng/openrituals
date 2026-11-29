-- Availability (#17). Stored per person (GitLab user ID), not per group: someone in two teams
-- has one set of working days and one set of time off, visible to the teams they're in.

create table working_patterns (
  gitlab_user_id  bigint primary key,
  -- Monday to Sunday: 1 = works, 0.5 = half day, 0 = off.
  days            real[]      not null check (array_length(days, 1) = 7),
  updated_by      bigint      not null,
  updated_at      timestamptz not null default now()
);

create table time_off (
  id              uuid primary key default gen_random_uuid(),
  gitlab_user_id  bigint      not null,
  kind            text        not null
                  check (kind in ('leave', 'exam', 'study', 'in_lieu', 'training', 'other')),
  start_date      date        not null,
  end_date        date        not null,
  portion         text        not null default 'full' check (portion in ('full', 'am', 'pm')),
  reachable       boolean     not null default false,
  note            text        not null default '' check (length(note) <= 500),
  created_by      bigint      not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (end_date >= start_date)
);

create index time_off_user_dates_idx on time_off (gitlab_user_id, start_date, end_date);
