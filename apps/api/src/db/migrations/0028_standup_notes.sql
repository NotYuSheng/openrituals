-- Anything else in a standup (#179): a free-form section in Markdown, after the three fields.
alter table standups add column notes text not null default '';
