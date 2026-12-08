-- The parts of a standup said to be not on a ticket (#491): "done", "next". A team that asks
-- each update to name its tickets accepts a part with none when it's here.
alter table standups add column no_ticket text[] not null default '{}';
