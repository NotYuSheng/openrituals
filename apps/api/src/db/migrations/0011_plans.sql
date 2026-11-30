-- Sprint plans (#26): the goal and the planned tickets for a team's milestone, in drop order,
-- until written to GitLab. One plan per team (GitLab group ID) and milestone.

create table plans (
  group_id         bigint      not null,
  milestone_id     text        not null,
  goal             text        not null default '' check (length(goal) <= 1000),
  items            jsonb       not null default '[]',
  status           text        not null default 'draft' check (status in ('draft', 'committed')),
  override_reason  text,
  committed_by     bigint,
  committed_at     timestamptz,
  updated_by       bigint      not null,
  updated_at       timestamptz not null default now(),
  primary key (group_id, milestone_id)
);
