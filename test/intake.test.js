import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, parseQuestion, trailingBotRun } from "../src/intake.js";
import { RateLimiter } from "../src/ratelimit.js";
import { inQuietHours } from "../src/quiet.js";
import { makeConfig, message } from "./helpers.js";

const env = (extra = {}) => ({ config: makeConfig(), limiter: new RateLimiter(6, 3_600_000), ...extra });

test("an allow-listed human who mentions the bot is handled", () => {
  const result = decide(message(), env());
  assert.equal(result.action, "handle");
  assert.equal(result.question, "how does the sync work?");
  assert.equal(result.urgent, false);
});

test("a reply to the bot counts as addressed", () => {
  const result = decide(message({ mentionsBot: false, repliesToBot: true, content: "and the screen hook?" }), env());
  assert.equal(result.action, "handle");
});

test("ordinary conversation is ignored", () => {
  assert.equal(decide(message({ mentionsBot: false }), env()).reason, "not_addressed");
});

test("the wrong channel is ignored", () => {
  assert.equal(decide(message({ channelId: "other" }), env()).reason, "wrong_channel");
});

test("a stranger is ignored", () => {
  assert.equal(decide(message({ authorId: "999" }), env()).reason, "not_allow_listed");
});

test("a bot id that claims to be human is ignored", () => {
  assert.equal(decide(message({ authorId: "3", authorIsBot: false }), env()).reason, "kind_mismatch");
  assert.equal(decide(message({ authorId: "2", authorIsBot: true }), env()).reason, "kind_mismatch");
});

test("the pause flag stops everything", () => {
  assert.equal(decide(message(), env({ paused: true })).reason, "paused");
});

test("the urgent marker is detected and removed", () => {
  const parsed = parseQuestion("<@9> URGENT: the sync is down", "URGENT:");
  assert.deepEqual(parsed, { text: "the sync is down", urgent: true });
  assert.equal(parseQuestion("not urgent: really", "URGENT:").urgent, false);
});

test("bots are capped at four turns before a human speaks", () => {
  const bot = (n) => Array.from({ length: n }, () => ({ authorId: "3", authorIsBot: true }));
  assert.equal(trailingBotRun([{ authorId: "2", authorIsBot: false }, ...bot(3)]), 3);
  const ok = decide(message({ authorId: "3", authorIsBot: true, history: bot(3) }), env());
  assert.equal(ok.action, "handle");
  const over = decide(message({ authorId: "3", authorIsBot: true, history: bot(4) }), env());
  assert.equal(over.reason, "bot_turn_cap");
  const human = decide(message({ history: bot(9) }), env());
  assert.equal(human.action, "handle");
});

test("an oversized or empty message is ignored", () => {
  assert.equal(decide(message({ content: "<@9> " + "x".repeat(1600) }), env()).reason, "too_long");
  assert.equal(decide(message({ content: "<@9>" }), env()).reason, "empty");
});

test("a seventh question in an hour is limited", () => {
  const shared = env();
  for (let i = 0; i < 6; i += 1) assert.equal(decide(message(), shared).action, "handle");
  assert.equal(decide(message(), shared).action, "limited");
  assert.equal(decide(message({ authorId: "1" }), shared).action, "handle");
});

test("quiet hours use a fixed Arizona offset", () => {
  const timing = { quietStartHour: 22, quietEndHour: 7, utcOffsetHours: -7 };
  assert.equal(inQuietHours(new Date("2026-12-05T06:00:00Z"), timing), true);
  assert.equal(inQuietHours(new Date("2026-12-05T15:00:00Z"), timing), false);
  assert.equal(inQuietHours(new Date("2026-12-05T05:30:00Z"), timing), true);
  assert.equal(inQuietHours(new Date("2026-12-05T14:00:00Z"), timing), false);
});
