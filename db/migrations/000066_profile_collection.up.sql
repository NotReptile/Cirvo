ALTER TABLE users
  DROP CONSTRAINT users_message_card_check,
  ADD CONSTRAINT users_message_card_check CHECK (message_card IN (
    '', 'outline', 'glass', 'ribbon', 'paper',
    'horizon', 'singularity', 'depth', 'sakura', 'storm',
    'cyberpunk', 'obsidian', 'emerald', 'cassette', 'moonlight'
  ));
