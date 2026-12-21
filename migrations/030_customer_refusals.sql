CREATE TABLE customer_refusals (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  conversation_id TEXT,
  note TEXT NOT NULL,
  order_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX customer_refusals_phone ON customer_refusals(phone);
CREATE INDEX customer_refusals_conv ON customer_refusals(conversation_id);
