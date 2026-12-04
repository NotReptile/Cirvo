update server_settings set assistant_enabled = false where assistant_provider = 'ollama';

alter table server_settings
  drop column assistant_models,
  drop column assistant_provider;
