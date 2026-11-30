-- Reported RAG (#21): what each person says about their sprint, per team (GitLab group ID)
-- and milestone (GitLab global ID), to set against the computed RAG.

create table rag_reports (
  group_id        bigint      not null,
  milestone_id    text        not null,
  gitlab_user_id  bigint      not null,
  level           text        not null check (level in ('green', 'amber', 'red')),
  note            text        not null default '' check (length(note) <= 280),
  updated_at      timestamptz not null default now(),
  primary key (group_id, milestone_id, gitlab_user_id)
);
