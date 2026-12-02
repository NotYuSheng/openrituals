-- Sprint session (#72): when it's held, and how the sprint goal went.

alter table sprint_sessions add column scheduled_at timestamptz;
alter table sprint_sessions add column goal_outcome text
  check (goal_outcome in ('met', 'partly', 'not_met'));
alter table sprint_sessions add column goal_note text not null default ''
  check (length(goal_note) <= 500);
-- Done tickets the review sent back (decided while closed): only these are reopened.
alter table sprint_sessions add column send_back jsonb not null default '[]';
