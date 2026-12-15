import { test } from "node:test";
import assert from "node:assert/strict";
import { queueWorker } from "../server/queue-worker.js";

test("Durable queues stop querying while empty and resume immediately when signalled", async () => {
  let pending = 0,
    queries = 0,
    sent = 0;
  const worker = queueWorker(
    async () => {
      if (pending) {
        pending--;
        sent++;
      }
    },
    () => {
      queries++;
      return pending ? Date.now() : null;
    },
  );
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const idle = queries;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(queries, idle);
    pending = 2;
    worker.kick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(sent, 2);
    const idleAgain = queries;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(queries, idleAgain);
  } finally {
    worker.close();
  }
});
