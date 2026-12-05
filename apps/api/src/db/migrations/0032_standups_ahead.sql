-- Updates written ahead for the author's next standup day (#214). Kept apart from standups so
-- nobody else sees them (or is told about them) before their day; the worker posts each when
-- its day starts, with the sharing asked for. One per person per team.
create table standups_ahead (
  group_id       bigint not null,
  gitlab_user_id bigint not null,
  group_path     text not null,
  date           date not null,
  input          jsonb not null,
  -- The author's time zone when written, for a team that hasn't set one.
  time_zone      text,
  -- The agent (token) that wrote it, for the audit log when it's posted; null from a browser.
  agent          text,
  token_id       text,
  updated_at     timestamptz not null default now(),
  primary key (group_id, gitlab_user_id)
);
