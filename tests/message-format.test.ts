import { test } from "node:test";
import assert from "node:assert/strict";
import { conversationTime } from "../src/message-format.js";

test("conversationTime formats today, yesterday (<24h), earlier this year, and previous year by local calendar day", () => {
  const now = new Date(2026, 11, 24, 10, 15, 0); // 24 Dec 2026 10:15 local

  // Today -> only HH:MM
  const today = new Date(2026, 11, 24, 9, 47, 0).toISOString();
  assert.equal(conversationTime(today, now), "09:47");

  // Yesterday at 23:55 (only ~10h20m ago, still a different calendar day) -> DD.MM HH:MM
  const yesterdayLate = new Date(2026, 11, 23, 23, 55, 0).toISOString();
  assert.equal(conversationTime(yesterdayLate, now), "23.12 23:55");

  // Earlier in the same year -> DD.MM HH:MM
  const earlierThisYear = new Date(2026, 0, 5, 8, 5, 0).toISOString();
  assert.equal(conversationTime(earlierThisYear, now), "05.01 08:05");

  // Previous year -> DD.MM.YY HH:MM
  const prevYear = new Date(2025, 11, 23, 19, 47, 0).toISOString();
  assert.equal(conversationTime(prevYear, now), "23.12.25 19:47");

  // Cross-year midnight boundary (10 minutes ago, but previous calendar year)
  const newYearsNow = new Date(2026, 0, 1, 0, 5, 0);
  const newYearsEve = new Date(2025, 11, 31, 23, 55, 0).toISOString();
  assert.equal(conversationTime(newYearsEve, newYearsNow), "31.12.25 23:55");
});
