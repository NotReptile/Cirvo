alter table voice_music_playback
  drop constraint voice_music_playback_position_ms_check,
  drop constraint voice_music_playback_checkpoint_ms_check,
  alter column position_ms type bigint,
  alter column checkpoint_ms type bigint,
  add constraint voice_music_playback_position_ms_check check (position_ms between 0 and 9223372036854),
  add constraint voice_music_playback_checkpoint_ms_check check (checkpoint_ms between 0 and 9223372036854);

drop function voice_music_position(integer, timestamptz, timestamptz);
create function voice_music_position(base bigint, started timestamptz, as_of timestamptz)
returns bigint language sql immutable as $$
  -- The upper bound protects the millisecond conversion in the SFU.
  select least(9223372036854, base + greatest(0, extract(epoch from (as_of - started)) * 1000))::bigint
$$;
