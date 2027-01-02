-- Before the next retro, each person says whether its last one's actions got done (#594).
create table retro_action_answers (
  action_id uuid not null references retro_actions (id) on delete cascade,
  gitlab_user_id bigint not null,
  answer text not null check (answer in ('done', 'partly', 'not_done', 'not_sure')),
  note text not null default '',
  answered_at timestamptz not null default now(),
  primary key (action_id, gitlab_user_id)
);
