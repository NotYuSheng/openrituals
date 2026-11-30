-- Team settings (#20): RAG thresholds and the like, per GitLab group (by ID, so a rename
-- keeps them). Stored as JSON and read through the TeamSettings schema, so settings added
-- later get their defaults.

create table team_settings (
  group_id    bigint primary key,
  settings    jsonb       not null,
  updated_by  bigint      not null,
  updated_at  timestamptz not null default now()
);
