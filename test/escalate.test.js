import assert from "node:assert/strict";
import { test } from "node:test";
import { Corpus } from "../src/corpus.js";
import { buildDigest, eventsSince } from "../src/digest.js";
import { createPipeline } from "../src/pipeline.js";
import { Store } from "../src/store.js";
import { DRAFT, OK_GATE, OK_SCREEN, makeConfig, nodeHook, tempDir } from "./helpers.js";

const NOON = "2026-12-05T19:00:00Z"; // noon at UTC-7
const NIGHT = "2026-12-06T09:00:00Z"; // 2 AM at UTC-7
const PAGE = nodeHook("process.stdin.resume().on('end',()=>console.log('{}'))");

function setup() {
  const clock = { at: new Date(NOON) };
  const now = () => clock.at;
  const config = makeConfig({
    hooks: { screen: nodeHook(OK_SCREEN), gate: nodeHook(OK_GATE), draft: nodeHook(DRAFT), approve: PAGE },
  });
  const store = new Store(tempDir(), now);
  const pipeline = createPipeline({
    config, corpus: new Corpus(), store, now,
    io: { post: async () => {}, notifyOwner: async () => {} },
    approver: { request: async () => {} },
  });
  const ask = (urgent = false) => pipeline.handleQuestion({
    asker: { name: "Robin" }, question: "What is the plan?", urgent, ref: "thread-1",
  });
  const later = (minutes) => { clock.at = new Date(clock.at.getTime() + minutes * 60_000); };
  return { pipeline, store, config, clock, ask, later };
}

test("an unanswered draft pages after the wait, once", async () => {
  const t = setup();
  await t.ask();
  assert.equal(await t.pipeline.escalate(), 0);
  t.later(16);
  assert.equal(await t.pipeline.escalate(), 1);
  assert.equal(await t.pipeline.escalate(), 0);
});

test("quiet hours hold a normal page but not an urgent one", async () => {
  const t = setup();
  t.clock.at = new Date(NIGHT);
  await t.ask();
  t.later(30);
  assert.equal(await t.pipeline.escalate(), 0);
  await t.ask(true);
  assert.equal(await t.pipeline.escalate(), 1);
});

test("pages stop at the daily cap", async () => {
  const t = setup();
  t.config.limits.maxPagesPerDay = 2;
  for (let i = 0; i < 4; i += 1) await t.ask(true);
  assert.equal(await t.pipeline.escalate(), 2);
  assert.equal(await t.pipeline.escalate(), 0);
});

test("the digest covers events since the last one, across the UTC date line", () => {
  const events = [
    { ts: "2026-12-05T03:00:00Z", type: "question" },
    { ts: "2026-12-06T02:00:00Z", type: "question" },
    { ts: "2026-12-06T03:30:00Z", type: "quote_answer", asker: "Robin", question: "q", sources: ["a.md"] },
  ];
  const due = eventsSince(events, "2026-12-05T04:00:00Z", new Date("2026-12-06T04:00:00Z"));
  assert.equal(due.length, 2);
  assert.match(buildDigest(due, "2026-12-05", "Olive"), /Questions asked: 1\n- Answered from cleared documents: 1/);
});
