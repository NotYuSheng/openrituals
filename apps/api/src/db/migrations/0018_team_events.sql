-- A team's own dates on the Calendar (#111): a release, a demo, an offsite. Keyed by the
-- team's GitLab group ID, so a rename keeps them and a new group at an old path doesn't.

create table team_events (
  id          uuid primary key default gen_random_uuid(),
  group_id    bigint not null,
  title       text not null check (length(title) between 1 and 80),
  start_date  date not null,
  end_date    date not null check (end_date >= start_date and end_date - start_date < 31),
  note        text check (note is null or length(note) <= 500),
  created_by  bigint not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index team_events_group_dates_idx on team_events (group_id, start_date, end_date);
