CREATE INDEX IF NOT EXISTS customer_refusals_conv_created
  ON customer_refusals(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS instagram_threads_recipient
  ON instagram_threads(recipient_id);
CREATE INDEX IF NOT EXISTS messages_reply_to_id
  ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
