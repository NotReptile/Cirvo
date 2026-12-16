-- Срок не заменяет предпочтение канала. NULL в level наследует настройку
-- сервера, infinity в muted_until действует до ручного включения.
alter table user_channel_preferences
  alter column level drop not null,
  add column muted_until timestamptz;
