UPDATE users SET message_card = ''
WHERE message_card NOT IN ('', 'outline', 'glass', 'ribbon', 'paper');
ALTER TABLE users
  DROP CONSTRAINT users_message_card_check,
  ADD CONSTRAINT users_message_card_check CHECK (message_card IN ('', 'outline', 'glass', 'ribbon', 'paper'));
