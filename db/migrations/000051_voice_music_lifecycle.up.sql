alter table voice_music_playback
  add column bot_membership_id uuid not null default gen_random_uuid(),
  add column bot_joined_at timestamptz not null default clock_timestamp(),
  add column idle_until timestamptz,
  add column checkpoint_ms integer check (checkpoint_ms between 0 and 1500000);

alter table voice_music_queue drop constraint voice_music_queue_channel_id_fkey;
alter table voice_music_queue add constraint voice_music_queue_channel_id_fkey
  foreign key (channel_id) references voice_music_playback(channel_id) on update cascade on delete cascade;

create function voice_music_position(base integer, started timestamptz, as_of timestamptz)
returns integer language sql immutable as $$
  select least(1500000, base + greatest(0, extract(epoch from (as_of - started)) * 1000))::integer
$$;

-- This journal insert commits with the membership change. Realtime already
-- delivers unpublished journal entries, including after a process restart.
create function journal_voice_music_presence(room uuid, membership uuid, joined timestamptz, action text)
returns void language sql as $$
  insert into realtime_events (event_id, event_type, workspace_id, channel_id, payload)
  select gen_random_uuid(), action, c.workspace_id, c.id, jsonb_build_object(
    'channelId', c.id, 'userId', '0779dbe8-a04c-5f07-a449-75a77449696c',
    'sessionId', membership, 'membershipId', membership,
    'username', 'music', 'displayName', 'Музыкальный бот', 'joinedAt', joined, 'bot', 'music'
  ) from channels c where c.id = room and c.workspace_id is not null
$$;

create function voice_music_presence_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.channel_id <> new.channel_id) then
    perform journal_voice_music_presence(old.channel_id, old.bot_membership_id, old.bot_joined_at, 'voice.left');
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and old.channel_id <> new.channel_id) then
    perform journal_voice_music_presence(new.channel_id, new.bot_membership_id, new.bot_joined_at, 'voice.joined');
  end if;
  return null;
end
$$;
create trigger voice_music_presence_change after insert or delete or update of channel_id
  on voice_music_playback for each row execute function voice_music_presence_change();

-- A room stays occupied only while it has a current human membership.
-- The expiry and frozen position live in the database, independent of SFU.
create function sync_voice_music_room(room uuid) returns void language plpgsql as $$
declare
  deadline timestamptz;
  now_at timestamptz;
begin
  select idle_until into deadline from voice_music_playback where channel_id = room for update;
  if not found then return; end if;
  now_at := clock_timestamp();
  if deadline is not null and deadline <= now_at then
    delete from voice_music_playback where channel_id = room;
    return;
  end if;
  if exists (
    select 1 from channel_participants p
    join user_sessions s on s.id = p.session_id and s.user_id = p.user_id
    join users u on u.id = p.user_id
    where p.channel_id = room and (p.lease_expires_at is null or p.lease_expires_at > now_at)
      and s.revoked_at is null and s.refresh_expires_at > now_at
      and u.banned_at is null and not u.must_change_password
  ) then
    if deadline is not null then
      update voice_music_playback set idle_until = null, requested_at = now_at where channel_id = room;
    end if;
  elsif deadline is null then
    update voice_music_playback set idle_until = now_at + interval '3 minutes',
      position_ms = coalesce(checkpoint_ms, voice_music_position(position_ms, active_since, now_at)),
      active_since = null, checkpoint_ms = null, request_id = gen_random_uuid()
    where channel_id = room;
  end if;
end
$$;

create function voice_music_human_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    perform sync_voice_music_room(new.channel_id);
  elsif tg_op = 'DELETE' then
    perform sync_voice_music_room(old.channel_id);
  elsif old.channel_id < new.channel_id then
    perform sync_voice_music_room(old.channel_id);
    perform sync_voice_music_room(new.channel_id);
  elsif new.channel_id < old.channel_id then
    perform sync_voice_music_room(new.channel_id);
    perform sync_voice_music_room(old.channel_id);
  end if;
  return null;
end
$$;
create trigger voice_music_human_change after insert or delete or update of channel_id
  on channel_participants for each row execute function voice_music_human_change();
