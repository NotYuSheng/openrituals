-- Notifications about standup conversations (#173): a reply, help or reaction on your update or
-- reply, a reply in a conversation you're in, an @mention of you. Names are kept as they were,
-- so a list needs no lookups. Undoing the response (deleting a reply, taking back help or a
-- reaction) removes its notifications.

create table notifications (
  id             uuid primary key default gen_random_uuid(),
  group_id       bigint not null,
  group_path     text not null,
  recipient_id   bigint not null,
  kind           text not null check (kind in ('reply', 'help', 'reaction', 'thread_reply', 'mention')),
  actor_id       bigint not null,
  actor_name     text not null,
  owner_id       bigint not null,
  owner_username text not null,
  owner_name     text not null,
  date           date not null,
  response_id    uuid references standup_responses (id) on delete cascade,
  on_reply       boolean not null default false,
  text           text not null default '',
  created_at     timestamptz not null default now(),
  read_at        timestamptz
);

create index notifications_recipient_idx on notifications (recipient_id, created_at desc);
-- One per person per response; a mention in an update once per day, however often it's edited.
create unique index notifications_response_idx on notifications (recipient_id, response_id)
  where response_id is not null;
create unique index notifications_update_mention_idx on notifications (group_id, recipient_id, owner_id, date)
  where response_id is null;
