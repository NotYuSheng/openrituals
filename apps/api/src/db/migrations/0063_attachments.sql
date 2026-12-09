-- File attachments (#506). The bytes are in the S3-compatible bucket under object_key; this is
-- what the API needs to check access, limits and space, and to clean up.
create table attachments (
  id uuid primary key,
  group_id bigint not null,
  uploader_id bigint not null,
  name text not null,
  content_type text not null,
  size bigint not null check (size >= 0),
  object_key text not null,
  created_at timestamptz not null default now(),
  -- First seen linked from an update, reply or message; null while pending.
  attached_at timestamptz,
  -- Attached, then no longer linked (its item deleted or edited): removed after a grace period.
  unlinked_at timestamptz,
  -- From the team's retention when uploaded; null keeps it.
  expires_at timestamptz,
  -- Past retention: the bytes are gone, the row stays so links say "expired".
  expired_at timestamptz
);
create index attachments_group_idx on attachments (group_id, uploader_id) where expired_at is null;
