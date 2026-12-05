-- Who a notification is from, with their GitLab picture as it was (#212), so the list shows it
-- without looking anyone up.
alter table notifications add column actor_avatar_url text;
