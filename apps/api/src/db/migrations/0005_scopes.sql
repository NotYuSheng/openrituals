-- Availability scopes by GitLab ID (#55). Scopes were the top-level group's path, so a renamed
-- group lost its data and a new group at the old path got it. Now a scope is "top:<id>" (the
-- top-level group's) or, while nobody who can see the top-level group has opened a subgroup,
-- "group:<id>". This table records which top-level group each group seen belongs to.

create table scope_groups (
  group_id      bigint primary key,
  top_group_id  bigint      not null,
  seen_at       timestamptz not null default now()
);

-- Data keyed by path is adopted by its top-level group the first time it is opened.
update working_patterns set scope = 'legacy:' || scope;
update time_off set scope = 'legacy:' || scope;
