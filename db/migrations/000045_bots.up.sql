alter table server_settings
  add column assistant_enabled boolean not null default false,
  add column assistant_endpoint text not null default '',
  add column assistant_model text not null default '',
  add column instance_owner_user_id uuid references users(id) on delete restrict,
  add column music_enabled boolean not null default false,
  add column music_catalog_url text not null default '',
  add column music_library_folder text not null default '';

update server_settings set instance_owner_user_id =
  (select id from users where is_root order by created_at, id limit 1);

create function bind_instance_owner() returns trigger language plpgsql as $$
begin
  update server_settings set instance_owner_user_id = new.id
    where id and instance_owner_user_id is null;
  return new;
end;
$$;
create trigger instance_owner_from_first_root
  after insert on users for each row when (new.is_root)
  execute function bind_instance_owner();

alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check
  check (kind in ('user', 'system_join', 'system_call', 'system_channel_event', 'bot_assistant'));

create table voice_music_playback (
  channel_id uuid primary key references channels(id) on delete cascade,
  request_id uuid not null,
  requester_session_id uuid not null references user_sessions(id) on delete cascade,
  track_id text not null,
  title text not null,
  source text not null check (source in ('local', 'remote')),
  location text not null,
  requested_at timestamptz not null default now(),
  active_since timestamptz,
  position_ms integer not null default 0 check (position_ms between 0 and 1500000),
  paused boolean not null default false
);

create table voice_music_queue (
  sequence bigint generated always as identity primary key,
  channel_id uuid not null references voice_music_playback(channel_id) on delete cascade,
  request_id uuid not null,
  requester_session_id uuid not null references user_sessions(id) on delete cascade,
  track_id text not null,
  title text not null,
  source text not null check (source in ('local', 'remote')),
  location text not null
);
create index voice_music_queue_channel on voice_music_queue(channel_id, sequence);
