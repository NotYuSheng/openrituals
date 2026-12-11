-- API tokens that never expire (#522), where the instance allows it (TOKENS_NEVER_EXPIRE).
alter table api_tokens alter column expires_at drop not null;
