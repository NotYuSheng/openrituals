-- A team conversation (#323): messages to the whole team, outside anyone's standup, with one
-- level of replies and emoji reactions.
create table team_messages (
  id uuid primary key default gen_random_uuid(),
  group_id bigint not null,
  milestone_id text,
  author_id bigint not null,
  text text not null check (length(text) between 1 and 10000),
  reply_to uuid references team_messages(id) on delete set null,
  created_at timestamptz not null default now(),
  edited_at timestamptz
);
create index team_messages_group_idx on team_messages (group_id, created_at);

create table team_message_reactions (
  message_id uuid not null references team_messages(id) on delete cascade,
  author_id bigint not null,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, author_id, emoji)
);

-- Notifications about a team message; the message going takes them with it.
alter table notifications add column message_id uuid references team_messages(id) on delete cascade;
drop index notifications_update_mention_idx;
create unique index notifications_update_mention_idx
  on notifications (group_id, recipient_id, owner_id, date, kind)
  where response_id is null and message_id is null;
create unique index notifications_message_idx
  on notifications (recipient_id, message_id) where message_id is not null;
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind = any (array[
  'reply', 'help', 'reaction', 'thread_reply', 'mention', 'late', 'team_late', 'comment_reply',
  'team_mention', 'team_reply'
]));
