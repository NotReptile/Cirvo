alter table workspace_members
  add column voice_muted boolean not null default false,
  add column voice_deafened boolean not null default false,
  add column voice_revision bigint not null default 0;

update workspace_roles set base_action_mask = base_action_mask ||
  array['voice.mute_members','voice.deafen_members','voice.disconnect_members']
where system and code in ('owner','admin','moderator');
