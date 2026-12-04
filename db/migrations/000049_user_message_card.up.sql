ALTER TABLE users
    ADD COLUMN message_card text NOT NULL DEFAULT '',
    ADD CONSTRAINT users_message_card_check CHECK (message_card IN ('', 'outline', 'glass'));
