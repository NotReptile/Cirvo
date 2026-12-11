update workspace_roles set base_action_mask = array_remove(base_action_mask, 'message.bypass_slow_mode') where 'message.bypass_slow_mode' = any(base_action_mask);
