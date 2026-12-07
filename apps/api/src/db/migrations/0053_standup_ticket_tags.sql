-- Which of a standup's tickets the last update covers, and which are up next (#404); a ticket
-- can be in both. Empty for standups from before: their text's mentions say it then.
alter table standups add column done_tickets text[] not null default '{}';
alter table standups add column next_tickets text[] not null default '{}';
