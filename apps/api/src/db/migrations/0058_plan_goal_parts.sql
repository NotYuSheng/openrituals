-- A sprint goal's parts (#480): each an outcome the Review says was met or not.
alter table plans add column goal_parts jsonb not null default '[]'::jsonb;
