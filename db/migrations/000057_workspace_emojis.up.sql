ALTER TABLE channel_emojis ADD COLUMN workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;
CREATE INDEX channel_emojis_workspace_idx ON channel_emojis(workspace_id) WHERE workspace_id IS NOT NULL;
