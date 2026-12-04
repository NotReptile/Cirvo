alter table server_settings
  add column assistant_provider text not null default 'chat_completions'
    check (assistant_provider in ('chat_completions', 'ollama')),
  add column assistant_models jsonb not null default '[]'::jsonb
    check (jsonb_typeof(assistant_models) = 'array');
