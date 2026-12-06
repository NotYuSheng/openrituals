-- The team decides each retro card, a lead recording it (#345).
alter table retro_cards add column decision text check (decision in ('agree', 'disagree'));
-- How a retro votes is fixed when it is opened, like hide_authors.
alter table retros add column voting text not null default 'dots'
  check (voting in ('dots', 'decide'));
