-- Replies to and acknowledgements of standups (#146): a reply thread, "I'll help" on an amber
-- or red ask, and "Seen". One help and one seen per person per standup.

create table standup_responses (
  id             uuid primary key default gen_random_uuid(),
  group_id       bigint not null,
  owner_id       bigint not null,
  date           date not null,
  author_id      bigint not null,
  kind           text not null check (kind in ('reply', 'help', 'seen')),
  text           text not null default '',
  created_at     timestamptz not null default now()
);

create index standup_responses_day_idx on standup_responses (group_id, date);
create unique index standup_responses_once_idx on standup_responses (group_id, owner_id, date, author_id, kind)
  where kind <> 'reply';
