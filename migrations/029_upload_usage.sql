-- Keep the six-column uploads table compatible with the previous application.
CREATE TABLE upload_usage (
  upload_id TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
  attached_at TEXT NOT NULL
);
CREATE INDEX uploads_created_at ON uploads(created_at);
INSERT OR IGNORE INTO upload_usage(upload_id,attached_at)
SELECT u.id,MIN(m.created_at) FROM messages m,json_each(CASE WHEN json_valid(m.attachments) THEN m.attachments ELSE '[]' END) a
JOIN uploads u ON json_extract(a.value,'$.url')='/api/uploads/'||u.id
GROUP BY u.id;
CREATE TRIGGER uploads_message_insert AFTER INSERT ON messages BEGIN
  INSERT OR IGNORE INTO upload_usage(upload_id,attached_at)
  SELECT u.id,NEW.created_at FROM json_each(NEW.attachments) a
  JOIN uploads u ON json_extract(a.value,'$.url')='/api/uploads/'||u.id;
END;
CREATE TRIGGER uploads_message_update AFTER UPDATE OF attachments ON messages BEGIN
  INSERT OR IGNORE INTO upload_usage(upload_id,attached_at)
  SELECT u.id,NEW.created_at FROM json_each(NEW.attachments) a
  JOIN uploads u ON json_extract(a.value,'$.url')='/api/uploads/'||u.id;
END;
