alter table server_settings
  add column music_auto_save boolean not null default false,
  add column music_show_uploader boolean not null default false;

-- Existing operators who connected an online catalog and mounted a cache
-- keep saving. A writable cache still requires the separate deployment profile.
update server_settings set music_auto_save = true
  where id and music_enabled and music_catalog_url <> '';

-- A music-only alias avoids putting account or session IDs in media files.
-- Deleting an account makes all its previous credits unresolvable.
create table music_contributors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete cascade
);
alter table voice_music_playback
  add column contributor_id uuid references music_contributors(id) on delete set null;
alter table voice_music_queue
  add column contributor_id uuid references music_contributors(id) on delete set null;

create view music_contributor_names as
  select a.id, m.workspace_id, coalesce(nullif(u.display_name, ''), u.username) as display_name
  from music_contributors a
  join users u on u.id = a.user_id and u.banned_at is null
  join workspace_members m on m.user_id = u.id
  join server_settings s on s.id and s.music_show_uploader;
