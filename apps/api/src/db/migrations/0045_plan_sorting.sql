-- Planning's sorting of open issues into the backlog, or blocked (#335), saved with the plan
-- and written to GitLab as labels when the plan is.
alter table plans add column sorting jsonb not null default '[]';
