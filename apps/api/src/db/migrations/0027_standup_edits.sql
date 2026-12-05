-- Editing standups and replies (#178): when an update was first posted (updated_at moves with
-- each change), and when an update or a reply was last edited.

alter table standups add column posted_at timestamptz;
update standups set posted_at = updated_at;
alter table standups alter column posted_at set not null, alter column posted_at set default now();
alter table standups add column edited_at timestamptz;

alter table standup_responses add column edited_at timestamptz;
