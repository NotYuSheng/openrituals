-- How a retro moves between its steps (#413): free (each step a tab anyone opens, its actions
-- working until the retro is committed; for teams in one room or on a shared screen) or lead
-- (the lead moves everyone's screen from step to step). Fixed when a retro opens, from the
-- team's setting. Retros already there keep the way they ran (lead); new ones default to free.
alter table retros add column steps text not null default 'lead'
  check (steps in ('free', 'lead'));
alter table retros alter column steps set default 'free';
