-- Emoji reactions on standup updates and on replies to them (#172). A reaction is a response
-- whose text is one emoji; `on_id` is the reply it reacts to (null: the update itself). Each
-- person reacts with an emoji once per target. Deleting a reply removes its reactions.

alter table standup_responses drop constraint standup_responses_kind_check;
alter table standup_responses
  add constraint standup_responses_kind_check check (kind in ('reply', 'help', 'seen', 'reaction'));
alter table standup_responses
  add column on_id uuid references standup_responses (id) on delete cascade;

drop index standup_responses_once_idx;
create unique index standup_responses_once_idx on standup_responses (group_id, owner_id, date, author_id, kind)
  where kind in ('help', 'seen');
create unique index standup_reactions_once_idx on standup_responses (
  group_id, owner_id, date, author_id, coalesce(on_id, '00000000-0000-0000-0000-000000000000'::uuid), text
) where kind = 'reaction';
