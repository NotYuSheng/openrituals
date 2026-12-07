-- Health suggestions are on by default (#388). Until then a stored assist.health of false was
-- written by saving any other settings section (the whole object is saved), not chosen: it
-- goes, so those teams get the default. A team that turns it off from now on keeps it off.
update team_settings
set settings = settings #- '{assist,health}'
where settings -> 'assist' ->> 'health' = 'false';
