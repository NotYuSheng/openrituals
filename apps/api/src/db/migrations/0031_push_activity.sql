-- Push for notifications (#173): a browser's subscription for a team can carry the standup
-- reminder (a time), notifications (activity), or both. No time: no reminder.
alter table push_subscriptions alter column standup_time drop not null;
alter table push_subscriptions add column activity boolean not null default false;
