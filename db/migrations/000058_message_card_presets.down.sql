UPDATE users SET message_card = '' WHERE message_card IN ('ribbon','paper');
ALTER TABLE users DROP CONSTRAINT users_message_card_check;
ALTER TABLE users ADD CONSTRAINT users_message_card_check CHECK (message_card IN ('', 'outline', 'glass'));
