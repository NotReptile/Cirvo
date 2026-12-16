-- Старый формат сохраняет бессрочное отключение и возвращает прежний
-- уровень для временных пауз.
update user_channel_preferences set level = 'none' where muted_until = 'infinity';
delete from user_channel_preferences where level is null;
alter table user_channel_preferences
  alter column level set not null,
  drop column muted_until;
