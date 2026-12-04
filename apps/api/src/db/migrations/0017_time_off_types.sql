-- Team-defined time-off types (#95). Each availability scope (an organisation's top-level
-- group) has its own list; time off refers to a type by id. The fixed kinds before this are
-- kept, with their old look, for every scope that already has availability.

create table time_off_types (
  scope     text not null,
  id        text not null check (id ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name      text not null check (length(name) between 1 and 40),
  mark      text not null check (length(mark) between 1 and 2),
  colour    text not null,
  pattern   text not null check (pattern in ('solid', 'hatched', 'outline')),
  position  integer not null,
  primary key (scope, id)
);

create unique index time_off_types_name_idx on time_off_types (scope, lower(name));

-- Kinds are now each scope's type ids.
alter table time_off drop constraint time_off_kind_check;
alter table time_off add constraint time_off_kind_format check (kind ~ '^[a-z0-9][a-z0-9_-]{0,39}$');

insert into time_off_types (scope, id, name, mark, colour, pattern, position)
select s.scope, k.id, k.name, k.mark, k.colour, k.pattern, k.position
from (select scope from time_off union select scope from working_patterns) s
cross join (values
  ('leave', 'Leave', 'L', 'grey', 'hatched', 0),
  ('exam', 'Exam', 'E', 'purple', 'solid', 1),
  ('study', 'Study day', 'S', 'lilac', 'solid', 2),
  ('in_lieu', 'Off in lieu', 'IL', 'steel', 'solid', 3),
  ('training', 'Training or course', 'T', 'amber', 'solid', 4),
  ('other', 'Other', 'O', 'grey', 'solid', 5)
) as k(id, name, mark, colour, pattern, position);
