create or replace function journal_voice_music_presence(room uuid, membership uuid, joined timestamptz, action text)
returns void language sql as $$
  insert into realtime_events (event_id, event_type, workspace_id, channel_id, payload)
  select gen_random_uuid(), action, c.workspace_id, c.id, jsonb_build_object(
    'channelId', c.id, 'userId', '0779dbe8-a04c-5f07-a449-75a77449696c',
    'sessionId', membership, 'membershipId', membership,
    'username', 'music', 'displayName', 'Музыкальный бот', 'joinedAt', joined, 'bot', 'music'
  ) from channels c where c.id = room and c.workspace_id is not null
$$;

alter table server_settings drop column music_bot_name;
