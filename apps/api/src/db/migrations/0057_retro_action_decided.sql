-- At the next retro's Decide step (#458), a brought-forward action is committed or dropped on the
-- board like a card. Kept apart from its review, so an action dropped earlier, at Last actions,
-- doesn't come back onto the board, and one brought forward starts undecided.
alter table retro_actions add column decided text check (decided in ('agree', 'disagree'));
