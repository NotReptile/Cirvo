update workspace_roles
set base_action_mask = array_remove(base_action_mask, 'role.manage')
where 'role.manage' = any(base_action_mask);
