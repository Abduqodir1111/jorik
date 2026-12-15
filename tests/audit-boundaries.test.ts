import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/app.js";
import { checkPassword } from "../server/auth.js";

test("Malformed stored password hashes fail closed", () => {
  for (const value of [
    "",
    "missing-key",
    "salt:00",
    "salt:zz",
    ":".repeat(5),
  ]) {
    assert.equal(checkPassword("test", value), false);
  }
});

test("HTTP boundaries reject malformed Origin, identify missing chats and skip empty search", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-boundary-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    for (const origin of ["null", "invalid-url"]) {
      const response = await ctx.app.inject({
        method: "POST",
        url: "/api/conversations/no-such/read",
        headers: { origin },
        payload: { unread: false },
      });
      assert.equal(response.statusCode, 403);
    }
    assert.equal(
      (await ctx.app.inject("/api/conversations/no-such/messages")).statusCode,
      404,
    );
    assert.deepEqual((await ctx.app.inject("/api/search?q=%20%20")).json(), {
      ids: [],
    });
    assert.equal(
      (await ctx.app.inject("/api/auth-status")).json().authenticated,
      true,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
