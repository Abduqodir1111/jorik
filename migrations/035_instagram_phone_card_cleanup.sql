-- Soft-delete auto-generated Instagram Business "Phone Number" XMA cards that Meta
-- injects within ~0.2-3s after a customer message containing a phone number,
-- without touching real unsupported attachments (locations, stickers, etc.).
UPDATE messages
SET deleted_at = COALESCE(deleted_at, created_at)
WHERE direction = 'in'
  AND deleted_at IS NULL
  AND attachments = '[]'
  AND text IN (
    '[Вложение Instagram недоступно — откройте в Instagram]',
    '[Вложение Instagram — откройте в Instagram]'
  )
  AND EXISTS (
    SELECT 1
    FROM messages prev
    WHERE prev.conversation_id = messages.conversation_id
      AND prev.direction = 'in'
      AND prev.deleted_at IS NULL
      AND prev.id != messages.id
      AND ((julianday(messages.created_at) - julianday(prev.created_at)) * 86400.0) BETWEEN -1.0 AND 3.0
      AND replace(replace(replace(replace(replace(prev.text, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'
  );
