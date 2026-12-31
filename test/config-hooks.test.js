import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { runHook, HookError } from "../src/hooks.js";
import { gateReply } from "../src/gate.js";
import { makeConfig, nodeHook, OK_GATE } from "./helpers.js";

const hook = (source, timeoutSeconds) => nodeHook(source, timeoutSeconds);

test("a hook returns the JSON object it prints", async () => {
  const out = await runHook(hook(`let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.stringify({echo:JSON.parse(d).x})))`), { x: 7 });
  assert.deepEqual(out, { echo: 7 });
});

test("a failing, silent, or non-object hook throws", async () => {
  await assert.rejects(runHook(hook("process.exit(2)"), {}), HookError);
  await assert.rejects(runHook(hook("console.log('hello')"), {}), HookError);
  await assert.rejects(runHook(hook("console.log('[1]')"), {}), HookError);
  await assert.rejects(runHook({ command: ["definitely-not-a-command-xyz"], timeoutSeconds: 5 }, {}), HookError);
});

test("a hook that hangs is killed at its timeout", async () => {
  await assert.rejects(runHook(hook("setTimeout(()=>{},60000)", 1), {}), /timed out/);
});

test("the gate fails closed when its hook breaks", async () => {
  const config = makeConfig();
  config.hooks.gate = hook("process.exit(1)");
  const verdict = await gateReply(config, "hello", "draft");
  assert.equal(verdict.ok, false);
  assert.match(verdict.reasons[0], /gate unavailable/);
  config.hooks.gate = hook(OK_GATE);
  assert.equal((await gateReply(config, "hello", "draft")).ok, true);
});

test("config needs one owner, an allow-list, and the screen and gate hooks", () => {
  const base = {
    channelId: "c", allow: [{ id: "1", name: "Olive", owner: true }],
    hooks: { screen: { command: ["x"] }, gate: { command: ["y"] } },
  };
  assert.ok(parseConfig(base));
  assert.throws(() => parseConfig({ ...base, allow: [] }), /allow/);
  assert.throws(() => parseConfig({ ...base, allow: [{ id: "1", name: "A" }] }), /owner/);
  assert.throws(() => parseConfig({ ...base, hooks: { screen: { command: ["x"] } } }), /gate/);
  assert.throws(() => parseConfig({ ...base, channelId: "" }), /channelId/);
});

test("a hook never receives the bot token", async () => {
  process.env.DISCORD_TOKEN = "test-value";
  try {
    const hook = nodeHook("console.log(JSON.stringify({seen:'DISCORD_TOKEN' in process.env}))");
    assert.equal((await runHook(hook, {})).seen, false);
  } finally {
    delete process.env.DISCORD_TOKEN;
  }
});
