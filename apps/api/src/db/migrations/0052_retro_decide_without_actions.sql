-- A retro that decides each card together folds its Actions step into Decide (#398): one left
-- at the old Actions step goes back to Decide, where its actions now are.
update retros set phase = 'vote', version = version + 1
where voting = 'decide' and phase = 'actions';
