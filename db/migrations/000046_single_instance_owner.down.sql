drop trigger guard_instance_owner on server_settings;
drop function guard_instance_owner();
drop index users_single_root;
create trigger instance_owner_from_first_root
  after insert on users for each row when (new.is_root)
  execute function bind_instance_owner();
