alter table channel_participants
  drop column lease_expires_at,
  drop column lease_owner;
