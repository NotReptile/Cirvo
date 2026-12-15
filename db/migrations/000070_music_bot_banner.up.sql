alter table server_settings
  add column music_bot_banner text not null default 'vinyl'
  check (music_bot_banner in ('vinyl', 'orbit', 'spectrum', 'wave'));
