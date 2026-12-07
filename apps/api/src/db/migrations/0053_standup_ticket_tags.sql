-- Which of a standup's tickets the last update covers, and which are up next (#404); a ticket
-- can be in both. Null when never said (standups from before, imports and clients that don't
-- send them): their text's mentions say it then. Empty means the person set none.
alter table standups add column done_tickets text[];
alter table standups add column next_tickets text[];
