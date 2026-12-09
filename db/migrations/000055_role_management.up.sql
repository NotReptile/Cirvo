update workspace_roles
set base_action_mask = array_append(base_action_mask, 'role.manage')
where system and code in ('owner', 'admin')
  and not ('role.manage' = any(base_action_mask));
