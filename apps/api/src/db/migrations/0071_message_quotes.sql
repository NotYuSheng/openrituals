-- Exactly which message an answer answers (#623); reply_to stays the first of its thread.
alter table team_messages add column quote_id uuid references team_messages(id) on delete set null;
update team_messages set quote_id = reply_to where reply_to is not null;
-- Deleting a message looks for what quotes it.
create index team_messages_quote_idx on team_messages (quote_id) where quote_id is not null;
