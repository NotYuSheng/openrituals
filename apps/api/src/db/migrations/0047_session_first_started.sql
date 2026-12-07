-- When a sprint session was first started (#361): the day it was held, for the Calendar.
-- item_started_at is the current item's timer, which Stop clears.
alter table sprint_sessions add column first_started_at timestamptz;
update sprint_sessions set first_started_at = item_started_at where item_started_at is not null;
