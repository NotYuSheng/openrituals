-- Getting ready for the next ritual (#204): what each person has ticked on the checklist, per
-- sprint. Items live in the team's settings; a tick names the item's ID.
create table prep_ticks (
  group_id       bigint not null,
  milestone_id   text not null,
  gitlab_user_id bigint not null,
  item_id        text not null,
  ticked_at      timestamptz not null default now(),
  primary key (group_id, milestone_id, gitlab_user_id, item_id)
);
