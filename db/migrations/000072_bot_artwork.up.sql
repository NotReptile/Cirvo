-- Keep the existing music preset, including when a custom banner overrides it.
alter table server_settings
  add column assistant_banner text not null default 'valley'
    check (assistant_banner in ('valley', 'aurora')),
  add column assistant_avatar_media_id uuid references media_objects(id) on delete set null,
  add column assistant_banner_media_id uuid references media_objects(id) on delete set null,
  add column music_bot_avatar_media_id uuid references media_objects(id) on delete set null,
  add column music_bot_banner_media_id uuid references media_objects(id) on delete set null;
