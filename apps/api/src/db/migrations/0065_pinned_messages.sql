-- Pinned team messages (#520): pinned for the whole team, by whom and when; across sprints.
alter table team_messages add column pinned_by bigint;
alter table team_messages add column pinned_at timestamptz;
create index team_messages_pinned_idx on team_messages (group_id, pinned_at desc)
  where pinned_at is not null;
