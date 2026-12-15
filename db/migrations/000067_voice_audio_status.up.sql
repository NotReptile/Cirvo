-- Only user-selected audio switches belong in the channel roster.
-- Speaking activity, devices and media signaling stay inside the room.
alter table channel_participants
  add column self_muted boolean not null default false,
  add column self_deafened boolean not null default false,
  add column audio_revision bigint not null default 0
    check (audio_revision between 0 and 9007199254740991);
