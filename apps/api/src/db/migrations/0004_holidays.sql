-- Public holidays (#18). A calendar belongs to a group and applies to that group and every
-- group below it, so an organisation imports its holidays once. Groups below find it by path
-- (they may not be able to see the group itself); only that group, by GitLab ID, changes it.

create table holiday_calendars (
  id           uuid primary key default gen_random_uuid(),
  -- GitLab group ID: who owns the calendar, whatever the group is renamed to.
  group_id     bigint      not null,
  -- Lowercase full path, kept up to date when the group is renamed and opened again.
  group_path   text        not null,
  name         text        not null check (length(name) between 1 and 100),
  -- Where it was fetched from; null when a file was uploaded.
  url          text,
  imported_by  bigint      not null,
  imported_at  timestamptz not null default now()
);

create index holiday_calendars_group_path_idx on holiday_calendars (group_path);
create index holiday_calendars_group_id_idx on holiday_calendars (group_id);

create table holidays (
  calendar_id  uuid not null references holiday_calendars (id) on delete cascade,
  date         date not null,
  name         text not null,
  primary key (calendar_id, date, name)
);
