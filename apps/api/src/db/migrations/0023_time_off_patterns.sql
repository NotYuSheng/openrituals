-- More time-off type patterns (#150): crossed hatching, dots and a dashed edge.

alter table time_off_types drop constraint time_off_types_pattern_check;
alter table time_off_types add constraint time_off_types_pattern_check
  check (pattern in ('solid', 'hatched', 'crossed', 'dotted', 'outline', 'dashed'));
