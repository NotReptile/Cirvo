DELETE FROM channel_emojis WHERE workspace_id IS NOT NULL;
ALTER TABLE channel_emojis DROP COLUMN workspace_id;
