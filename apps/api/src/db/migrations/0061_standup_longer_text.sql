-- Longer standup parts (#504): done, next and blockers up to 10000 characters (2000 before).
alter table standups drop constraint standups_done_check;
alter table standups drop constraint standups_next_check;
alter table standups drop constraint standups_blockers_check;
alter table standups add constraint standups_done_check check (length(done) <= 10000);
alter table standups add constraint standups_next_check check (length(next) <= 10000);
alter table standups add constraint standups_blockers_check check (length(blockers) <= 10000);
