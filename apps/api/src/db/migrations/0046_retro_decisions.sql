-- The team's decision on a retro card (#345), recorded by the facilitator: agree or disagree.
alter table retro_cards add column decision text check (decision in ('agree', 'disagree'));
