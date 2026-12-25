CREATE TABLE IF NOT EXISTS instagram_video_attachments (
  sha256 TEXT NOT NULL,
  page_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sha256, page_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_instagram_video_attachments_sha_page
  ON instagram_video_attachments(sha256, page_id);
