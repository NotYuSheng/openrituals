-- Exactly which message an answer answers (#623); reply_to stays the first of its thread.
-- No foreign key: the id outlives the message, so an answer still says what it answered is gone.
alter table team_messages add column quote_id uuid;
update team_messages set quote_id = reply_to where reply_to is not null;
