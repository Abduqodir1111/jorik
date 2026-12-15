import { test } from "node:test";
import assert from "node:assert/strict";
import {
  integerSetting,
  publicBaseSetting,
} from "../server/config-validation.js";
test("Configuration rejects invalid numeric and public URL values without echoing secrets", () => {
  assert.equal(integerSetting("PORT", undefined, 3001, 65535), 3001);
  assert.equal(integerSetting("PORT", "65535", 3001, 65535), 65535);
  for (const value of ["", "0", "65536", "NaN", "1.5", "-1"])
    assert.throws(() => integerSetting("PORT", value, 3001, 65535));
  assert.equal(
    publicBaseSetting("https://example.com/"),
    "https://example.com",
  );
  for (const value of [
    "file:///tmp/x",
    "https://owner:secret@example.com",
    "invalid",
    "https://example.com?token=secret",
  ])
    assert.throws(
      () => publicBaseSetting(value),
      (error: unknown) =>
        error instanceof Error && !error.message.includes("secret"),
    );
});
