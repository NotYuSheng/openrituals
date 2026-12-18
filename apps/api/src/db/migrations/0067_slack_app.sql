-- A team's Slack app (#543): a bot token (encrypted with the server's secret), the channel it
-- posts to, and the workspace name for leads to see. Set, it is used instead of the webhook.

alter table team_integrations
  add column slack_token     text,
  add column slack_channel   text,
  add column slack_workspace text;
