-- An assignee's word that they can meet an estimate someone else set (#408): per ticket, the
-- estimate it was for (seconds), who and when. A later change by someone else asks again.
create table estimate_confirmations (
  group_id       bigint      not null,
  ref            text        not null,
  seconds        integer     not null,
  gitlab_user_id bigint      not null,
  confirmed_at   timestamptz not null default now(),
  primary key (group_id, ref)
);
