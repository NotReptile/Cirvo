drop view music_contributor_names;
alter table voice_music_queue drop column contributor_id;
alter table voice_music_playback drop column contributor_id;
drop table music_contributors;
alter table server_settings
  drop column music_show_uploader,
  drop column music_auto_save;
