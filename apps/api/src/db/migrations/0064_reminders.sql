-- Remind me (#518): a person asks to be reminded about a standup update, a reply or comment on
-- one, or a team conversation message. At the time the worker turns it into a notification and
-- removes it. A reply or message deleted meanwhile takes its reminders with it; an update is
-- checked when it's due.

create table reminders (
  id             uuid primary key default gen_random_uuid(),
  gitlab_user_id bigint not null,
  group_id       bigint not null,
  group_path     text not null,
  -- The update it's about (for a reply, the update it's on; for a message, its author and day).
  owner_id       bigint not null,
  owner_username text not null,
  owner_name     text not null,
  date           date not null,
  response_id    uuid references standup_responses (id) on delete cascade,
  message_id     uuid references team_messages (id) on delete cascade,
  -- The start of the item's text, as it was when the reminder was set.
  excerpt        text not null default '',
  due_at         timestamptz not null,
  created_at     timestamptz not null default now(),
  check (response_id is null or message_id is null)
);

create index reminders_due_idx on reminders (due_at);
create index reminders_person_idx on reminders (gitlab_user_id, due_at);

-- A reminder is a notification of its own kind, never folded into one about the same item.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind = any (array[
  'reply', 'help', 'reaction', 'thread_reply', 'mention', 'late', 'team_late', 'comment_reply',
  'team_mention', 'team_reply', 'reminder'
]));
drop index notifications_response_idx;
create unique index notifications_response_idx on notifications (recipient_id, response_id)
  where response_id is not null and kind <> 'reminder';
drop index notifications_message_idx;
create unique index notifications_message_idx
  on notifications (recipient_id, message_id) where message_id is not null and kind <> 'reminder';
drop index notifications_update_mention_idx;
create unique index notifications_update_mention_idx
  on notifications (group_id, recipient_id, owner_id, date, kind)
  where response_id is null and message_id is null and kind <> 'reminder';
