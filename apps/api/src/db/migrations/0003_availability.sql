-- Availability (#17). Stored per person within a scope: the top-level GitLab group (lowercase
-- path). Someone in two teams of the same organisation has one calendar; a group created
-- elsewhere gets a separate one, so its owner can't change what the person's real teams see.

create table working_patterns (
  scope           text        not null,
  gitlab_user_id  bigint      not null,
  -- Monday to Sunday: 1 = works, 0.5 = half day, 0 = off.
  days            real[]      not null check (array_length(days, 1) = 7),
  updated_by      bigint      not null,
  updated_at      timestamptz not null default now(),
  primary key (scope, gitlab_user_id)
);

create table time_off (
  id              uuid primary key default gen_random_uuid(),
  scope           text        not null,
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

create index time_off_scope_user_dates_idx
  on time_off (scope, gitlab_user_id, start_date, end_date);
