ALTER TABLE conversations ADD COLUMN pinned_at TEXT;
CREATE INDEX IF NOT EXISTS idx_conversations_pinned_updated ON conversations(pinned_at DESC, updated_at DESC, id ASC);
