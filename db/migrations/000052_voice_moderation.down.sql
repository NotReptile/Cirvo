update workspace_roles set base_action_mask = array_remove(array_remove(array_remove(
  base_action_mask, 'voice.mute_members'), 'voice.deafen_members'), 'voice.disconnect_members')
where base_action_mask && array['voice.mute_members','voice.deafen_members','voice.disconnect_members'];
alter table workspace_members drop column voice_muted, drop column voice_deafened, drop column voice_revision;
