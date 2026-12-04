drop trigger workspace_role_members_reject_bot on workspace_role_members;
drop function reject_bot_role_assignment();

delete from workspace_roles where bot_key = 'assistant';

alter table workspace_roles
  drop constraint workspace_roles_workspace_bot_key,
  drop constraint workspace_roles_bot_role_check,
  drop column bot_key;
