-- Drafts and approvals (#31): what an agent would send to people or GitLab waits for the person
-- it acts for. `payload` holds what's needed to send it; `preview` is what they read.

create table drafts (
  id             uuid primary key default gen_random_uuid(),
  gitlab_user_id bigint not null,
  group_id       bigint not null,
  group_path     text not null,
  kind           text not null check (kind in ('chat_post', 'ticket_comment', 'gitlab_issue', 'gitlab_change')),
  title          text not null,
  preview        text not null,
  editable       boolean not null default false,
  payload        jsonb not null,
  agent          text not null,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  status         text not null default 'pending'
                 check (status in ('pending', 'approved', 'rejected', 'failed', 'expired')),
  result         text,
  decided_at     timestamptz
);

create index drafts_owner_idx on drafts (gitlab_user_id, status, created_at desc);
