-- How long the sprint session's slot is, and whether stakeholders are coming (#240): the
-- Review's suggested time grows with them, and the agenda's total is shown against the slot.
alter table sprint_sessions add column stakeholders boolean not null default false;
alter table sprint_sessions add column slot_minutes integer;
