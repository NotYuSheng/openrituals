-- Team integrations (#25): the chat incoming webhook a team posts standups to. Kept apart
-- from team settings because the address is a secret: only the group's leads can read it.

create table team_integrations (
  group_id          bigint      primary key,
  chat_webhook_url  text,
  updated_by        bigint      not null,
  updated_at        timestamptz not null default now()
);
