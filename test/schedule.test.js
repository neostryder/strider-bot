import assert from "node:assert/strict";
import { test } from "node:test";
import { digestDue, localParts, splitMessage } from "../src/schedule.js";

const timing = { utcOffsetHours: -7 };

test("local parts use the fixed offset", () => {
  assert.deepEqual(localParts(new Date("2026-12-05T05:00:00Z"), -7), { dateText: "2026-12-04", hour: 22 });
});

test("the digest is due once per local day after 9pm", () => {
  assert.equal(digestDue(new Date("2026-12-05T04:30:00Z"), timing, null), true);
  assert.equal(digestDue(new Date("2026-12-05T04:30:00Z"), timing, "2026-12-04"), false);
  assert.equal(digestDue(new Date("2026-12-04T20:00:00Z"), timing, null), false);
  assert.equal(digestDue(new Date("2026-12-05T04:30:00Z"), timing, "2026-12-03"), true);
});

test("long text splits under the limit without losing words", () => {
  const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const parts = splitMessage(text, 500);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 500));
  assert.equal(parts.join(" "), text);
});

test("short text is one message", () => {
  assert.deepEqual(splitMessage("hello"), ["hello"]);
});
