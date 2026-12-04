drop trigger voice_music_human_change on channel_participants;
drop function voice_music_human_change();
drop function sync_voice_music_room(uuid);
drop trigger voice_music_presence_change on voice_music_playback;
drop function voice_music_presence_change();
drop function journal_voice_music_presence(uuid, uuid, timestamptz, text);
drop function voice_music_position(integer, timestamptz, timestamptz);

alter table voice_music_queue drop constraint voice_music_queue_channel_id_fkey;
alter table voice_music_queue add constraint voice_music_queue_channel_id_fkey
  foreign key (channel_id) references voice_music_playback(channel_id) on delete cascade;

alter table voice_music_playback
  drop column checkpoint_ms,
  drop column idle_until,
  drop column bot_joined_at,
  drop column bot_membership_id;
