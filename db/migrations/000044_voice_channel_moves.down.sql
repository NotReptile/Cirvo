update workspace_roles
set base_action_mask = array_remove(base_action_mask, 'voice.move_members')
where 'voice.move_members' = any(base_action_mask);

alter table channel_participants
  drop column membership_id,
  drop constraint channel_participants_one_channel_per_session;
