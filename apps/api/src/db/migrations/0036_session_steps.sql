-- The sprint session's parts have steps (#235); these are the ones ticked so far, by step ID.
alter table sprint_sessions add column steps_done jsonb not null default '[]';
