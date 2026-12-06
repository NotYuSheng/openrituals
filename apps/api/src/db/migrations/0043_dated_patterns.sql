-- Working patterns that take effect from a date (#315): each applies from from_date until the
-- next. Patterns kept so far apply from the start (0001-01-01).
alter table working_patterns add column from_date date not null default '0001-01-01';
alter table working_patterns drop constraint working_patterns_pkey;
alter table working_patterns add primary key (scope, gitlab_user_id, from_date);
