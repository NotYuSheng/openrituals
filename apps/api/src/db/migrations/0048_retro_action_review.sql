-- Last retro's actions are reviewed at the next retro (#368): done, brought forward or dropped.
-- A brought-forward action is a proposed action in the next retro that points back at it.
alter table retro_actions add column review text check (review in ('done', 'forward', 'dropped'));
alter table retro_actions add column carried_from uuid references retro_actions (id) on delete set null;
-- Brought forward once only, however many leads press at the same moment.
create unique index retro_actions_carried_once on retro_actions (retro_id, carried_from)
  where carried_from is not null;
