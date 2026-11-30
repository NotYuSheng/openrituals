-- Standups (#24): one update per person, team (GitLab group ID) and day.

create table standups (
  group_id        bigint      not null,
  gitlab_user_id  bigint      not null,
  date            date        not null,
  milestone_id    text,
  tickets         text[]      not null default '{}',
  done            text        not null default '' check (length(done) <= 2000),
  next            text        not null default '' check (length(next) <= 2000),
  blockers        text        not null default '' check (length(blockers) <= 2000),
  rag             text        check (rag in ('green', 'amber', 'red')),
  not_working     boolean     not null default false,
  updated_at      timestamptz not null default now(),
  primary key (group_id, gitlab_user_id, date)
);

create index standups_group_date_idx on standups (group_id, date);
