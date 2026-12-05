-- More time-off type patterns (#150): reverse hatch, dots and a dashed outline.

alter table time_off_types drop constraint time_off_types_pattern_check;
alter table time_off_types add constraint time_off_types_pattern_check
  check (pattern in ('solid', 'hatched', 'reverse', 'dotted', 'outline', 'dashed'));
