-- Одна активная комната на авторизованную сессию. При обновлении сохраняем
-- последнее подключение старого клиента, если оно числилось в нескольких.
delete from channel_participants cp
using (
  select channel_id, session_id,
         row_number() over (partition by session_id order by joined_at desc, channel_id) as position
  from channel_participants
) duplicates
where cp.channel_id = duplicates.channel_id and cp.session_id = duplicates.session_id
  and duplicates.position > 1;

alter table channel_participants
  add constraint channel_participants_one_channel_per_session unique (session_id),
  add column membership_id uuid not null default gen_random_uuid();

update workspace_roles
set base_action_mask = array_append(base_action_mask, 'voice.move_members')
where system and code in ('owner', 'admin', 'moderator')
  and not ('voice.move_members' = any(base_action_mask));
