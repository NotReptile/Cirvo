drop table voice_music_queue;
drop table voice_music_playback;

update messages set kind = 'user', body = 'Ассистент RuCord: ' || body
  where kind = 'bot_assistant';
alter table messages drop constraint messages_kind_check;
alter table messages add constraint messages_kind_check
  check (kind in ('user', 'system_join', 'system_call', 'system_channel_event'));

drop trigger instance_owner_from_first_root on users;
drop function bind_instance_owner();
alter table server_settings
  drop column assistant_enabled,
  drop column assistant_endpoint,
  drop column assistant_model,
  drop column instance_owner_user_id,
  drop column music_enabled,
  drop column music_catalog_url,
  drop column music_library_folder;
