-- Sprint sessions (#28): the agenda, timer, notes and ticket decisions for a team's milestone.

create table sprint_sessions (
  group_id         bigint      not null,
  milestone_id     text        not null,
  agenda           jsonb       not null,
  current_item     integer     not null default -1,
  item_started_at  timestamptz,
  notes            text        not null default '' check (length(notes) <= 10000),
  decisions        jsonb       not null default '{}',
  next_milestone   text,
  -- The milestone's tickets when decisions were first carried out, so moving tickets out
  -- doesn't shrink "planned" after the fact (when there was no written plan).
  planned_refs     jsonb,
  exported_at      timestamptz,
  updated_by       bigint      not null,
  updated_at       timestamptz not null default now(),
  primary key (group_id, milestone_id)
);
