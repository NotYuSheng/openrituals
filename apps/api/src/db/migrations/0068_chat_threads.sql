-- Team conversation messages posted to a Slack app's channel (#551): the Slack message's ts,
-- so replies can go in a thread under it. Dropped with the message.

create table team_message_chat (
  message_id  uuid        primary key references team_messages (id) on delete cascade,
  group_id    bigint      not null,
  channel     text        not null,
  ts          text        not null,
  created_at  timestamptz not null default now()
);
