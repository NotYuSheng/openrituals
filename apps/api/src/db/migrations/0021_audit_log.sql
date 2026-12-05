-- Audit log (#32): every write through the API, by whom (and which agent, if any), and how it
-- ended. No request bodies: only what was done, where, and the outcome.

create table audit_log (
  id             bigserial primary key,
  at             timestamptz not null default now(),
  gitlab_user_id bigint not null,
  username       text not null,
  via            text not null check (via in ('browser', 'token', 'gitlab_pat')),
  agent          text,
  token_id       text,
  group_path     text,
  method         text not null,
  path           text not null,
  action         text not null,
  status         integer not null,
  outcome        text not null check (outcome in ('done', 'drafted', 'refused', 'failed')),
  detail         text
);

create index audit_log_group_idx on audit_log (lower(group_path), at desc);
create index audit_log_person_idx on audit_log (gitlab_user_id, at desc);
create index audit_log_at_idx on audit_log (at);
