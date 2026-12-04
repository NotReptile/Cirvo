alter table workspace_roles
  add column bot_key text,
  add constraint workspace_roles_bot_role_check check (
    bot_key is null or
    (bot_key = 'assistant' and code = 'bot.assistant' and system and cardinality(base_action_mask) = 0)
  ),
  add constraint workspace_roles_workspace_bot_key unique (workspace_id, bot_key);

-- A dot is outside the public role-code alphabet. Existing custom
-- roles named or coded "assistant" keep their IDs and permissions.
insert into workspace_roles (id, workspace_id, code, name, color, position, hoisted, base_action_mask, system, bot_key)
select gen_random_uuid(), w.id, 'bot.assistant', 'Ассистент', '#5865f2',
       least(30, greatest(-2147483648, coalesce(managing.position, 31) - 1))::int,
       true, '{}', true, 'assistant'
from workspaces w
left join lateral (
  select min(wr.position::bigint) as position
  from workspace_roles wr
  where wr.workspace_id = w.id and wr.system and wr.code in ('owner', 'admin', 'moderator')
) managing on true;

create function reject_bot_role_assignment() returns trigger language plpgsql as $$
begin
  if exists (select 1 from workspace_roles where id = new.role_id and bot_key is not null) then
    raise exception 'Bot role cannot be assigned to a user' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger workspace_role_members_reject_bot before insert or update of role_id on workspace_role_members
  for each row execute function reject_bot_role_assignment();
