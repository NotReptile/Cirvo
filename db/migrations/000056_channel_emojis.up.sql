create table channel_emojis (
  media_id uuid primary key references media_objects(id) on delete cascade,
  channel_id uuid references channels(id) on delete set null,
  name text not null,
  created_at timestamptz not null default now()
);

create index channel_emojis_channel_idx on channel_emojis(channel_id, created_at);
