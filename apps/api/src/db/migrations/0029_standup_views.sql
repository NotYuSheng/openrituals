-- When each person last opened each update's page (#182), so Team today can highlight what's
-- new to them (posted, replied or edited since) until they open it again.
create table standup_views (
  group_id   bigint not null,
  viewer_id  bigint not null,
  owner_id   bigint not null,
  date       date not null,
  viewed_at  timestamptz not null default now(),
  primary key (group_id, viewer_id, owner_id, date)
);
