-- A retro timer that pauses and shows progress (#281): the seconds left while paused, and the
-- timer's length.
alter table retros add column timer_paused_left integer;
alter table retros add column timer_total integer;
