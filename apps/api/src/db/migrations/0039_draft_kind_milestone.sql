-- Agents creating sprints (#175): a new kind of draft, governed by Team settings → Agents.
alter table drafts drop constraint if exists drafts_kind_check;
alter table drafts add constraint drafts_kind_check
  check (kind in ('chat_post', 'ticket_comment', 'gitlab_issue', 'gitlab_change', 'gitlab_milestone'));
