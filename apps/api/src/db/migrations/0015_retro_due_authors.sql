-- Retro (#71): actions get a due date, and the lead can choose to show card authors.
-- A card's author is shown only if the card was written while names were shown (named) and
-- names are still shown now, so turning names on never reveals a card written anonymously.

alter table retro_actions add column due_date date;
alter table retros add column hide_authors boolean not null default true;
alter table retro_cards add column named boolean not null default false;
