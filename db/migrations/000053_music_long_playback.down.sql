-- Schema 52 cannot represent offsets beyond 25 minutes. Retain all tracks and queues.
update voice_music_playback
set position_ms = least(position_ms, 1500000),
    checkpoint_ms = case when checkpoint_ms is not null then least(checkpoint_ms, 1500000) end
where position_ms > 1500000 or checkpoint_ms > 1500000;

alter table voice_music_playback
  drop constraint voice_music_playback_position_ms_check,
  drop constraint voice_music_playback_checkpoint_ms_check,
  alter column position_ms type integer,
  alter column checkpoint_ms type integer,
  add constraint voice_music_playback_position_ms_check check (position_ms between 0 and 1500000),
  add constraint voice_music_playback_checkpoint_ms_check check (checkpoint_ms between 0 and 1500000);

drop function voice_music_position(bigint, timestamptz, timestamptz);
create function voice_music_position(base integer, started timestamptz, as_of timestamptz)
returns integer language sql immutable as $$
  select least(1500000, base + greatest(0, extract(epoch from (as_of - started)) * 1000))::integer
$$;
