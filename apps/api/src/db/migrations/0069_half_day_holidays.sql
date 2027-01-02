-- Half days for everyone, and holidays a lead adds by hand (#599).
alter table holidays add column off_part text not null default 'all'
  check (off_part in ('all', 'am', 'pm'));
alter table holiday_calendars add column by_hand boolean not null default false;
-- One such calendar per group.
create unique index holiday_calendars_by_hand_idx on holiday_calendars (group_id) where by_hand;
