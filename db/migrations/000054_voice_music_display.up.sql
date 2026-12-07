alter table voice_music_playback add column artwork text not null default '', add column duration_ms bigint not null default 0;
alter table voice_music_queue add column artwork text not null default '', add column duration_ms bigint not null default 0;
