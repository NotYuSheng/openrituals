-- Retro board (#27). One retro per team (GitLab group ID) and milestone. Card authors are
-- stored so people can edit their own cards and votes can be limited, but are never shown.

create table retros (
  id               uuid primary key default gen_random_uuid(),
  group_id         bigint      not null,
  milestone_id     text        not null,
  milestone_title  text        not null,
  -- The milestone's due date, so "the previous retro" follows sprint order, not creation.
  milestone_due    date,
  phase            text        not null default 'last_actions'
                   check (phase in ('last_actions', 'write', 'vote', 'actions', 'done')),
  timer_ends_at    timestamptz,
  version          integer     not null default 1,
  created_by       bigint      not null,
  created_at       timestamptz not null default now(),
  unique (group_id, milestone_id)
);

create table retro_cards (
  id             uuid primary key default gen_random_uuid(),
  retro_id       uuid        not null references retros (id) on delete cascade,
  column_name    text        not null check (column_name in ('keep', 'change', 'try')),
  text           text        not null check (length(text) between 1 and 500),
  author_id      bigint      not null,
  fact           boolean     not null default false,
  grouped_under  uuid        references retro_cards (id) on delete set null,
  created_at     timestamptz not null default now()
);

create index retro_cards_retro_idx on retro_cards (retro_id);

create table retro_votes (
  card_id  uuid   not null references retro_cards (id) on delete cascade,
  user_id  bigint not null,
  votes    integer not null check (votes between 1 and 3),
  primary key (card_id, user_id)
);

create table retro_actions (
  id          uuid primary key default gen_random_uuid(),
  retro_id    uuid        not null references retros (id) on delete cascade,
  text        text        not null check (length(text) between 1 and 250),
  owner       text,
  card_id     uuid        references retro_cards (id) on delete set null,
  -- approving: claimed while its GitLab issue is being created, so it's made only once.
  status      text        not null default 'proposed'
              check (status in ('proposed', 'approving', 'approved')),
  issue_ref   text,
  issue_url   text,
  issue_project_id bigint,
  issue_iid   integer,
  created_by  bigint      not null,
  created_at  timestamptz not null default now()
);

create index retro_actions_retro_idx on retro_actions (retro_id);
