-- Whether others' cards show while writing (#394), fixed when a retro opens from the team's
-- setting, like voting and order: a card written on the promise of staying hidden isn't shown
-- because the team's setting changed. A lead can change it on the retro itself.
alter table retros add column cards_while_writing text not null default 'hidden'
  check (cards_while_writing in ('hidden', 'shown'));
