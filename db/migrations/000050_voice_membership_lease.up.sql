alter table channel_participants
  add column lease_owner uuid,
  add column lease_expires_at timestamptz;
