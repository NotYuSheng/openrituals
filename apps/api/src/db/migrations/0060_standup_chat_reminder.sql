-- The team chat's standup reminder (#93): one a day per team, claimed so replicas don't repeat it.
create table standup_chat_reminder_runs (
  group_id bigint not null,
  date date not null,
  primary key (group_id, date)
);
