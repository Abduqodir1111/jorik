-- Audit P1: Missing indexes for orders, outbox, push_jobs, archive_jobs, and active conversations
CREATE INDEX IF NOT EXISTS orders_conversation_id
  ON orders(json_extract(data, '$.conversationId'), date DESC, created_at DESC)
  WHERE json_extract(data, '$.conversationId') IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_additional_phone
  ON orders(json_extract(data, '$.additionalPhone'))
  WHERE json_extract(data, '$.additionalPhone') IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_date_created
  ON orders(date DESC, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS outbox_queued
  ON outbox(available_at)
  WHERE state = 'queued';

CREATE INDEX IF NOT EXISTS outbox_conv_active
  ON outbox(conversation_id)
  WHERE state IN ('queued', 'sending');

CREATE INDEX IF NOT EXISTS push_jobs_next_attempt
  ON push_jobs(next_attempt);

CREATE INDEX IF NOT EXISTS push_jobs_endpoint
  ON push_jobs(endpoint);

CREATE INDEX IF NOT EXISTS archive_jobs_state_created
  ON archive_jobs(state, created_at);

CREATE INDEX IF NOT EXISTS archive_jobs_conv_state
  ON archive_jobs(conversation_id, state);

CREATE INDEX IF NOT EXISTS archive_jobs_updated_at
  ON archive_jobs(updated_at);

CREATE INDEX IF NOT EXISTS conversations_active_pinned_updated
  ON conversations(pinned_at DESC, updated_at DESC, id ASC)
  WHERE deleted_at IS NULL;

DROP INDEX IF EXISTS customer_refusals_conv;
