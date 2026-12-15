-- Фон участника виден собеседникам как часть публичного профиля.
ALTER TABLE users
  ADD COLUMN call_card text NOT NULL DEFAULT 'glass',
  ADD COLUMN call_card_media_id uuid REFERENCES media_objects(id) ON DELETE SET NULL,
  ADD CONSTRAINT users_call_card_check CHECK (
    call_card IN (
      'glass', 'profile', 'banner', 'custom',
      'horizon', 'singularity', 'depth', 'sakura', 'storm',
      'cyberpunk', 'obsidian', 'emerald', 'cassette', 'moonlight'
    ) OR call_card ~ '^#[0-9a-f]{6},#[0-9a-f]{6}$'
  ),
  ADD CONSTRAINT users_call_card_media_check CHECK (call_card = 'custom' OR call_card_media_id IS NULL);

CREATE INDEX users_call_card_media_idx ON users (call_card_media_id)
  WHERE call_card_media_id IS NOT NULL;
