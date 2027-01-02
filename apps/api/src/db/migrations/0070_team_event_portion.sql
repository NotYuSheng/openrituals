-- An event for half of each of its days, and one nobody in the team works during (#601).
alter table team_events add column portion text not null default 'full'
  check (portion in ('full', 'am', 'pm'));
alter table team_events add column nobody_works boolean not null default false;
