-- A team's own LLM connection for ritual assistance (#202), used instead of the instance's.
-- The API key is sealed (encrypted with the instance's secret) and never returned.
create table team_llm (
  group_id     bigint primary key,
  provider     text not null check (provider in ('openai', 'anthropic')),
  base_url     text not null,
  api_key_enc  text,
  model        text not null,
  timeout_s    integer not null,
  updated_by   bigint not null,
  updated_at   timestamptz not null default now()
);
