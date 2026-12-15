ALTER TABLE meta_webhook_inbox ADD COLUMN failed_at INTEGER;
CREATE INDEX meta_webhook_available ON meta_webhook_inbox(available_at,received_at)
  WHERE processed_at IS NULL AND failed_at IS NULL;
