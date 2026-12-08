-- A standup saved as a draft (#440): what's written for a day, not posted, seen only by its
-- writer. One per person and day; posting the day's standup removes it.
create table standup_drafts (
  group_id       bigint not null,
  gitlab_user_id bigint not null,
  date           date not null,
  body           jsonb not null,
  saved_at       timestamptz not null default now(),
  primary key (group_id, gitlab_user_id, date)
);
