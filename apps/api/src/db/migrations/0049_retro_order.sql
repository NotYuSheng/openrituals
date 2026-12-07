-- The order of a retro's first two steps (#374), fixed when it opens like voting: last retro's
-- actions then write, or write first (before the session) then last retro's actions together.
alter table retros add column phase_order text not null default 'last_actions_first'
  check (phase_order in ('last_actions_first', 'write_first'));
