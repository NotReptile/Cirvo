-- Старые версии назначали root как при bootstrap, так и при регистрации.
-- Только оператор знает, какой аккаунт действительно принадлежит установщику.
create unique index users_single_root on users (is_root) where is_root;
drop trigger instance_owner_from_first_root on users;
update server_settings set instance_owner_user_id = null,
  assistant_enabled = false, music_enabled = false where id;

create function guard_instance_owner() returns trigger language plpgsql as $$
begin
  if old.instance_owner_user_id is not null then
    raise exception 'Installation owner is already bound';
  end if;
  if not exists (select 1 from users where id = new.instance_owner_user_id and is_root) then
    raise exception 'Installation owner must be the instance administrator';
  end if;
  return new;
end;
$$;
create trigger guard_instance_owner before update of instance_owner_user_id on server_settings
  for each row when (old.instance_owner_user_id is distinct from new.instance_owner_user_id)
  execute function guard_instance_owner();
