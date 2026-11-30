-- Ties each availability scope (#55) to its top-level GitLab group ID, once someone who can
-- see that group opens it. The scope then follows the group through a rename, and a new
-- group created at the old path starts empty instead of inheriting the data.

create table scopes (
  scope     text primary key,
  -- Null until the top-level group's ID is seen.
  group_id  bigint unique
);

-- Scopes already in use, unclaimed until their group is next opened.
insert into scopes (scope)
  select scope from working_patterns union select scope from time_off
  on conflict do nothing;
