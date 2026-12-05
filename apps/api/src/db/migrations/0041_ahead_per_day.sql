-- Writing ahead for any of your standup days (#253): one update per day, not one in all.
alter table standups_ahead drop constraint standups_ahead_pkey;
alter table standups_ahead add primary key (group_id, gitlab_user_id, date);
