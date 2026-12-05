-- Replying to a specific comment in an update's conversation (#206). No foreign key: a reply
-- stays when the comment it answers is deleted, and its quote says so.
alter table standup_responses add column reply_to uuid;

-- Someone answered your comment (#206).
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('reply', 'help', 'reaction', 'thread_reply', 'mention', 'late', 'team_late',
    'comment_reply'));
